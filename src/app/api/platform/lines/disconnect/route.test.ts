import { beforeEach, describe, expect, it, vi } from 'vitest';

// Route-level tests for centralized line revocation. The disconnect
// semantics themselves (delete unused / mark disconnected / reassign
// default) belong to disconnectWhatsAppNumber and are tested with it;
// these tests pin the platform adapter: validation, owner gating, the
// not-found case, and the audit-channel contract.

const state = vi.hoisted(() => ({
  isOwner: true,
  rpcCalls: [] as { fn: string; args: Record<string, unknown> }[],
  auditError: null as { message: string } | null,
  disconnectResult: null as Record<string, unknown> | null,
  disconnectCalls: [] as [unknown, string, string][],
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
      return { data: null, error: state.auditError };
    },
  }),
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ admin: true }),
}));

vi.mock('@/lib/whatsapp/numbers', () => ({
  disconnectWhatsAppNumber: async (
    db: unknown,
    accountId: string,
    configId: string
  ) => {
    state.disconnectCalls.push([db, accountId, configId]);
    return state.disconnectResult;
  },
}));

const ACCOUNT = '123e4567-e89b-42d3-a456-426614174000';
const CONFIG = '223e4567-e89b-42d3-a456-426614174000';

function postRequest(body: unknown) {
  return new Request('http://localhost/api/platform/lines/disconnect', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  state.isOwner = true;
  state.rpcCalls = [];
  state.auditError = null;
  state.disconnectResult = { action: 'disconnected', reassignedDefault: null };
  state.disconnectCalls = [];
});

describe('POST /api/platform/lines/disconnect', () => {
  it('disconnects the line and writes the audit record', async () => {
    const { POST } = await import('./route');
    const response = await POST(
      postRequest({ account_id: ACCOUNT, config_id: CONFIG })
    );
    expect(response.status).toBe(200);
    expect(state.disconnectCalls[0]?.slice(1)).toEqual([ACCOUNT, CONFIG]);
    expect(state.rpcCalls).toEqual([
      {
        fn: 'platform_log_line_disconnect',
        args: {
          p_account: ACCOUNT,
          p_config_id: CONFIG,
          p_result: state.disconnectResult,
        },
      },
    ]);
  });

  it('rejects malformed ids before any side effect', async () => {
    const { POST } = await import('./route');
    const response = await POST(
      postRequest({ account_id: 'x', config_id: CONFIG })
    );
    expect(response.status).toBe(400);
    expect(state.disconnectCalls).toEqual([]);
    expect(state.rpcCalls).toEqual([]);
  });

  it('returns 404 when the line is not in the organization', async () => {
    state.disconnectResult = null;
    const { POST } = await import('./route');
    const response = await POST(
      postRequest({ account_id: ACCOUNT, config_id: CONFIG })
    );
    expect(response.status).toBe(404);
    // No audit row for a no-op — nothing happened to record.
    expect(state.rpcCalls).toEqual([]);
  });

  it('does not mask a completed disconnect when the audit write fails', async () => {
    state.auditError = { message: 'audit unavailable' };
    const { POST } = await import('./route');
    const response = await POST(
      postRequest({ account_id: ACCOUNT, config_id: CONFIG })
    );
    expect(response.status).toBe(200);
  });

  it('requires the platform owner', async () => {
    state.isOwner = false;
    const { POST } = await import('./route');
    const response = await POST(
      postRequest({ account_id: ACCOUNT, config_id: CONFIG })
    );
    expect([401, 403]).toContain(response.status);
    expect(state.disconnectCalls).toEqual([]);
  });
});
