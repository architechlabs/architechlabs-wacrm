import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  context: vi.fn(),
  upsert: vi.fn(),
  readable: vi.fn(),
  rpc: vi.fn(),
  accessible: new Set<string>(),
}));

vi.mock('@/lib/auth/account', () => {
  const rank = { viewer: 0, agent: 1, admin: 2, owner: 3 };
  const fail = (status: number) =>
    Object.assign(new Error('Forbidden'), { status });
  return {
    requireRole: async (min: keyof typeof rank) => {
      const ctx = await h.context();
      if (rank[ctx.role as keyof typeof rank] < rank[min]) throw fail(403);
      return ctx;
    },
    requireAnyPermission: async () => h.context(),
    toErrorResponse: (error: { status?: number; message?: string }) =>
      Response.json({ error: error.message }, { status: error.status ?? 500 }),
  };
});

vi.mock('@/lib/flows/admin-client', () => ({
  supabaseAdmin: () => ({
    from: () => ({
      upsert: h.upsert,
      select: () => ({ limit: h.readable }),
    }),
    rpc: h.rpc,
  }),
}));

import { GET, POST } from './route';
import { PATCH } from './[lineId]/route';

const MINE = '11111111-1111-4111-8111-111111111111';
const THEIRS = '22222222-2222-4222-8222-222222222222';
const OFFER = '33333333-3333-4333-8333-333333333333';

const price = {
  kind: 'did',
  assignment_credits: 100,
  outbound_credits: 2,
  inbound_credits: 1,
};
const line = (line_id: string, customer_ref: string, extra = {}) => ({
  ...price,
  offer_id: `offer-of-${line_id}`,
  number: '+918000000001',
  line_id,
  route_id: 'route-1',
  customer_ref,
  incoming_media_id: 'media-1',
  incoming: 'always',
  revision: 3,
  status: 'assigned',
  ...extra,
});

let lines: ReturnType<typeof line>[];
let offers: unknown[];
const posts: { url: string; body: Record<string, unknown> }[] = [];

const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
  if (init.method === 'POST') {
    const body = JSON.parse(init.body as string);
    posts.push({ url, body });
    return reply(line(MINE, 'acc-1', { incoming: body.incoming ?? 'always' }));
  }
  if (url.endsWith('/offers')) return reply({ items: offers });
  if (url.endsWith('/wallet'))
    return reply({ balance: 999, currency: 'INR', minor_per_credit: 25 });
  return reply({ items: lines });
});

function signIn(role: string) {
  h.context.mockResolvedValue({
    accountId: 'acc-1',
    userId: 'user-1',
    role,
    supabase: {
      rpc: async (_name: string, args: { line_id: string }) => ({
        data: h.accessible.has(args.line_id),
        error: null,
      }),
    },
  });
}

const json = (body: unknown) =>
  new Request('https://app.test/api/phone-numbers', {
    method: 'POST',
    body: JSON.stringify(body),
  });
const patch = (lineId: string, body: unknown) =>
  PATCH(json(body), { params: Promise.resolve({ lineId }) });

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('SIMSON_API_TOKEN', 'test-token');
  vi.stubEnv('SIMSON_NUMBER_ACCOUNTS', 'acc-1');
  vi.stubGlobal('fetch', fetchMock);
  h.upsert.mockResolvedValue({ error: null });
  h.readable.mockResolvedValue({ error: null });
  h.rpc.mockResolvedValue({ error: null });
  h.accessible = new Set([MINE]);
  lines = [line(MINE, 'acc-1'), line(THEIRS, 'acc-2')];
  offers = [{ ...price, offer_id: OFFER, number: '+918000000002' }];
  posts.length = 0;
  signIn('owner');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('GET /api/phone-numbers', () => {
  it("returns only this account's numbers, never the shared balance", async () => {
    const res = await GET();
    const view = await res.json();
    expect(view.numbers.map((n: { id: string }) => n.id)).toEqual([MINE]);
    expect(view.offers).toMatchObject([
      { offerId: OFFER, price: 2500, currency: 'INR', perOutgoingCall: 50 },
    ]);
    expect(JSON.stringify(view)).not.toContain('999');
    expect(h.upsert.mock.calls.map(([row]) => row)).toMatchObject([
      { id: MINE, account_id: 'acc-1' },
    ]);
  });

  it('shows members only the numbers they were granted, and nothing to buy', async () => {
    h.accessible = new Set();
    signIn('agent');
    const view = await (await GET()).json();
    expect(view).toMatchObject({ enabled: false, numbers: [], offers: [] });
    expect(view.contactUs).toBe(false);
  });

  it('asks unlisted accounts to contact us without exposing inventory', async () => {
    vi.stubEnv('SIMSON_NUMBER_ACCOUNTS', '');
    const view = await (await GET()).json();
    expect(view).toMatchObject({ enabled: true, offers: [], contactUs: true });
  });

  it('tells admins the setup is unfinished instead of failing', async () => {
    h.readable.mockResolvedValue({ error: { message: 'no such table' } });
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      enabled: true,
      setupPending: true,
      numbers: [],
      offers: [],
      canBuy: false,
    });
    expect(h.upsert).not.toHaveBeenCalled();

    signIn('agent');
    expect(await (await GET()).json()).toMatchObject({ enabled: false });
  });

  it('says whether this admin may buy, even with nothing on offer', async () => {
    offers = [];
    expect(await (await GET()).json()).toMatchObject({ canBuy: true });
  });

  it('does not promise ringing on a route another account holds', async () => {
    h.upsert.mockResolvedValueOnce({ error: { code: '23505' } });
    const view = await (await GET()).json();
    expect(view.numbers[0].canRingHere).toBe(false);
  });

  it('hides the feature when the token has no trunk access', async () => {
    fetchMock.mockResolvedValueOnce(reply({ code: 'forbidden' }, 403));
    const view = await (await GET()).json();
    expect(view).toMatchObject({ enabled: false, numbers: [] });
  });
});

describe('POST /api/phone-numbers (buy)', () => {
  const order = { offer_id: OFFER, expected_credits: 100 };

  it('refuses members and unlisted accounts before spending anything', async () => {
    signIn('agent');
    expect((await POST(json(order))).status).toBe(403);
    signIn('owner');
    vi.stubEnv('SIMSON_NUMBER_ACCOUNTS', 'acc-2');
    expect((await POST(json(order))).status).toBe(403);
    expect(posts).toHaveLength(0);
  });

  it('buys for the signed-in account, ignoring anything else in the body', async () => {
    const res = await POST(json({ ...order, customer_ref: 'acc-2' }));
    expect(res.status).toBe(200);
    expect(posts.map((p) => p.body)).toEqual([
      { offer_id: OFFER, customer_ref: 'acc-1', expected_credits: 100 },
    ]);
  });

  it('will not accept a price the offer does not have', async () => {
    const res = await POST(json({ ...order, expected_credits: 1 }));
    expect(res.status).toBe(409);
    expect(posts).toHaveLength(0);
  });

  it('will not buy an offer that is not listed', async () => {
    const res = await POST(json({ ...order, offer_id: THEIRS }));
    expect(res.status).toBe(409);
    expect(posts).toHaveLength(0);
  });
});

describe('PATCH /api/phone-numbers/[lineId]', () => {
  it('cannot touch another account’s number', async () => {
    expect((await patch(THEIRS, { incoming: 'site' })).status).toBe(404);
    expect(posts).toHaveLength(0);
  });

  it('is for admins only', async () => {
    signIn('agent');
    expect((await patch(MINE, { incoming: 'site' })).status).toBe(403);
    expect(posts).toHaveLength(0);
  });

  it('changes routing with the revision Simson reported', async () => {
    const res = await patch(MINE, { incoming: 'site', expected_revision: 99 });
    expect(await res.json()).toEqual({ incoming: 'site' });
    expect(posts).toEqual([
      {
        url: expect.stringContaining(`/trunks/lines/${MINE}/routing`),
        body: { expected_revision: 3, incoming: 'site' },
      },
    ]);
  });

  it('will not promise in-app ringing without an incoming media route', async () => {
    lines = [
      line(MINE, 'acc-1', { incoming_media_id: null, incoming: 'site' }),
    ];
    expect((await patch(MINE, { incoming: 'always' })).status).toBe(409);
    expect(posts).toHaveLength(0);
  });
});

describe('buying safely', () => {
  const order = { offer_id: OFFER, expected_credits: 100 };

  it('charges nothing when the CRM cannot save numbers', async () => {
    h.readable.mockResolvedValue({ error: { message: 'no such table' } });
    const res = await POST(json(order));
    expect(res.status).toBe(503);
    expect(posts).toHaveLength(0);
  });

  it('records who spent what', async () => {
    await POST(json(order));
    expect(h.rpc).toHaveBeenCalledWith('record_phone_purchase', {
      p_account: 'acc-1',
      p_actor: 'user-1',
      p_line: MINE,
      p_details: {
        number: '+918000000001',
        credits: 100,
        offer_id: `offer-of-${MINE}`,
      },
    });
  });

  it('records a purchase recovered after a lost reply', async () => {
    offers = [];
    lines = [line(MINE, 'acc-1', { offer_id: OFFER })];
    expect((await POST(json(order))).status).toBe(200);
    expect(posts).toHaveLength(0);
    expect(h.rpc).toHaveBeenCalledWith(
      'record_phone_purchase',
      expect.objectContaining({ p_line: MINE })
    );
  });

  it('still reports the purchase if only the log fails', async () => {
    h.rpc.mockResolvedValue({ error: { message: 'down' } });
    expect((await POST(json(order))).status).toBe(200);
  });

  it.each(['insufficient_credits', 'line_unavailable'])(
    'explains %s without wallet instructions',
    async (code) => {
      const refuse = async () =>
        reply({ code, message: 'Fund the wallet: payment is due.' }, 409);
      fetchMock.mockImplementationOnce(async () => reply({ items: lines }));
      fetchMock.mockImplementationOnce(refuse);
      const { error } = await (await patch(MINE, { incoming: 'site' })).json();
      expect(error).toContain('contact us');
      expect(error).not.toMatch(/wallet|fund|payment|credit/i);
    }
  );
});
