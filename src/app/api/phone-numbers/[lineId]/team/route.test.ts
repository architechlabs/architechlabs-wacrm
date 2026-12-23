import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  context: vi.fn(),
  upsert: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock('@/lib/auth/account', () => {
  const rank = { viewer: 0, agent: 1, admin: 2, owner: 3 };
  return {
    requireRole: async (min: keyof typeof rank) => {
      const ctx = await h.context();
      if (rank[ctx.role as keyof typeof rank] < rank[min])
        throw Object.assign(new Error('Forbidden'), { status: 403 });
      return ctx;
    },
    toErrorResponse: (error: { status?: number; message?: string }) =>
      Response.json({ error: error.message }, { status: error.status ?? 500 }),
  };
});
vi.mock('@/lib/flows/admin-client', () => ({
  supabaseAdmin: () => ({ from: () => ({ upsert: h.upsert }) }),
}));

import { GET, PUT } from './route';

const MINE = '11111111-1111-4111-8111-111111111111';
const THEIRS = '22222222-2222-4222-8222-222222222222';
const OTHER_GRANT = '55555555-5555-4555-8555-555555555555';
const BOSS = 'aaaaaaaa-0000-4000-8000-000000000001';
const SELLER = 'aaaaaaaa-0000-4000-8000-000000000002';
const VIEWER = 'aaaaaaaa-0000-4000-8000-000000000003';
const STRANGER = 'aaaaaaaa-0000-4000-8000-000000000009';

const line = (line_id: string, customer_ref: string) => ({
  line_id,
  customer_ref,
  number: '+918000000001',
  kind: 'did',
  status: 'assigned',
  incoming_media_id: 'media-1',
  incoming: 'always',
});
const member = (user_id: string, extra = {}) => ({
  account_id: 'acc-1',
  user_id,
  full_name: null,
  email: `${user_id}@example.test`,
  membership_role: 'member',
  status: 'active',
  effective_permissions: [],
  line_ids: [],
  ...extra,
});

let members: ReturnType<typeof member>[];
let manageError: { code: string; message: string } | null;
let session = 0;

const reply = (body: unknown) => new Response(JSON.stringify(body));
const fetchMock = vi.fn(async () =>
  reply({ items: [line(MINE, 'acc-1'), line(THEIRS, 'acc-2')] })
);

function signIn(role: string) {
  h.context.mockResolvedValue({
    accountId: 'acc-1',
    // A fresh user per test keeps the mutation rate limit out of the way.
    userId: role === 'owner' ? BOSS : `user-${++session}`,
    role,
    supabase: { rpc: h.rpc },
  });
}

const context = (lineId: string) => ({ params: Promise.resolve({ lineId }) });
const get = (lineId = MINE) =>
  GET(new Request('https://app.test/x'), context(lineId));
const put = (body: unknown, lineId = MINE) =>
  PUT(
    new Request('https://app.test/x', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
    context(lineId)
  );
const changes = () =>
  h.rpc.mock.calls.filter(([name]) => name === 'rbac_manage');

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('SIMSON_API_TOKEN', 'test-token');
  vi.stubGlobal('fetch', fetchMock);
  members = [
    member(BOSS, { membership_role: 'owner', full_name: 'Asha' }),
    member(SELLER, {
      effective_permissions: ['calls.make'],
      line_ids: [OTHER_GRANT],
    }),
    member(VIEWER, { status: 'deactivated' }),
  ];
  manageError = null;
  h.upsert.mockResolvedValue({ error: null });
  h.rpc.mockImplementation(async (name: string) =>
    name === 'rbac_org_read'
      ? { data: members, error: null }
      : { data: {}, error: manageError }
  );
  signIn('owner');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('who can use a number', () => {
  it('is for admins of the account that holds it', async () => {
    signIn('agent');
    expect((await get()).status).toBe(403);
    expect((await put({ user_id: SELLER, allowed: true })).status).toBe(403);
    signIn('owner');
    expect((await get(THEIRS)).status).toBe(404);
    expect((await put({ user_id: SELLER, allowed: true }, THEIRS)).status).toBe(
      404
    );
    expect(changes()).toHaveLength(0);
  });

  it('shows each active member, their access and what their role allows', async () => {
    const { members: team } = await (await get()).json();
    expect(team).toEqual([
      {
        userId: BOSS,
        name: 'Asha',
        role: 'owner',
        hasNumber: true,
        canCall: true,
        canReceive: true,
        editable: false,
      },
      {
        userId: SELLER,
        name: `${SELLER}@example.test`,
        role: 'member',
        hasNumber: false,
        canCall: true,
        canReceive: false,
        editable: true,
      },
    ]);
  });

  it('adds the number without dropping the member’s other numbers', async () => {
    expect((await put({ user_id: SELLER, allowed: true })).status).toBe(200);
    expect(changes()).toEqual([
      [
        'rbac_manage',
        {
          p_account: 'acc-1',
          p_action: 'lines',
          p_target: SELLER,
          p_payload: {
            line_ids: [OTHER_GRANT, MINE],
            expected_line_ids: [OTHER_GRANT],
          },
        },
      ],
    ]);
    // The number is mirrored first, so the grant has a row to point at.
    expect(h.upsert.mock.calls[0][0]).toMatchObject({ id: MINE });
  });

  it('removes only this number', async () => {
    members[1] = member(SELLER, { line_ids: [OTHER_GRANT, MINE] });
    await put({ user_id: SELLER, allowed: false });
    expect(changes()[0][1].p_payload).toEqual({
      line_ids: [OTHER_GRANT],
      expected_line_ids: [OTHER_GRANT, MINE],
    });
  });

  it('changes nothing for owners, strangers or a repeat', async () => {
    expect((await put({ user_id: BOSS, allowed: false })).status).toBe(400);
    expect((await put({ user_id: STRANGER, allowed: true })).status).toBe(404);
    expect((await put({ user_id: SELLER, allowed: false })).status).toBe(200);
    expect((await put({ user_id: SELLER })).status).toBe(400);
    expect(changes()).toHaveLength(0);
  });

  it('passes on the permission system’s refusal', async () => {
    manageError = { code: '42501', message: 'Only the Owner may change' };
    const res = await put({ user_id: SELLER, allowed: true });
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe('Only the Owner may change');
  });
});
