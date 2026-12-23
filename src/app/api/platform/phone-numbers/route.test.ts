import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  owner: vi.fn(),
  account: vi.fn(),
  upsert: vi.fn(),
  readable: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock('@/lib/auth/permissions', () => ({ requirePlatformOwner: h.owner }));
vi.mock('@/lib/auth/account', () => ({
  toErrorResponse: (error: { status?: number; message?: string }) =>
    Response.json({ error: error.message }, { status: error.status ?? 500 }),
}));
vi.mock('@/lib/flows/admin-client', () => ({
  supabaseAdmin: () => ({
    from: (table: string) =>
      table === 'accounts'
        ? { select: () => ({ eq: () => ({ maybeSingle: h.account }) }) }
        : { upsert: h.upsert, select: () => ({ limit: h.readable }) },
    rpc: h.rpc,
  }),
}));

import { GET, POST } from './route';

const CUSTOMER = '22222222-2222-4222-8222-222222222222';
const OFFER = '33333333-3333-4333-8333-333333333333';
const LINE = '11111111-1111-4111-8111-111111111111';

const price = {
  kind: 'did',
  assignment_credits: 100,
  outbound_credits: 2,
  inbound_credits: 1,
};
const line = (customer_ref: string, extra = {}) => ({
  ...price,
  offer_id: OFFER,
  number: '+918000000002',
  line_id: LINE,
  route_id: 'route-1',
  customer_ref,
  incoming_media_id: 'media-1',
  incoming: 'always',
  revision: 1,
  status: 'assigned',
  ...extra,
});

let lines: ReturnType<typeof line>[];
let offers: unknown[];
let buyReply: (body: Record<string, unknown>) => Response;
const posts: { body: Record<string, unknown>; key: string | null }[] = [];

const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
  if (init.method === 'POST') {
    const body = JSON.parse(init.body as string);
    posts.push({
      body,
      key: new Headers(init.headers).get('Idempotency-Key'),
    });
    return buyReply(body);
  }
  if (url.endsWith('/offers')) return reply({ items: offers });
  if (url.endsWith('/wallet'))
    return reply({ balance: 400, currency: 'INR', minor_per_credit: 25 });
  return reply({ items: lines });
});

let admins = 0;
const order = { account_id: CUSTOMER, offer_id: OFFER, expected_credits: 100 };
const post = (body: unknown, origin?: string) =>
  POST(
    new Request('https://app.test/api/platform/phone-numbers', {
      method: 'POST',
      headers: origin ? { origin } : {},
      body: JSON.stringify(body),
    })
  );

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('SIMSON_API_TOKEN', 'test-token');
  // The platform owner is the operator: the self-service list does not apply.
  vi.stubEnv('SIMSON_NUMBER_ACCOUNTS', '');
  vi.stubGlobal('fetch', fetchMock);
  // A fresh user per test keeps the mutation rate limit out of the way.
  h.owner.mockResolvedValue({ userId: `platform-${++admins}`, supabase: {} });
  h.account.mockResolvedValue({
    data: { id: CUSTOMER, status: 'active' },
    error: null,
  });
  h.upsert.mockResolvedValue({ error: null });
  h.readable.mockResolvedValue({ error: null });
  h.rpc.mockResolvedValue({ error: null });
  lines = [];
  offers = [{ ...price, offer_id: OFFER, number: '+918000000002' }];
  buyReply = (body) => reply(line(body.customer_ref as string));
  posts.length = 0;
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const forbidden = () =>
  Object.assign(new Error('Platform Owner required'), { status: 403 });

describe('platform phone numbers', () => {
  it('is for platform admins only', async () => {
    h.owner.mockRejectedValue(forbidden());
    expect((await GET()).status).toBe(403);
    expect((await post(order)).status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it('lists what can be assigned, what is held and the credit left', async () => {
    lines = [line(CUSTOMER, { status: 'suspended' })];
    const view = await (await GET()).json();
    expect(view).toMatchObject({
      available: true,
      ready: true,
      currency: 'INR',
      balance: 10000,
      offers: [{ offerId: OFFER, credits: 100, price: 2500 }],
      lines: [
        { id: LINE, accountId: CUSTOMER, paused: true, canRingHere: true },
      ],
    });
  });

  it('says so when the token cannot sell numbers', async () => {
    fetchMock.mockResolvedValueOnce(reply({ code: 'forbidden' }, 403));
    expect(await (await GET()).json()).toMatchObject({ available: false });
  });

  it('assigns to the chosen account and records who did it', async () => {
    const res = await post(order);
    expect(res.status).toBe(200);
    expect(posts.map((p) => p.body)).toEqual([
      { offer_id: OFFER, customer_ref: CUSTOMER, expected_credits: 100 },
    ]);
    expect(h.rpc).toHaveBeenCalledWith(
      'record_phone_purchase',
      expect.objectContaining({ p_account: CUSTOMER, p_line: LINE })
    );
    expect(h.upsert.mock.calls[0][0]).toMatchObject({
      id: LINE,
      account_id: CUSTOMER,
    });
  });

  it('charges once when the same assignment is sent again', async () => {
    await post(order);
    offers = [];
    lines = [line(CUSTOMER)];
    expect((await post(order)).status).toBe(200);
    expect(posts).toHaveLength(1);
  });

  it('will not report success for a number another account holds', async () => {
    offers = [];
    lines = [line('44444444-4444-4444-8444-444444444444')];
    expect((await post(order)).status).toBe(409);
    expect(posts).toHaveLength(0);
  });

  it.each([
    ['an unknown account', { data: null, error: null }, 404],
    [
      'a suspended account',
      { data: { id: CUSTOMER, status: 'suspended' }, error: null },
      409,
    ],
  ])('spends nothing for %s', async (_name, result, status) => {
    h.account.mockResolvedValue(result);
    expect((await post(order)).status).toBe(status);
    expect(posts).toHaveLength(0);
  });

  it('spends nothing at a price other than the one confirmed', async () => {
    expect((await post({ ...order, expected_credits: 90 })).status).toBe(409);
    expect(posts).toHaveLength(0);
  });

  it('spends nothing when the CRM cannot save the number', async () => {
    h.readable.mockResolvedValue({ error: { message: 'no such table' } });
    expect((await post(order)).status).toBe(503);
    expect(posts).toHaveLength(0);
  });

  it('tells the operator when the Simson wallet is short', async () => {
    buyReply = () => reply({ code: 'insufficient_credits' }, 402);
    const res = await post(order);
    expect(res.status).toBe(402);
    expect((await res.json()).error).toContain('Simson wallet');
  });

  it('refuses bad input and cross-site requests', async () => {
    expect((await post({ ...order, account_id: 'acc' })).status).toBe(400);
    expect((await post({ ...order, expected_credits: '100' })).status).toBe(
      400
    );
    expect((await post(order, 'https://elsewhere.test')).status).toBe(403);
    expect(posts).toHaveLength(0);
  });
});
