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

import { DELETE, PATCH } from './route';

const ACCOUNT = 'acc-1';
const DEPT_ID = 'aaaa0000-0000-4000-8000-0000000000d1';

function signIn(permissions: string[], supabase: unknown) {
  h.context.mockResolvedValue({
    accountId: ACCOUNT,
    userId: 'user-1',
    permissions,
    supabase,
  });
}

const params = (id: string) => ({ params: Promise.resolve({ id }) });

const patch = (body: unknown, id = DEPT_ID) =>
  PATCH(
    new Request(`https://app.test/api/departments/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
    params(id)
  );

const del = (id = DEPT_ID) =>
  DELETE(
    new Request(`https://app.test/api/departments/${id}`, { method: 'DELETE' }),
    params(id)
  );

beforeEach(() => {
  h.context.mockReset();
});

describe('PATCH /api/departments/[id]', () => {
  it('updates name, slug and color scoped to the account', async () => {
    const update = vi.fn(() => ({
      eq: () => ({
        eq: () => ({
          select: () => ({
            maybeSingle: async () => ({
              data: {
                id: DEPT_ID,
                name: 'Sales Team',
                slug: 'sales-team',
                color: '#10b981',
                created_at: '2026-01-01T00:00:00Z',
              },
              error: null,
            }),
          }),
        }),
      }),
    }));
    signIn(['settings.manage'], { from: () => ({ update }) });

    const res = await patch({
      name: ' Sales Team ',
      slug: 'Sales Team',
      color: '#10B981',
    });
    expect(res.status).toBe(200);
    expect(update).toHaveBeenCalledWith({
      name: 'Sales Team',
      slug: 'sales-team',
      color: '#10b981',
    });
    const body = await res.json();
    expect(body.department.name).toBe('Sales Team');
  });

  it('allows clearing the color', async () => {
    const update = vi.fn(() => ({
      eq: () => ({
        eq: () => ({
          select: () => ({
            maybeSingle: async () => ({
              data: { id: DEPT_ID, name: 'Sales', slug: 'sales', color: null },
              error: null,
            }),
          }),
        }),
      }),
    }));
    signIn(['settings.manage'], { from: () => ({ update }) });

    const res = await patch({ color: null });
    expect(res.status).toBe(200);
    expect(update).toHaveBeenCalledWith({ color: null });
  });

  it('returns 404 for a malformed id or a missing department', async () => {
    signIn(['settings.manage'], { from: () => ({}) });
    expect((await patch({ name: 'X' }, 'not-a-uuid')).status).toBe(404);

    signIn(['settings.manage'], {
      from: () => ({
        update: () => ({
          eq: () => ({
            eq: () => ({
              select: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
            }),
          }),
        }),
      }),
    });
    expect((await patch({ name: 'X' })).status).toBe(404);
  });

  it('validates the body and requires at least one field', async () => {
    signIn(['settings.manage'], { from: () => ({}) });
    expect((await patch({})).status).toBe(400);
    expect((await patch({ name: '   ' })).status).toBe(400);
    expect((await patch({ slug: '!!!' })).status).toBe(400);
    expect((await patch({ color: 'blue' })).status).toBe(400);
  });

  it('maps a unique violation to 409 and requires settings.manage', async () => {
    signIn(['settings.manage'], {
      from: () => ({
        update: () => ({
          eq: () => ({
            eq: () => ({
              select: () => ({
                maybeSingle: async () => ({
                  data: null,
                  error: { code: '23505', message: 'duplicate key' },
                }),
              }),
            }),
          }),
        }),
      }),
    });
    expect((await patch({ name: 'Sales' })).status).toBe(409);

    signIn(['settings.view'], { from: () => ({}) });
    expect((await patch({ name: 'Sales' })).status).toBe(403);
  });
});

describe('DELETE /api/departments/[id]', () => {
  it('deletes the department and returns ok', async () => {
    const delSpy = vi.fn(() => ({
      eq: () => ({
        eq: () => ({
          select: () => ({
            maybeSingle: async () => ({ data: { id: DEPT_ID }, error: null }),
          }),
        }),
      }),
    }));
    signIn(['settings.manage'], { from: () => ({ delete: delSpy }) });

    const res = await del();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(delSpy).toHaveBeenCalled();
  });

  it('returns 404 when missing or malformed, and 403 without permission', async () => {
    signIn(['settings.manage'], {
      from: () => ({
        delete: () => ({
          eq: () => ({
            eq: () => ({
              select: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
            }),
          }),
        }),
      }),
    });
    expect((await del()).status).toBe(404);
    expect((await del('nope')).status).toBe(404);

    signIn(['settings.view'], { from: () => ({}) });
    expect((await del()).status).toBe(403);
  });
});
