import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const upsert = vi.hoisted(() => vi.fn());
vi.mock('@/lib/flows/admin-client', () => ({
  supabaseAdmin: () => ({ from: () => ({ upsert }) }),
}));

import {
  accountTrunkLine,
  accountTrunkLines,
  buyTrunkLine,
  canBuyNumbers,
  commandKey,
  savePhoneLines,
  type TrunkLine,
} from './trunks';

const LINE = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const OFFER = '33333333-3333-4333-8333-333333333333';

const line = (line_id: string, customer_ref: string) => ({
  line_id,
  customer_ref,
  route_id: 'route-1',
  number: '+918000000001',
});

const fetchMock = vi.fn();
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

beforeEach(() => {
  vi.stubEnv('SIMSON_API_TOKEN', 'test-token');
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockReset();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('canBuyNumbers', () => {
  it('lets nobody buy while the allow list is empty', () => {
    expect(canBuyNumbers('acc-1', 'owner', undefined)).toBe(false);
    expect(canBuyNumbers('acc-1', 'owner', ' , ')).toBe(false);
  });

  it('allows only admins of a listed account', () => {
    const list = 'acc-9, acc-1';
    expect(canBuyNumbers('acc-1', 'owner', list)).toBe(true);
    expect(canBuyNumbers('acc-1', 'admin', list)).toBe(true);
    expect(canBuyNumbers('acc-1', 'agent', list)).toBe(false);
    expect(canBuyNumbers('acc-1', 'viewer', list)).toBe(false);
    expect(canBuyNumbers('acc-2', 'owner', list)).toBe(false);
    expect(canBuyNumbers('acc', 'owner', list)).toBe(false);
  });

  it('opens buying to the admins of every account with *', () => {
    expect(canBuyNumbers('acc-2', 'owner', '*')).toBe(true);
    expect(canBuyNumbers('acc-2', 'admin', ' * ')).toBe(true);
    expect(canBuyNumbers('acc-2', 'agent', '*')).toBe(false);
    expect(canBuyNumbers('acc-2', 'viewer', '*')).toBe(false);
  });
});

describe('commandKey', () => {
  it('is a stable UUID per command, so a repeated click replays', () => {
    const key = commandKey('buy', 'acc-1', OFFER, 10);
    expect(key).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
    );
    expect(commandKey('buy', 'acc-1', OFFER, 10)).toBe(key);
    expect(commandKey('buy', 'acc-2', OFFER, 10)).not.toBe(key);
    expect(commandKey('buy', 'acc-1', OFFER, 11)).not.toBe(key);
  });
});

describe('account scoping on the shared Simson token', () => {
  it('lists only the numbers carrying this account as customer_ref', async () => {
    fetchMock.mockResolvedValue(
      reply({ items: [line(LINE, 'acc-1'), line(OTHER, 'acc-2')] })
    );
    const lines = await accountTrunkLines('acc-1');
    expect(lines.map((item) => item.line_id)).toEqual([LINE]);
  });

  it("answers another account's line exactly like an unknown one", async () => {
    fetchMock.mockImplementation(async () =>
      reply({ items: [line(OTHER, 'acc-2')] })
    );
    const foreign = await accountTrunkLine('acc-1', OTHER).catch((e) => e);
    const unknown = await accountTrunkLine('acc-1', '../wallet').catch((e) => e);
    expect(foreign).toMatchObject({ status: 404, code: 'line_not_found' });
    expect(unknown).toMatchObject({ status: 404, code: 'line_not_found' });
    // The id is only ever compared, never put into a Simson path.
    for (const [url] of fetchMock.mock.calls)
      expect(url).toMatch(/\/v1\/developer\/trunks\/lines$/);
  });

  it('buys under the account id and treats the reply as a line, not a call', async () => {
    fetchMock.mockResolvedValue(reply(line(LINE, 'acc-1')));
    await expect(buyTrunkLine('acc-1', OFFER, 25)).resolves.toMatchObject({
      line_id: LINE,
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toMatch(/\/v1\/developer\/trunks\/lines$/);
    expect(JSON.parse(init.body)).toEqual({
      offer_id: OFFER,
      customer_ref: 'acc-1',
      expected_credits: 25,
    });
    expect(init.headers.get('Idempotency-Key')).toBe(
      commandKey('buy', 'acc-1', OFFER, 25)
    );
  });
});

describe('savePhoneLines', () => {
  it('keeps a number whose media route another account holds', async () => {
    upsert.mockReset();
    upsert.mockResolvedValueOnce({ error: { code: '23505', message: 'held' } });
    upsert.mockResolvedValue({ error: null });
    await savePhoneLines('acc-1', [
      { ...line(LINE, 'acc-1'), incoming_media_id: 'media-1' } as TrunkLine,
    ]);
    expect(upsert.mock.calls.at(-1)?.[0]).toMatchObject({
      id: LINE,
      inbound_media_route_id: null,
    });
  });
});
