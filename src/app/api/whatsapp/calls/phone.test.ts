import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  context: vi.fn(),
  requireLine: vi.fn(),
  // The daily cap is a count of voice_calls, read with the service role.
  count: { value: 1, error: null as { message: string } | null },
  countFilters: [] as unknown[][],
  events: [] as string[],
  queried: [] as string[],
}));

vi.mock('@/lib/auth/account', () => ({
  requirePermission: async () => h.context(),
  requireAnyPermission: async () => h.context(),
  toErrorResponse: (error: { status?: number; message?: string }) =>
    Response.json({ error: error.message }, { status: error.status ?? 500 }),
}));
vi.mock('@/lib/auth/permissions', () => ({
  requireLine: (...args: unknown[]) => h.requireLine(...args),
}));
vi.mock('@/lib/rate-limit', () => ({
  RATE_LIMITS: { send: {} },
  checkRateLimit: () => ({ success: true }),
  rateLimitResponse: () => Response.json({}, { status: 429 }),
}));
vi.mock('@/lib/flows/admin-client', () => ({
  supabaseAdmin: () => ({
    from: (name: string) => {
      if (name !== 'voice_calls')
        return { upsert: async () => ({ error: null }) };
      const chain: unknown = new Proxy(
        {},
        {
          get(_target, prop: string) {
            if (prop === 'then')
              return (resolve: (value: unknown) => void) => {
                h.events.push('count');
                resolve({ count: h.count.value, error: h.count.error });
              };
            return (...args: unknown[]) => {
              h.countFilters.push([prop, ...args]);
              return chain;
            };
          },
        }
      );
      return chain;
    },
  }),
}));
vi.mock('@/lib/simson/webhook-signature', () => ({
  createAgentCallWsToken: () => 'ws-token',
}));

import { POST } from './route';
import { DELETE, GET } from './[runId]/route';
import { GET as listenerTokens } from './listener-tokens/route';

const MINE = '11111111-1111-4111-8111-111111111111';
const THEIRS = '22222222-2222-4222-8222-222222222222';

const line = (line_id: string, customer_ref: string, status = 'assigned') => ({
  line_id,
  customer_ref,
  status,
  route_id: `route-of-${line_id}`,
  number: '+918000000001',
  kind: 'did',
  incoming_media_id: 'media-1',
});

let lines: ReturnType<typeof line>[];
let source: string;
let remoteState: string;
const requests: { method: string; url: string; body?: unknown }[] = [];
const writes: { op: string; values: Record<string, unknown> }[] = [];
let stored: Record<string, unknown>;
let contactRow: Record<string, unknown> | null;
let dialError: { status: number; body: Record<string, unknown> } | null;
let endFails: boolean;
const numberRows = [MINE, THEIRS].map((id) => ({
  id,
  number: '+918000000001',
  inbound_media_route_id: `media-of-${id}`,
}));

const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
  const method = init.method as string;
  const body = init.body ? JSON.parse(init.body as string) : undefined;
  requests.push({ method, url, body });
  if (url.endsWith('/trunks/lines'))
    return new Response(JSON.stringify({ items: lines }));
  if (method === 'POST' && dialError)
    return new Response(JSON.stringify(dialError.body), {
      status: dialError.status,
    });
  if (method === 'DELETE' && endFails)
    return new Response('{}', { status: 500 });
  const id =
    new Headers(init.headers).get('Idempotency-Key') ?? url.split('/').pop();
  return new Response(
    JSON.stringify({ id, call_id: 'call-1', state: remoteState, source }),
    { status: method === 'POST' ? 202 : 200 }
  );
});

// Every query resolves to the current voice_calls row; other tables are empty.
function table(name: string) {
  h.queried.push(name);
  let single = false;
  const chain: Record<string, unknown> = new Proxy(
    {},
    {
      get(_target, prop: string) {
        if (prop === 'then')
          return (resolve: (value: unknown) => void) =>
            resolve({
              data:
                name === 'phone_lines'
                  ? numberRows
                  : name === 'voice_calls' && single
                    ? stored
                    : name === 'contacts' && single
                      ? contactRow
                      : null,
              error: null,
            });
        return (values: Record<string, unknown>) => {
          if (prop === 'insert' || prop === 'update') {
            writes.push({ op: prop, values });
            h.events.push(prop);
            stored = { ...stored, ...values };
          }
          if (prop === 'single' || prop === 'maybeSingle') single = true;
          return chain;
        };
      },
    }
  ) as Record<string, unknown>;
  return chain;
}

const post = (body: unknown) =>
  POST(
    new Request('https://app.test/api/whatsapp/calls', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  );
const params = (runId: string) => ({ params: Promise.resolve({ runId }) });
const dials = () => requests.filter((r) => r.method === 'POST');

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('SIMSON_API_TOKEN', 'test-token');
  vi.stubGlobal('fetch', fetchMock);
  h.requireLine.mockResolvedValue(undefined);
  h.context.mockResolvedValue({
    accountId: 'acc-1',
    userId: 'user-1',
    role: 'agent',
    supabase: { from: table },
  });
  lines = [line(MINE, 'acc-1'), line(THEIRS, 'acc-2')];
  source = 'media:44444444-4444-4444-8444-444444444444';
  remoteState = 'queued';
  stored = {};
  contactRow = null;
  dialError = null;
  endFails = false;
  h.count = { value: 1, error: null };
  h.countFilters.length = 0;
  h.events.length = 0;
  h.queried.length = 0;
  requests.length = 0;
  writes.length = 0;
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('POST /api/whatsapp/calls from a phone number', () => {
  it('dials from the account’s own number and records it', async () => {
    const res = await post({
      phone_line_id: MINE,
      phone: '98765 43210',
      from_number: '+10000000000',
    });
    expect(res.status).toBe(202);
    expect(dials()).toEqual([
      {
        method: 'POST',
        url: expect.stringContaining(`/trunks/lines/${MINE}/calls`),
        body: { to: '+919876543210' },
      },
    ]);
    expect(writes[0]).toMatchObject({
      op: 'insert',
      values: {
        account_id: 'acc-1',
        phone_line_id: MINE,
        from_number: '+918000000001',
        to_number: '+919876543210',
        state: 'queued',
      },
    });
    expect(writes[0].values).not.toHaveProperty('whatsapp_config_id');
  });

  it('looks up the contact while the line grant is still being checked', async () => {
    const grant = Promise.withResolvers<void>();
    h.requireLine.mockReturnValue(grant.promise);
    const pending = post({ phone_line_id: MINE, phone: '+919876543210' });
    await vi.waitFor(() => expect(h.queried).toContain('contacts'), {
      timeout: 200,
    });
    expect(writes).toHaveLength(0);
    expect(dials()).toHaveLength(0);
    grant.resolve();
    expect((await pending).status).toBe(202);
  });

  it('never dials on another account’s number', async () => {
    const res = await post({ phone_line_id: THEIRS, phone: '+919876543210' });
    expect(res.status).toBe(404);
    expect(dials()).toHaveLength(0);
    expect(writes).toHaveLength(0);
  });

  it('respects the line grant', async () => {
    h.requireLine.mockRejectedValue(
      Object.assign(new Error('No access to this line'), { status: 403 })
    );
    const res = await post({ phone_line_id: MINE, phone: '+919876543210' });
    expect(res.status).toBe(403);
    expect(dials()).toHaveLength(0);
  });

  it('does not dial on a paused number', async () => {
    lines = [line(MINE, 'acc-1', 'suspended')];
    const res = await post({ phone_line_id: MINE, phone: '+919876543210' });
    expect(res.status).toBe(409);
    expect(dials()).toHaveLength(0);
  });

  it('ends a run that would ring a desk phone instead of the browser', async () => {
    source = '55555555-5555-4555-8555-555555555555';
    const res = await post({ phone_line_id: MINE, phone: '+919876543210' });
    expect(res.status).toBe(409);
    expect(requests.at(-1)).toMatchObject({
      method: 'DELETE',
      url: expect.stringContaining(`/routes/route-of-${MINE}/runs/`),
    });
    expect(writes.at(-1)?.values).toMatchObject({
      state: 'rejected',
      failure_code: 'browser_audio_not_configured',
    });
  });
});

describe('progress and hang-up for a phone number call', () => {
  beforeEach(() => {
    stored = {
      id: 'run-1',
      account_id: 'acc-1',
      phone_line_id: MINE,
      initiated_by_user_id: 'user-1',
      state: 'ringing',
    };
  });
  const runUrl = `/v1/developer/routes/route-of-${MINE}/runs/run-1`;

  it('reads progress from the number’s own route', async () => {
    remoteState = 'active';
    const res = await GET(
      new Request('https://app.test/x?refresh=1'),
      params('run-1')
    );
    expect((await res.json()).call.state).toBe('active');
    expect(requests.at(-1)?.url).toContain(runUrl);
  });

  it('hangs up on the number’s own route', async () => {
    remoteState = 'cancelled';
    const res = await DELETE(new Request('https://app.test/x'), params('run-1'));
    expect(res.status).toBe(200);
    expect(requests.at(-1)).toMatchObject({
      method: 'DELETE',
      url: expect.stringContaining(runUrl),
    });
  });
});

describe('incoming call listeners', () => {
  it('only listens on numbers the member was granted', async () => {
    h.context.mockResolvedValue({
      accountId: 'acc-1',
      userId: 'user-1',
      supabase: {
        from: table,
        rpc: async (_name: string, args: { line_id: string }) => ({
          data: args.line_id === MINE,
          error: null,
        }),
      },
    });
    const { lines: listening } = await (await listenerTokens()).json();
    expect(listening).toMatchObject([
      { lineKey: `media-of-${MINE}`, channel: 'phone', token: 'ws-token' },
    ]);
  });
});

describe('spend limits on the shared wallet', () => {
  const call = (phone = '+919876543210') =>
    post({ phone_line_id: MINE, phone });

  it('refuses a country other than the number’s own', async () => {
    const res = await call('+44 20 7183 8750');
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe('destination_not_allowed');
    expect(dials()).toHaveLength(0);
    expect(writes).toHaveLength(0);
  });

  it('allows countries the operator adds', async () => {
    vi.stubEnv('SIMSON_CALL_COUNTRIES', '971, 44');
    expect((await call('+44 20 7183 8750')).status).toBe(202);
    expect((await call()).status).toBe(202);
  });

  it('applies the country rule to stored contacts too', async () => {
    contactRow = { id: 'ct-1', phone: '+44 20 7183 8750' };
    const res = await post({ phone_line_id: MINE, contact_id: 'ct-1' });
    expect(res.status).toBe(403);
    expect(dials()).toHaveLength(0);
  });

  it('counts the account’s calls today, after recording this one', async () => {
    await call();
    expect(h.events.indexOf('insert')).toBeLessThan(h.events.indexOf('count'));
    const today = `${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`;
    expect(h.countFilters).toEqual(
      expect.arrayContaining([
        ['eq', 'account_id', 'acc-1'],
        ['eq', 'direction', 'outbound'],
        ['not', 'phone_line_id', 'is', null],
        ['gte', 'created_at', today],
      ])
    );
  });

  it.each([
    [undefined, 200, 202],
    [undefined, 201, 429],
    ['5', 5, 202],
    ['5', 6, 429],
    ['not-a-number', 201, 429],
    ['0', 1, 429],
  ])('limit %s: call number %i answers %i', async (limit, count, status) => {
    if (limit !== undefined) vi.stubEnv('SIMSON_DAILY_CALL_LIMIT', limit);
    h.count.value = count;
    const res = await call();
    expect(res.status).toBe(status);
    expect(dials()).toHaveLength(status === 202 ? 1 : 0);
    if (status === 429)
      expect(writes.at(-1)?.values).toMatchObject({
        state: 'rejected',
        failure_code: 'daily_call_limit',
      });
  });

  it('does not dial when the calls cannot be counted', async () => {
    h.count.error = { message: 'database unavailable' };
    expect((await call()).status).toBe(503);
    expect(dials()).toHaveLength(0);
  });
});

describe('numbers typed into the dial box', () => {
  it.each([
    ['+91 98765 43210', '+919876543210'],
    ['0091 98765 43210', '+919876543210'],
    ['98765 43210', '+919876543210'],
    ['098765-43210', '+919876543210'],
    ['022 2345 6789', '+912223456789'],
  ])('dials %s as %s', async (typed, dialled) => {
    const res = await post({ phone_line_id: MINE, phone: typed });
    expect(res.status).toBe(202);
    expect(dials()[0].body).toEqual({ to: dialled });
  });

  it.each(['2025550123', '919876543210', '1800123456', '12345'])(
    'refuses %s instead of guessing a country',
    async (typed) => {
      const res = await post({ phone_line_id: MINE, phone: typed });
      expect(res.status).toBe(400);
      expect((await res.json()).error).toContain('country code');
      expect(dials()).toHaveLength(0);
    }
  );

  it('guesses nothing on a number outside India', async () => {
    lines = [{ ...line(MINE, 'acc-1'), number: '+97141234567' }];
    const res = await post({ phone_line_id: MINE, phone: '9876543210' });
    expect(res.status).toBe(400);
    expect(dials()).toHaveLength(0);
  });

  it('still reads saved contacts that lack a +', async () => {
    contactRow = { id: 'ct-1', phone: '919876543210' };
    const res = await post({ phone_line_id: MINE, contact_id: 'ct-1' });
    expect(res.status).toBe(202);
    expect(dials()[0].body).toEqual({ to: '+919876543210' });
  });
});

describe('when Simson refuses or cannot cancel', () => {
  const call = () => post({ phone_line_id: MINE, phone: '+919876543210' });

  it.each(['insufficient_credits', 'line_unavailable'])(
    'explains %s without wallet instructions',
    async (code) => {
      dialError = {
        status: code === 'insufficient_credits' ? 402 : 409,
        body: { code, message: 'Fund the wallet: a settled payment is due.' },
      };
      const { error } = await (await call()).json();
      expect(error).toContain('contact us');
      expect(error).not.toMatch(/wallet|fund|payment|credit/i);
    }
  );

  it('keeps a run it could not cancel as uncertain, so it can be hung up', async () => {
    source = '55555555-5555-4555-8555-555555555555';
    endFails = true;
    const res = await call();
    expect(res.status).toBe(409);
    expect(writes.at(-1)?.values).toMatchObject({
      state: 'uncertain',
      ended_at: null,
    });
    // The browser uses this to try hanging up again.
    expect((await res.json()).call).toMatchObject({
      id: expect.any(String),
      state: 'uncertain',
    });
  });
});
