import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  isOwner: true,
  rpcCalls: [] as { fn: string; args: Record<string, unknown> }[],
  rpcData: {
    rows: [],
    total: 0,
    action_counts: {},
    actors: [],
    line_labels: {},
    role_labels: {},
  },
  rpcError: null as { code: string; message: string } | null,
}));

vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    auth: {
      getUser: async () => ({
        data: { user: state.isOwner ? { id: 'owner-user' } : null },
        error: state.isOwner ? null : { message: 'no session' },
      }),
    },
    rpc: async (fn: string, args: Record<string, unknown>) => {
      if (fn === 'is_platform_owner') {
        return { data: state.isOwner, error: null };
      }
      state.rpcCalls.push({ fn, args });
      return { data: state.rpcData, error: state.rpcError };
    },
  }),
}));

const ACCOUNT = '123e4567-e89b-42d3-a456-426614174000';
const ACTOR = '223e4567-e89b-42d3-a456-426614174000';

function getRequest(query = '') {
  return new Request(`http://localhost/api/platform/audit${query}`);
}

beforeEach(() => {
  state.isOwner = true;
  state.rpcCalls = [];
  state.rpcError = null;
});

describe('GET /api/platform/audit', () => {
  it('calls platform_audit_read with safe defaults', async () => {
    const { GET } = await import('./route');
    const response = await GET(getRequest());
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(state.rpcCalls).toEqual([
      {
        fn: 'platform_audit_read',
        args: {
          p_account: null,
          p_limit: 100,
          p_offset: 0,
          p_search: null,
          p_actions: null,
          p_search_actions: null,
          p_actor_id: null,
          p_actor_kind: null,
          p_include_reads: false,
          p_from: null,
          p_to: null,
        },
      },
    ]);
  });

  it('maps categories to actions and read inclusion', async () => {
    const { GET } = await import('./route');
    await GET(getRequest('?category=views'));
    await GET(getRequest('?category=people'));
    await GET(getRequest('?category=organizations'));

    expect(state.rpcCalls[0]?.args).toMatchObject({
      p_actions: ['platform.read'],
      p_include_reads: true,
    });
    expect(state.rpcCalls[1]?.args).toMatchObject({
      p_include_reads: false,
    });
    expect(state.rpcCalls[1]?.args.p_actions).toEqual(
      expect.arrayContaining(['overrides', 'invite', 'remove_member'])
    );
    expect(state.rpcCalls[2]?.args.p_actions).toEqual(
      expect.arrayContaining([
        'platform.create_organization',
        'platform.status',
      ])
    );
  });

  it('maps search terms and action synonyms', async () => {
    const { GET } = await import('./route');
    await GET(getRequest('?search=invited'));
    expect(state.rpcCalls[0]?.args).toMatchObject({
      p_search: 'invited',
      p_search_actions: expect.arrayContaining(['invite']),
    });

    state.rpcCalls = [];
    await GET(getRequest('?search=%20%20%20'));
    expect(state.rpcCalls[0]?.args).toMatchObject({
      p_search: null,
      p_search_actions: null,
    });
  });

  it('forwards account, actor, date and pagination filters', async () => {
    const { GET } = await import('./route');
    const response = await GET(
      getRequest(
        `?account_id=${ACCOUNT}&actor_id=${ACTOR}&actor_kind=member&limit=25&offset=50&from=2026-12-01T00:00:00.000Z&to=2026-12-19T00:00:00.000Z`
      )
    );
    expect(response.status).toBe(200);
    expect(state.rpcCalls[0]?.args).toMatchObject({
      p_account: ACCOUNT,
      p_limit: 25,
      p_offset: 50,
      p_actor_id: ACTOR,
      p_actor_kind: 'member',
      p_from: '2026-12-01T00:00:00.000Z',
      p_to: '2026-12-19T00:00:00.000Z',
    });
  });

  it('rejects malformed input before calling the database', async () => {
    const { GET } = await import('./route');
    const badQueries = [
      '?account_id=not-a-uuid',
      '?actor_id=not-a-uuid',
      '?actor_kind=root',
      '?category=everything',
      '?limit=0',
      '?limit=201',
      '?offset=-1',
      `?search=${'a'.repeat(101)}`,
      '?from=not-a-date',
      '?to=not-a-date',
      '?from=2026-12-19T00:00:00.000Z&to=2026-12-01T00:00:00.000Z',
    ];
    for (const query of badQueries) {
      const response = await GET(getRequest(query));
      expect(response.status, query).toBe(400);
    }
    expect(state.rpcCalls).toEqual([]);
  });

  it('requires the platform owner', async () => {
    state.isOwner = false;
    const { GET } = await import('./route');
    const response = await GET(getRequest());
    expect([401, 403]).toContain(response.status);
    expect(state.rpcCalls).toEqual([]);
  });

  it('maps database errors to HTTP statuses', async () => {
    const { GET } = await import('./route');
    state.rpcError = { code: '42501', message: 'Platform Owner required' };
    let response = await GET(getRequest());
    expect(response.status).toBe(403);

    state.rpcError = { code: '22023', message: 'Invalid pagination' };
    response = await GET(getRequest());
    expect(response.status).toBe(400);

    state.rpcError = { code: 'XX000', message: 'boom' };
    response = await GET(getRequest());
    expect(response.status).toBe(500);
  });
});
