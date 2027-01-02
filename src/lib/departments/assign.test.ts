import { describe, it, expect } from 'vitest';
import {
  pickNextDepartmentMember,
  applyDepartmentToConversation,
} from './assign';

/**
 * Thenable supabase chain mock in the same style as
 * inbound-call-identity.test.ts: every method returns the chain,
 * awaiting resolves per-table fixtures. `.maybeSingle()` flips the
 * resolution to a single row; `.update()` records the written values.
 */
function mockDb(fixtures: {
  deptMembers?: Array<{
    user_id: string;
    level: number;
    last_assigned_at: string | null;
    created_at: string;
  }>;
  activeMembers?: string[];
  department?: { id: string } | null;
}) {
  const updates: Array<{ table: string; values: Record<string, unknown> }> = [];
  const db = {
    from: (table: string) => {
      let isUpdate = false;
      let single = false;
      const chain: object = new Proxy(
        {},
        {
          get(_, prop) {
            if (prop === 'then') {
              return (resolve: (v: unknown) => void) => {
                if (isUpdate) {
                  return resolve({ error: null, count: 1 });
                }
                if (table === 'department_members') {
                  return resolve({ data: fixtures.deptMembers ?? [], error: null });
                }
                if (table === 'account_members') {
                  return resolve({
                    data: (fixtures.activeMembers ?? []).map((user_id) => ({ user_id })),
                    error: null,
                  });
                }
                if (table === 'departments') {
                  return resolve({
                    data: single ? fixtures.department ?? null : fixtures.department ? [fixtures.department] : [],
                    error: null,
                  });
                }
                return resolve({ data: [], error: null });
              };
            }
            if (prop === 'update') {
              return (values: Record<string, unknown>) => {
                isUpdate = true;
                updates.push({ table, values });
                return chain;
              };
            }
            if (prop === 'maybeSingle') {
              return () => {
                single = true;
                return chain;
              };
            }
            return () => chain;
          },
        },
      );
      return chain;
    },
  };
  return { db: db as never, updates };
}

const ACCOUNT = 'acc-1';
const DEPT = 'dept-1';

function member(
  user_id: string,
  level: number,
  last_assigned_at: string | null,
  created_at = '2026-01-01T00:00:00Z',
) {
  return { user_id, level, last_assigned_at, created_at };
}

describe('pickNextDepartmentMember', () => {
  it('prefers never-assigned members (NULL cursor first)', async () => {
    const { db } = mockDb({
      deptMembers: [
        member('u-assigned', 1, '2026-01-02T00:00:00Z'),
        member('u-fresh', 1, null),
      ],
      activeMembers: ['u-assigned', 'u-fresh'],
    });
    expect(await pickNextDepartmentMember(db, ACCOUNT, DEPT)).toBe('u-fresh');
  });

  it('picks the oldest-assigned member once everyone has a cursor', async () => {
    const { db } = mockDb({
      deptMembers: [
        member('u-recent', 1, '2026-01-05T00:00:00Z'),
        member('u-oldest', 1, '2026-01-02T00:00:00Z'),
        member('u-middle', 1, '2026-01-03T00:00:00Z'),
      ],
      activeMembers: ['u-recent', 'u-oldest', 'u-middle'],
    });
    expect(await pickNextDepartmentMember(db, ACCOUNT, DEPT)).toBe('u-oldest');
  });

  it('rotates only within the lowest populated level', async () => {
    const { db } = mockDb({
      deptMembers: [
        member('u-manager', 3, null),
        member('u-frontline', 1, '2026-01-05T00:00:00Z'),
      ],
      activeMembers: ['u-manager', 'u-frontline'],
    });
    // The L3 manager is never-assigned, but the rotation stays at L1.
    expect(await pickNextDepartmentMember(db, ACCOUNT, DEPT)).toBe('u-frontline');
  });

  it('falls back to higher levels when no lower level exists', async () => {
    const { db } = mockDb({
      deptMembers: [member('u-manager', 3, null), member('u-lead', 2, null)],
      activeMembers: ['u-manager', 'u-lead'],
    });
    expect(await pickNextDepartmentMember(db, ACCOUNT, DEPT)).toBe('u-lead');
  });

  it('skips inactive members entirely', async () => {
    const { db } = mockDb({
      deptMembers: [
        member('u-inactive', 1, null),
        member('u-active', 1, '2026-01-05T00:00:00Z'),
      ],
      activeMembers: ['u-active'],
    });
    expect(await pickNextDepartmentMember(db, ACCOUNT, DEPT)).toBe('u-active');
  });

  it('returns null when the department has no active members', async () => {
    const { db } = mockDb({
      deptMembers: [member('u-inactive', 1, null)],
      activeMembers: [],
    });
    expect(await pickNextDepartmentMember(db, ACCOUNT, DEPT)).toBeNull();
  });

  it('returns null when the department has no members at all', async () => {
    const { db } = mockDb({ deptMembers: [], activeMembers: ['u-active'] });
    expect(await pickNextDepartmentMember(db, ACCOUNT, DEPT)).toBeNull();
  });

  it('stamps the winner cursor on department_members', async () => {
    const { db, updates } = mockDb({
      deptMembers: [member('u-fresh', 1, null)],
      activeMembers: ['u-fresh'],
    });
    await pickNextDepartmentMember(db, ACCOUNT, DEPT);
    const stamp = updates.find((u) => u.table === 'department_members');
    expect(stamp).toBeTruthy();
    expect(typeof stamp?.values.last_assigned_at).toBe('string');
  });
});

describe('applyDepartmentToConversation', () => {
  it('returns null when the department belongs to another account', async () => {
    const { db, updates } = mockDb({ department: null });
    const result = await applyDepartmentToConversation(db, {
      accountId: ACCOUNT,
      departmentId: DEPT,
      mode: 'round_robin',
      conversationId: 'conv-1',
    });
    expect(result).toBeNull();
    expect(updates.find((u) => u.table === 'conversations')).toBeUndefined();
  });

  it('sets department + round-robin agent on the conversation', async () => {
    const { db, updates } = mockDb({
      department: { id: DEPT },
      deptMembers: [member('u-fresh', 1, null)],
      activeMembers: ['u-fresh'],
    });
    const result = await applyDepartmentToConversation(db, {
      accountId: ACCOUNT,
      departmentId: DEPT,
      mode: 'round_robin',
      conversationId: 'conv-1',
    });
    expect(result).toEqual({ assignedAgentId: 'u-fresh' });
    const write = updates.find((u) => u.table === 'conversations');
    expect(write?.values).toMatchObject({
      department_id: DEPT,
      assigned_agent_id: 'u-fresh',
    });
  });

  it('mode none sets only the department, never an agent', async () => {
    const { db, updates } = mockDb({
      department: { id: DEPT },
      deptMembers: [member('u-fresh', 1, null)],
      activeMembers: ['u-fresh'],
    });
    const result = await applyDepartmentToConversation(db, {
      accountId: ACCOUNT,
      departmentId: DEPT,
      mode: 'none',
      conversationId: 'conv-1',
    });
    expect(result).toEqual({ assignedAgentId: null });
    const write = updates.find((u) => u.table === 'conversations');
    expect(write?.values.department_id).toBe(DEPT);
    expect(write?.values.assigned_agent_id).toBeUndefined();
    // No round-robin pick means no cursor stamp either.
    expect(updates.find((u) => u.table === 'department_members')).toBeUndefined();
  });

  it('still sets the department when round-robin finds no active member', async () => {
    const { db, updates } = mockDb({
      department: { id: DEPT },
      deptMembers: [],
      activeMembers: [],
    });
    const result = await applyDepartmentToConversation(db, {
      accountId: ACCOUNT,
      departmentId: DEPT,
      mode: 'round_robin',
      contactId: 'contact-1',
    });
    expect(result).toEqual({ assignedAgentId: null });
    const write = updates.find((u) => u.table === 'conversations');
    expect(write?.values).toMatchObject({ department_id: DEPT });
    expect(write?.values.assigned_agent_id).toBeUndefined();
  });

  it('returns null when neither conversation nor contact scope is given', async () => {
    const { db } = mockDb({ department: { id: DEPT } });
    const result = await applyDepartmentToConversation(db, {
      accountId: ACCOUNT,
      departmentId: DEPT,
      mode: 'round_robin',
    });
    expect(result).toBeNull();
  });
});
