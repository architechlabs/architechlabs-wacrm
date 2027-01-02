import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ context: vi.fn() }));

vi.mock('@/lib/auth/account', () => ({
  requirePermission: async (key: string) => {
    const ctx = await h.context();
    if (!ctx.permissions.includes(key)) {
      throw Object.assign(new Error(`Missing permission: ${key}`), {
        status: 403,
      });
    }
    return ctx;
  },
  toErrorResponse: (error: { status?: number; message?: string }) =>
    Response.json(
      { error: error.message },
      { status: error.status ?? 500 }
    ),
}));

import { GET, POST } from './route';

const ACCOUNT = 'acc-1';

function signIn(permissions: string[], supabase: unknown) {
  h.context.mockResolvedValue({
    accountId: ACCOUNT,
    userId: 'user-1',
    permissions,
    supabase,
  });
}

function getSupabase(data: {
  departments?: unknown[];
  members?: unknown[];
  profiles?: unknown[];
}) {
  return {
    from(table: string) {
      if (table === 'departments') {
        return {
          select: () => ({
            eq: () => ({
              order: async () => ({ data: data.departments ?? [], error: null }),
            }),
          }),
        };
      }
      if (table === 'department_members') {
        return {
          select: () => ({
            eq: async () => ({ data: data.members ?? [], error: null }),
          }),
        };
      }
      if (table === 'profiles') {
        return {
          select: () => ({
            eq: async () => ({ data: data.profiles ?? [], error: null }),
          }),
        };
      }
      throw new Error(`Unexpected table ${table}`);
    },
  };
}

const post = (body: unknown) =>
  POST(
    new Request('https://app.test/api/departments', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  );

beforeEach(() => {
  h.context.mockReset();
});

describe('GET /api/departments', () => {
  it('returns departments with members and the roster', async () => {
    signIn(
      ['settings.view'],
      getSupabase({
        departments: [
          {
            id: 'dept-1',
            name: 'Sales',
            slug: 'sales',
            color: '#3b82f6',
            created_at: '2026-01-01T00:00:00Z',
          },
        ],
        members: [
          { department_id: 'dept-1', user_id: 'u-2', level: 2 },
          { department_id: 'dept-1', user_id: 'u-1', level: 1 },
        ],
        profiles: [
          { user_id: 'u-1', full_name: 'Asha', avatar_url: null },
          { user_id: 'u-2', full_name: 'Ravi', avatar_url: 'https://x/a.png' },
        ],
      })
    );

    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.departments).toHaveLength(1);
    expect(body.departments[0].slug).toBe('sales');
    expect(body.departments[0].members).toEqual([
      {
        user_id: 'u-1',
        full_name: 'Asha',
        avatar_url: null,
        level: 1,
      },
      {
        user_id: 'u-2',
        full_name: 'Ravi',
        avatar_url: 'https://x/a.png',
        level: 2,
      },
    ]);
    expect(body.members).toEqual([
      { user_id: 'u-1', full_name: 'Asha', avatar_url: null },
      { user_id: 'u-2', full_name: 'Ravi', avatar_url: 'https://x/a.png' },
    ]);
  });

  it('requires settings.view', async () => {
    signIn([], getSupabase({}));
    const res = await GET();
    expect(res.status).toBe(403);
  });
});

describe('POST /api/departments', () => {
  it('creates a department and derives the slug from the name', async () => {
    const insert = vi.fn(() => ({
      select: () => ({
        single: async () => ({
          data: {
            id: 'dept-1',
            name: 'Customer Support',
            slug: 'customer-support',
            color: '#3b82f6',
            created_at: '2026-01-01T00:00:00Z',
          },
          error: null,
        }),
      }),
    }));
    signIn(['settings.manage'], {
      from: (table: string) => {
        if (table !== 'departments') throw new Error(`Unexpected table ${table}`);
        return { insert };
      },
    });

    const res = await post({ name: '  Customer Support  ', color: '#3B82F6' });
    expect(res.status).toBe(201);
    expect(insert).toHaveBeenCalledWith({
      account_id: ACCOUNT,
      name: 'Customer Support',
      slug: 'customer-support',
      color: '#3b82f6',
    });
    const body = await res.json();
    expect(body.department.members).toEqual([]);
  });

  it('normalizes a provided slug', async () => {
    const insert = vi.fn(() => ({
      select: () => ({
        single: async () => ({
          data: { id: 'd', name: 'Sales', slug: 'sales-team', color: null, created_at: '' },
          error: null,
        }),
      }),
    }));
    signIn(['settings.manage'], {
      from: () => ({ insert }),
    });

    const res = await post({ name: 'Sales', slug: 'Sales Team' });
    expect(res.status).toBe(201);
    expect(insert).toHaveBeenCalledWith(
      expect.objectContaining({ slug: 'sales-team' })
    );
  });

  it('requires settings.manage', async () => {
    signIn(['settings.view'], { from: () => ({}) });
    const res = await post({ name: 'Sales' });
    expect(res.status).toBe(403);
  });

  it('rejects an empty name, bad color and unusable slug', async () => {
    signIn(['settings.manage'], { from: () => ({}) });

    expect((await post({ name: '   ' })).status).toBe(400);
    expect((await post({ name: 'Sales', color: 'red' })).status).toBe(400);
    expect((await post({ name: 'Sales', slug: '!!!' })).status).toBe(400);
    expect((await post(null)).status).toBe(400);
  });

  it('maps a unique violation to 409', async () => {
    signIn(['settings.manage'], {
      from: () => ({
        insert: () => ({
          select: () => ({
            single: async () => ({
              data: null,
              error: { code: '23505', message: 'duplicate key' },
            }),
          }),
        }),
      }),
    });

    const res = await post({ name: 'Sales' });
    expect(res.status).toBe(409);
  });
});
