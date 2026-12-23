import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  requireRole: vi.fn(),
  requireLine: vi.fn(),
  resolveCall: vi.fn(),
  startCall: vi.fn(),
  listSenders: vi.fn(),
  selectMediaSource: vi.fn(),
  callDestination: vi.fn(),
  createWsToken: vi.fn(),
}));

vi.mock('@/lib/auth/account', () => ({
  requirePermission: (...args: unknown[]) => h.requireRole(...args),
  toErrorResponse: (error: { status?: number; message?: string }) =>
    Response.json(
      { error: error.message ?? 'Internal server error' },
      { status: error.status ?? 500 }
    ),
}));

vi.mock('@/lib/auth/permissions', () => ({
  requireLine: (...args: unknown[]) => h.requireLine(...args),
}));

vi.mock('@/lib/rate-limit', () => ({
  RATE_LIMITS: { send: { limit: 60, windowMs: 60_000 } },
  checkRateLimit: () => ({ success: true, remaining: 59, reset: 0, limit: 60 }),
  rateLimitResponse: () => Response.json({}, { status: 429 }),
}));

vi.mock('@/lib/simson/client', () => ({
  listWhatsAppSenders: (...args: unknown[]) => h.listSenders(...args),
  selectMediaSource: (...args: unknown[]) => h.selectMediaSource(...args),
  startWhatsAppCall: (...args: unknown[]) => h.startCall(...args),
  callDestination: (...args: unknown[]) => h.callDestination(...args),
  SimsonApiError: class SimsonApiError extends Error {
    code = 'simson_error';
    status = 502;
  },
}));

vi.mock('@/lib/simson/webhook-signature', () => ({
  createAgentCallWsToken: (...args: unknown[]) => h.createWsToken(...args),
}));

vi.mock('@/lib/whatsapp/resolve-call-conversation', () => ({
  resolveCallConversation: (...args: unknown[]) => h.resolveCall(...args),
}));

import { POST } from './route';

type QueryResult = { data: unknown; error: unknown };

function makeSupabase(queues: Record<string, QueryResult[]>) {
  const remaining: Record<string, QueryResult[]> = {};
  for (const [table, list] of Object.entries(queues)) {
    remaining[table] = [...list];
  }
  const inserts: Array<{ table: string; values: Record<string, unknown> }> = [];
  const db = {
    from(table: string) {
      const next = () =>
        remaining[table]?.shift() ?? {
          data: null,
          error: { message: `unexpected query on ${table}` },
        };
      const proxy: unknown = new Proxy(
        {},
        {
          get(_target, prop) {
            if (prop === 'then')
              return (resolve: (value: unknown) => void) => resolve(next());
            if (prop === 'insert')
              return (values: Record<string, unknown>) => {
                inserts.push({ table, values });
                return proxy;
              };
            if (prop === 'single' || prop === 'maybeSingle')
              return async () => next();
            return () => proxy;
          },
        }
      );
      return proxy;
    },
  };
  return { db: db as never, inserts };
}

function request(body: Record<string, unknown>) {
  return new Request('https://app.test/api/whatsapp/calls', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  h.requireLine.mockResolvedValue(undefined);
  h.resolveCall.mockResolvedValue({
    conversationId: 'conv-1',
    contactId: 'ct-1',
    configId: 'line-1',
  });
  h.listSenders.mockResolvedValue([
    { from: '+917428996006', sources: [] },
  ]);
  h.selectMediaSource.mockReturnValue({
    from: '+917428996006',
    mediaSource: 'media:a1e2bc18-9d18-4be2-a34b-183f125423ea',
  });
  h.callDestination.mockReturnValue('+919876543210');
  h.startCall.mockResolvedValue({
    id: 'run-1',
    call_id: 'sim-call-1',
    state: 'queued',
  });
  h.createWsToken.mockReturnValue('ws-token');
});

describe('POST /api/whatsapp/calls — setup time', () => {
  const line = {
    data: {
      id: 'line-1',
      display_phone_number: '+917428996006',
      phone_number_id: 'pn-1',
      waba_id: 'waba-1',
    },
    error: null,
  };
  const conversation = {
    data: {
      id: 'conv-1',
      contact_id: 'ct-1',
      whatsapp_config_id: 'line-1',
      group_id: null,
      contacts: { id: 'ct-1', phone: '+919876543210', name: 'Ada' },
    },
    error: null,
  };

  it('checks the selected line while the conversation is still loading', async () => {
    const slow = Promise.withResolvers<unknown>();
    const { db } = makeSupabase({
      conversations: [slow.promise as never],
      whatsapp_config: [line],
      voice_calls: [
        { data: { id: 'run-1' }, error: null },
        { data: null, error: null },
      ],
    });
    h.requireRole.mockResolvedValue({
      supabase: db,
      accountId: 'acc-1',
      userId: 'user-1',
    });

    const pending = POST(
      request({ conversation_id: 'conv-1', whatsapp_config_id: 'line-1' })
    );
    await vi.waitFor(() => expect(h.requireLine).toHaveBeenCalled(), {
      timeout: 200,
    });
    expect(h.startCall).not.toHaveBeenCalled();

    slow.resolve(conversation);
    expect((await pending).status).toBe(202);
    expect(h.requireLine).toHaveBeenCalledTimes(1);
  });

  it('never dials when the line check fails', async () => {
    const { db, inserts } = makeSupabase({
      conversations: [conversation],
      whatsapp_config: [line],
    });
    h.requireRole.mockResolvedValue({
      supabase: db,
      accountId: 'acc-1',
      userId: 'user-1',
    });
    h.requireLine.mockRejectedValue(
      Object.assign(new Error('No access to this line'), { status: 403 })
    );

    const res = await POST(
      request({ conversation_id: 'conv-1', whatsapp_config_id: 'line-1' })
    );

    expect(res.status).toBe(403);
    expect(inserts).toHaveLength(0);
    expect(h.startCall).not.toHaveBeenCalled();
  });
});

describe('POST /api/whatsapp/calls — direct number', () => {
  it('resolves the conversation from a phone number and places the call', async () => {
    const { db, inserts } = makeSupabase({
      whatsapp_config: [
        { data: { id: 'line-1' }, error: null },
        {
          data: {
            id: 'line-1',
            display_phone_number: '+917428996006',
            phone_number_id: 'pn-1',
            waba_id: 'waba-1',
          },
          error: null,
        },
      ],
      conversations: [
        {
          data: {
            id: 'conv-1',
            contact_id: 'ct-1',
            whatsapp_config_id: 'line-1',
            group_id: null,
            contacts: { id: 'ct-1', phone: '+919876543210', name: 'Ada' },
          },
          error: null,
        },
      ],
      voice_calls: [
        {
          data: { id: 'run-1', conversation_id: 'conv-1', contact_id: 'ct-1' },
          error: null,
        },
        {
          data: { id: 'run-1', conversation_id: 'conv-1', state: 'queued' },
          error: null,
        },
      ],
    });
    h.requireRole.mockResolvedValue({
      supabase: db,
      accountId: 'acc-1',
      userId: 'user-1',
    });

    const res = await POST(
      request({
        phone: '+919876543210',
        name: 'Ada',
        whatsapp_config_id: 'line-1',
      })
    );

    expect(res.status).toBe(202);
    expect(h.resolveCall).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        accountId: 'acc-1',
        userId: 'user-1',
        phone: '+919876543210',
        name: 'Ada',
        requestedConfigId: 'line-1',
      })
    );
    const insert = inserts.find((entry) => entry.table === 'voice_calls');
    expect(insert?.values).toMatchObject({
      conversation_id: 'conv-1',
      contact_id: 'ct-1',
      whatsapp_config_id: 'line-1',
      to_number: '+919876543210',
    });
    expect(h.startCall).toHaveBeenCalledWith(
      expect.objectContaining({ to: '+919876543210', from: '+917428996006' })
    );
  });

  it('rejects a request with neither conversation_id nor phone', async () => {
    h.requireRole.mockResolvedValue({
      supabase: makeSupabase({}).db,
      accountId: 'acc-1',
      userId: 'user-1',
    });

    const res = await POST(request({}));
    expect(res.status).toBe(400);
    const payload = (await res.json()) as { error?: string };
    expect(payload.error).toBe('conversation_id or phone is required');
    expect(h.resolveCall).not.toHaveBeenCalled();
  });

  it('places a conversation call on the selected line even when the conversation belongs to another', async () => {
    const { db, inserts } = makeSupabase({
      whatsapp_config: [
        {
          data: {
            id: 'line-req',
            display_phone_number: '+917428996006',
            phone_number_id: 'pn-1',
            waba_id: 'waba-1',
          },
          error: null,
        },
      ],
      conversations: [
        {
          data: {
            id: 'conv-1',
            contact_id: 'ct-1',
            whatsapp_config_id: 'line-old',
            group_id: null,
            contacts: { id: 'ct-1', phone: '+919876543210', name: 'Ada' },
          },
          error: null,
        },
      ],
      voice_calls: [
        {
          data: { id: 'run-1', conversation_id: 'conv-1', contact_id: 'ct-1' },
          error: null,
        },
        {
          data: { id: 'run-1', conversation_id: 'conv-1', state: 'queued' },
          error: null,
        },
      ],
    });
    h.requireRole.mockResolvedValue({
      supabase: db,
      accountId: 'acc-1',
      userId: 'user-1',
    });

    const res = await POST(
      request({ conversation_id: 'conv-1', whatsapp_config_id: 'line-req' })
    );

    expect(res.status).toBe(202);
    const insert = inserts.find((entry) => entry.table === 'voice_calls');
    expect(insert?.values).toMatchObject({
      conversation_id: 'conv-1',
      whatsapp_config_id: 'line-req',
    });
  });
});
