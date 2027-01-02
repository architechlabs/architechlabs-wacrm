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

import { DELETE, POST } from './route';

const ACCOUNT = 'acc-1';
const DEPT_ID = 'aaaa0000-0000-4000-8000-0000000000d1';
const USER_ID = 'bbbb0000-0000-4000-8000-0000000000b1';

function signIn(permissions: string[], supabase: unknown) {
  h.context.mockResolvedValue({
    accountId: ACCOUNT,
    userId: 'user-1',
    permissions,
    supabase,
  });
}

const params = (id: string) => ({ params: Promise.resolve({ id }) });

const addMember = (body: unknown, id = DEPT_ID) =>
  POST(
    new Request(`https://app.test/api/departments/${id}/members`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
    params(id)
  );

const removeMember = (userId: string | null, id = DEPT_ID) =>
  DELETE(
    new Request(
      `https://app.test/api/departments/${id}/members${userId === null ? '' : `?user_id=${encodeURIComponent(userId)}`}`,
      { method: 'DELETE' }
    ),
    params(id)
  );

/** Supabase mock where the department lookup succeeds (or not) and the
 * member write returns `memberResult`. */
function writeSupabase(opts: {
  departmentExists?: boolean;
  memberResult?: { data: unknown; error: unknown };
  upsert?: (row: unknown, options: unknown) => unknown;
  deleteRow?: () => unknown;
}) {
  const exists = opts.departmentExists ?? true;
  const memberResult = opts.memberResult ?? {
    data: {
      department_id: DEPT_ID,
      user_id: USER_ID,
      level: 1,
      created_at: '2026-01-01T00:00:00Z',
    },
    error: null,
  };
  return {
    from(table: string) {
      if (table === 'departments') {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: exists ? { id: DEPT_ID } : null,
                  error: null,
                }),
              }),
            }),
          }),
        };
      }
      if (table === 'department_members') {
        return {
          upsert: (row: unknown, options: unknown) => {
            opts.upsert?.(row, options);
            return {
              select: () => ({
                single: async () => memberResult,
              }),
            };
          },
          delete: () => {
            const chain = {
              eq: () => chain,
              select: () => ({
                maybeSingle: async () => {
                  opts.deleteRow?.();
                  return opts.memberResult ?? {
                    data: { user_id: USER_ID },
                    error: null,
                  };
                },
              }),
            };
            return chain;
          },
        };
      }
      throw new Error(`Unexpected table ${table}`);
    },
  };
}

beforeEach(() => {
  h.context.mockReset();
});

describe('POST /api/departments/[id]/members', () => {
  it('upserts a member with the given level', async () => {
    const upsert = vi.fn();
    signIn(['settings.manage'], writeSupabase({ upsert }));

    const res = await addMember({ user_id: USER_ID, level: 2 });
    expect(res.status).toBe(200);
    expect(upsert).toHaveBeenCalledWith(
      { account_id: ACCOUNT, department_id: DEPT_ID, user_id: USER_ID, level: 2 },
      { onConflict: 'department_id,user_id' }
    );
    const body = await res.json();
    expect(body.member.level).toBe(1);
  });

  it('defaults the level to 1', async () => {
    const upsert = vi.fn();
    signIn(['settings.manage'], writeSupabase({ upsert }));

    const res = await addMember({ user_id: USER_ID });
    expect(res.status).toBe(200);
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({ level: 1 }),
      expect.anything()
    );
  });

  it('validates user_id and level', async () => {
    signIn(['settings.manage'], writeSupabase({}));
    expect((await addMember({ user_id: 'nope' })).status).toBe(400);
    expect((await addMember({ user_id: USER_ID, level: 4 })).status).toBe(400);
    expect((await addMember({ user_id: USER_ID, level: 0 })).status).toBe(400);
    expect((await addMember({ user_id: USER_ID, level: '2' })).status).toBe(400);
    expect((await addMember({ user_id: USER_ID, level: 1.5 })).status).toBe(400);
  });

  it('returns 404 for an unknown department and 403 without permission', async () => {
    signIn(['settings.manage'], writeSupabase({ departmentExists: false }));
    expect((await addMember({ user_id: USER_ID })).status).toBe(404);

    signIn(['settings.view'], writeSupabase({}));
    expect((await addMember({ user_id: USER_ID })).status).toBe(403);
  });

  it('maps a foreign-key violation to 400', async () => {
    signIn(
      ['settings.manage'],
      writeSupabase({
        memberResult: {
          data: null,
          error: { code: '23503', message: 'foreign key violation' },
        },
      })
    );
    const res = await addMember({ user_id: USER_ID });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe('User is not a member of this organization');
  });
});

describe('DELETE /api/departments/[id]/members', () => {
  it('removes a member', async () => {
    const deleteRow = vi.fn();
    signIn(['settings.manage'], writeSupabase({ deleteRow }));

    const res = await removeMember(USER_ID);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(deleteRow).toHaveBeenCalled();
  });

  it('validates the query parameter', async () => {
    signIn(['settings.manage'], writeSupabase({}));
    expect((await removeMember(null)).status).toBe(400);
    expect((await removeMember('not-a-uuid')).status).toBe(400);
  });

  it('returns 404 for a missing department or missing member row', async () => {
    signIn(['settings.manage'], writeSupabase({ departmentExists: false }));
    expect((await removeMember(USER_ID)).status).toBe(404);

    signIn(
      ['settings.manage'],
      writeSupabase({ memberResult: { data: null, error: null } })
    );
    expect((await removeMember(USER_ID)).status).toBe(404);
  });

  it('requires settings.manage', async () => {
    signIn(['settings.view'], writeSupabase({}));
    expect((await removeMember(USER_ID)).status).toBe(403);
  });
});
