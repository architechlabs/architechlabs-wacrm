import { beforeEach, describe, expect, it, vi } from 'vitest';

// Route-level tests for the platform workspace enter/exit endpoints.
// The security-critical behavior (who may enter, what the session grants,
// audit rows) is verified against real PostgreSQL semantics in
// src/lib/auth/platform-workspace-sql.test.ts; these tests pin the HTTP
// adapter: input validation, error propagation, and RPC wiring.

const state = vi.hoisted(() => ({
  isOwner: true,
  rpcCalls: [] as { fn: string; args: unknown }[],
  rpcData: { entered: true },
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
    rpc: async (fn: string, args: unknown) => {
      if (fn === 'is_platform_owner') {
        return { data: state.isOwner, error: null };
      }
      state.rpcCalls.push({ fn, args });
      return { data: state.rpcData, error: state.rpcError };
    },
  }),
}));

const VALID_UUID = '123e4567-e89b-42d3-a456-426614174000';

function postRequest(body: unknown, origin?: string) {
  return new Request('http://localhost/api/platform/workspace', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(origin ? { origin } : {}),
    },
    body: JSON.stringify(body),
  });
}

function deleteRequest() {
  return new Request('http://localhost/api/platform/workspace', {
    method: 'DELETE',
  });
}

beforeEach(() => {
  state.isOwner = true;
  state.rpcCalls = [];
  state.rpcError = null;
});

describe('POST /api/platform/workspace', () => {
  it('enters the workspace for a valid account id', async () => {
    const { POST } = await import('./route');
    const response = await POST(postRequest({ account_id: VALID_UUID }));
    expect(response.status).toBe(200);
    expect(state.rpcCalls).toEqual([
      { fn: 'platform_enter_org', args: { p_account: VALID_UUID } },
    ]);
  });

  it('rejects a malformed account id before touching the database', async () => {
    const { POST } = await import('./route');
    const response = await POST(postRequest({ account_id: 'not-a-uuid' }));
    expect(response.status).toBe(400);
    expect(state.rpcCalls).toEqual([]);
  });

  it('rejects a missing account id', async () => {
    const { POST } = await import('./route');
    const response = await POST(postRequest({}));
    expect(response.status).toBe(400);
    expect(state.rpcCalls).toEqual([]);
  });

  it('refuses cross-origin mutations', async () => {
    const { POST } = await import('./route');
    const response = await POST(
      postRequest({ account_id: VALID_UUID }, 'https://evil.example')
    );
    expect(response.status).toBe(403);
    expect(state.rpcCalls).toEqual([]);
  });

  it('maps the database one-workspace conflict to 409', async () => {
    state.rpcError = { code: '23505', message: 'duplicate' };
    const { POST } = await import('./route');
    const response = await POST(postRequest({ account_id: VALID_UUID }));
    expect(response.status).toBe(409);
  });

  it('surfaces permission denial for non-owners', async () => {
    state.isOwner = false;
    const { POST } = await import('./route');
    const response = await POST(postRequest({ account_id: VALID_UUID }));
    expect([401, 403]).toContain(response.status);
    expect(state.rpcCalls).toEqual([]);
  });
});

describe('DELETE /api/platform/workspace', () => {
  it('exits the active workspace', async () => {
    const { DELETE } = await import('./route');
    const response = await DELETE(deleteRequest());
    expect(response.status).toBe(200);
    expect(state.rpcCalls).toEqual([
      { fn: 'platform_exit_org', args: undefined },
    ]);
  });

  it('requires the platform owner', async () => {
    state.isOwner = false;
    const { DELETE } = await import('./route');
    const response = await DELETE(deleteRequest());
    expect([401, 403]).toContain(response.status);
    expect(state.rpcCalls).toEqual([]);
  });
});
