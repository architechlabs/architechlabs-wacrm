import { afterEach, describe, expect, it, vi } from 'vitest';

// getCurrentAccount resolves the caller's account context. The
// regression this file guards (issue #294): account loading must NOT
// depend on a PostgREST embedded FK join (`accounts!inner`), because a
// stale schema cache makes that embed fail hard and blanks the whole
// context. It must instead read the profile and then the account with
// two plain point queries.

// ------------------------------------------------------------
// Chainable Supabase query-builder mock. Each `.from(table)` hands back
// a thenable builder pre-loaded with the result queued for that table,
// so we can assert which tables were queried and with what filters.
// ------------------------------------------------------------
interface BuilderCall {
  table: string;
  columns?: string;
  eqArgs: [string, unknown][];
}

function makeClient(opts: {
  user: { id: string } | null;
  userErr?: unknown;
  byTable: Record<string, { data: unknown; error: unknown }>;
}) {
  const calls: BuilderCall[] = [];

  const from = (table: string) => {
    const call: BuilderCall = { table, eqArgs: [] };
    calls.push(call);
    const builder = {
      select(columns: string) {
        call.columns = columns;
        return builder;
      },
      eq(col: string, val: unknown) {
        call.eqArgs.push([col, val]);
        return builder;
      },
      maybeSingle() {
        return Promise.resolve(
          opts.byTable[table] ?? { data: null, error: null }
        );
      },
    };
    return builder;
  };

  return {
    calls,
    client: {
      auth: {
        getUser: vi.fn(() =>
          Promise.resolve({
            data: { user: opts.user },
            error: opts.userErr ?? null,
          })
        ),
      },
      from,
      rpc: vi.fn(async () => {
        const profile = opts.byTable.profiles;
        const account = opts.byTable.accounts;
        if (profile?.error || account?.error)
          return { data: null, error: profile?.error || account?.error };
        const p = profile?.data as {
          account_id: string | null;
          account_role: string;
        } | null;
        const a = account?.data as { id: string; name: string } | null;
        return {
          error: null,
          data: {
            isPlatformOwner: false,
            membership: p?.account_id
              ? {
                  user_id: opts.user?.id,
                  account_id: p.account_id,
                  membership_role: ['owner', 'admin'].includes(p.account_role)
                    ? 'admin'
                    : 'member',
                  status: 'active',
                  effective_permissions:
                    p.account_role === 'agent'
                      ? ['inbox.view', 'inbox.send']
                      : ['inbox.view'],
                }
              : null,
            account: a
              ? {
                  ...a,
                  status: 'active',
                  owner_user_id:
                    p?.account_role === 'owner'
                      ? opts.user?.id
                      : 'another-owner',
                }
              : null,
            lineGrants: [],
          },
        };
      }),
    },
  };
}

const createClient = vi.fn();
vi.mock('@/lib/supabase/server', () => ({
  createClient: () => createClient(),
}));

// The middleware-verified user id header. Null means "no header" — the
// fallback-to-getUser path every pre-existing test exercises.
const { mockVerifiedUser } = vi.hoisted(() => ({
  mockVerifiedUser: { value: null as string | null },
}));
vi.mock('next/headers', () => ({
  headers: async () => ({
    get: (name: string) =>
      name === 'x-wacrm-user-id' ? mockVerifiedUser.value : null,
  }),
}));

const { getCurrentAccount, UnauthorizedError, ForbiddenError } =
  await import('./account');

afterEach(() => {
  vi.clearAllMocks();
  mockVerifiedUser.value = null;
});

describe('getCurrentAccount', () => {
  it('resolves membership through the context RPC without a PostgREST embedded join', async () => {
    const { client, calls } = makeClient({
      user: { id: 'user-1' },
      byTable: {
        profiles: {
          data: { account_id: 'acct-1', account_role: 'owner' },
          error: null,
        },
        accounts: { data: { id: 'acct-1', name: 'Acme' }, error: null },
      },
    });
    createClient.mockReturnValue(client);

    const ctx = await getCurrentAccount();

    expect(ctx).toMatchObject({
      userId: 'user-1',
      accountId: 'acct-1',
      role: 'owner',
      account: { id: 'acct-1', name: 'Acme' },
    });

    expect(calls).toEqual([]);
    expect(client.rpc).toHaveBeenCalledWith('get_rbac_context');
  });

  it('throws UnauthorizedError when there is no session', async () => {
    const { client } = makeClient({ user: null, byTable: {} });
    createClient.mockReturnValue(client);
    await expect(getCurrentAccount()).rejects.toBeInstanceOf(UnauthorizedError);
  });

  it("maps a profiles query error to 'Could not load account context'", async () => {
    const { client } = makeClient({
      user: { id: 'user-1' },
      byTable: {
        profiles: { data: null, error: { code: 'PGRST200' } },
      },
    });
    createClient.mockReturnValue(client);
    await expect(getCurrentAccount()).rejects.toThrow(
      'Could not load account context'
    );
  });

  it("maps an accounts query error to 'Could not load account context'", async () => {
    // The exact #294 shape if the embed were still in play, but now on
    // the decoupled accounts lookup: profile resolves, account read errors.
    const { client } = makeClient({
      user: { id: 'user-1' },
      byTable: {
        profiles: {
          data: { account_id: 'acct-1', account_role: 'admin' },
          error: null,
        },
        accounts: { data: null, error: { code: 'PGRST200' } },
      },
    });
    createClient.mockReturnValue(client);
    const err = await getCurrentAccount().catch((e) => e);
    expect(err).toBeInstanceOf(ForbiddenError);
    expect(err.message).toBe('Could not load account context');
  });

  it('rejects a profile not linked to an account', async () => {
    const { client } = makeClient({
      user: { id: 'user-1' },
      byTable: {
        profiles: {
          data: { account_id: null, account_role: null },
          error: null,
        },
      },
    });
    createClient.mockReturnValue(client);
    await expect(getCurrentAccount()).rejects.toThrow(
      'Waiting for an organization invitation'
    );
  });

  it('rejects an account_id that resolves to no readable account', async () => {
    const { client } = makeClient({
      user: { id: 'user-1' },
      byTable: {
        profiles: {
          data: { account_id: 'acct-1', account_role: 'viewer' },
          error: null,
        },
        accounts: { data: null, error: null },
      },
    });
    createClient.mockReturnValue(client);
    await expect(getCurrentAccount()).rejects.toThrow(
      'Waiting for an organization invitation'
    );
  });

  it('trusts the middleware-verified user header and skips the duplicate getUser call', async () => {
    const verifiedId = '11111111-2222-3333-4444-555555555555';
    mockVerifiedUser.value = verifiedId;
    const { client } = makeClient({
      // opts.user drives the rpc membership shape; the header id is
      // what the context must resolve to. They match here, as they
      // always do on a real request (both derive from the same JWT).
      user: { id: verifiedId },
      byTable: {
        profiles: {
          data: { account_id: 'acct-1', account_role: 'owner' },
          error: null,
        },
        accounts: { data: { id: 'acct-1', name: 'Acme' }, error: null },
      },
    });
    createClient.mockReturnValue(client);

    const ctx = await getCurrentAccount();

    expect(ctx.userId).toBe(verifiedId);
    expect(client.auth.getUser).not.toHaveBeenCalled();
    expect(client.rpc).toHaveBeenCalledWith('get_rbac_context');
  });

  it('ignores a malformed verified-user header and falls back to getUser', async () => {
    mockVerifiedUser.value = 'not-a-uuid';
    const { client } = makeClient({
      user: { id: 'user-1' },
      byTable: {
        profiles: {
          data: { account_id: 'acct-1', account_role: 'owner' },
          error: null,
        },
        accounts: { data: { id: 'acct-1', name: 'Acme' }, error: null },
      },
    });
    createClient.mockReturnValue(client);

    const ctx = await getCurrentAccount();

    expect(ctx.userId).toBe('user-1');
    expect(client.auth.getUser).toHaveBeenCalled();
  });

  it('fails closed when the verified-user header does not match the rbac membership', async () => {
    // Defense-in-depth: even if the header were somehow wrong, the
    // cross-check against the JWT-derived membership rejects it.
    mockVerifiedUser.value = '11111111-2222-3333-4444-555555555555';
    const { client } = makeClient({
      user: { id: 'a-different-user' },
      byTable: {
        profiles: {
          data: { account_id: 'acct-1', account_role: 'owner' },
          error: null,
        },
        accounts: { data: { id: 'acct-1', name: 'Acme' }, error: null },
      },
    });
    createClient.mockReturnValue(client);

    const err = await getCurrentAccount().catch((e) => e);
    expect(err).toBeInstanceOf(ForbiddenError);
    expect(err.message).toBe('Invalid membership context');
  });
});
