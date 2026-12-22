import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  resolveMediaSourceForNumber,
  syncVoiceLine,
  startWhatsAppCall,
  toE164,
  callDestination,
  SimsonApiError,
} from './client';

describe('simson client', () => {
  const origEnv = { ...process.env };

  beforeEach(() => {
    process.env.SIMSON_API_TOKEN = 'sdv1_test_token';
    process.env.SIMSON_API_BASE_URL = 'https://api-simson.example.test';
  });

  it('resolves each selected number separately and refuses a stale account', async () => {
    const items = ['11', '22'].map(phone => ({
      from: '+120255501' + phone, phone_number_id: phone, business_id: '33',
      sources: [{route_id: phone, media_source: 'media:' + phone}],
    }));
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({items}));
    for (const phone of ['11', '22', '11']) {
      await expect(resolveMediaSourceForNumber('+120255501' + phone, undefined,
        {phone, business:'33'})).resolves.toMatchObject({mediaSource:'media:' + phone});
    }
    await expect(resolveMediaSourceForNumber('+12025550111', undefined,
      {phone:'11', business:'44'})).rejects.toMatchObject({code:'line_identity_mismatch'});
  });

  it('does not forward a customer grant to a custom API host', () => {
    process.env.SIMSON_LINE_SYNC = 'yes';
    const fetch = vi.spyOn(globalThis,'fetch');
    expect(() => syncVoiceLine('11','22','test')).toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('replays a 503 once with exactly the same outbound key and body', async () => {
    const { startWhatsAppCall } = await import('./client');
    const runId = 'badf3f77-6263-4302-95e2-38d621e93d56';
    const f = vi.spyOn(globalThis,'fetch')
      .mockResolvedValueOnce(Response.json({code:'unavailable'}, {status:503}))
      .mockResolvedValueOnce(Response.json({id:runId,state:'queued'}));
    await expect(startWhatsAppCall({runId,from:'+12025550120',to:'+12025550121',mediaSource:'media:'+runId})).resolves.toMatchObject({id:runId});
    expect(f).toHaveBeenCalledTimes(2);
    for (const [, options] of f.mock.calls) {
      expect(new Headers(options?.headers).get('Idempotency-Key')).toBe(runId);
      expect(options?.body).toEqual(f.mock.calls[0][1]?.body);
    }
  });

  afterEach(() => {
    process.env = { ...origEnv };
    vi.restoreAllMocks();
  });

  it('uses the Worker-supported manual redirect mode and rejects redirects without following them', async () => {
    const f = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(null, {
          status: 307,
          headers: { Location: 'https://example.invalid/' },
        })
      );
    await expect(
      resolveMediaSourceForNumber('+12025550120')
    ).rejects.toMatchObject({ code: 'unexpected_redirect' });
    expect(f).toHaveBeenCalledTimes(1);
    expect(f.mock.calls[0][1]?.redirect).toBe('manual');
  });

  it('normalizes phone numbers to E.164', () => {
    expect(toE164('+91 99710-44710')).toBe('+919971044710');
    expect(toE164('917428996006')).toBe('+917428996006');
    expect(() => toE164('0123')).toThrow(SimsonApiError);
  });

  it('resolves media_source for an approved WhatsApp sender', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          items: [
            {
              from: '+917428996006',
              route_ids: ['r-1'],
              requires_route: false,
              sources: [
                {
                  route_id: 'r-1',
                  extension: '1002',
                  phone_source: '11111111-1111-4111-8111-111111111111',
                  media_source: 'media:22222222-2222-4222-8222-222222222222',
                },
              ],
            },
          ],
        }),
        { status: 200 }
      )
    );

    const res = await resolveMediaSourceForNumber('917428996006');
    expect(res).toEqual({
      from: '+917428996006',
      mediaSource: 'media:22222222-2222-4222-8222-222222222222',
      routeId: 'r-1',
    });
  });

  it('throws media_source_unavailable when sender lacks outbound audio route', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          items: [
            {
              from: '+917428996006',
              route_ids: ['r-1'],
              requires_route: false,
              sources: [
                {
                  route_id: 'r-1',
                  extension: '1002',
                  phone_source: '11111111-1111-4111-8111-111111111111',
                },
              ],
            },
          ],
        }),
        { status: 200 }
      )
    );

    await expect(
      resolveMediaSourceForNumber('+917428996006')
    ).rejects.toMatchObject({
      code: 'media_source_unavailable',
      status: 403,
    });
  });

  it('sends Idempotency-Key and media source on startWhatsAppCall', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: 'run-uuid',
          route_id: 'r-1',
          call_id: 'c-1',
          state: 'queued',
          created_at: '2026-12-14T00:00:00Z',
        }),
        { status: 202 }
      )
    );

    const run = await startWhatsAppCall({
      runId: 'run-uuid',
      from: '+917428996006',
      to: '+919971044710',
      mediaSource: 'media:22222222-2222-4222-8222-222222222222',
    });

    expect(run.state).toBe('queued');
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe(
      'https://api-simson.example.test/v1/developer/whatsapp/calls'
    );
    const headers = init?.headers as Headers;
    expect(headers.get('Idempotency-Key')).toBe('run-uuid');
    expect(headers.get('Authorization')).toBe('Bearer sdv1_test_token');
    expect(JSON.parse(String(init?.body))).toEqual({
      from: '+917428996006',
      to: '+919971044710',
      source: 'media:22222222-2222-4222-8222-222222222222',
    });
  });
  it('replays a lost HTTP response with the original key and source', async () => {
    const fn = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new TypeError('network'))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 'run', state: 'queued' }))
      );
    await startWhatsAppCall({
      runId: 'run',
      from: '+12025550120',
      to: '+12025550121',
      mediaSource: 'media:test',
    });
    expect(fn).toHaveBeenCalledTimes(2);
    for (const [, opts] of fn.mock.calls)
      expect((opts?.headers as Headers).get('Idempotency-Key')).toBe('run');
    expect(fn.mock.calls[0][1]?.body).toEqual(fn.mock.calls[1][1]?.body);
  });
  it('keeps account, number and media route together', async () => {
    const { voiceLine } = await import('./line-policy');
    const source = 'media:22222222-2222-4222-8222-222222222222';
    const cfg = JSON.stringify({ a: { l: { from: '+12025550120', source } } });
    expect(voiceLine('a', 'l', '12025550120', cfg).source).toBe(source);
    expect(voiceLine('b', 'l', '12025550120', cfg).outbound).toBe(false);
    expect(voiceLine('a', 'l', '12025550121', cfg).outbound).toBe(false);
    expect(voiceLine('a', 'l', '12025550120', cfg).inbound).toBe(false);
    expect(voiceLine('a', 'l', '12025550120', 'bad').outbound).toBe(false);
  });
});

it('normalizes Indian mobile contacts only for Indian calling lines', () => {
  const sender = '+91 81234 56789';
  for (const n of ['98765 43210', '09876543210', '919876543210', '+919876543210', '00919876543210'])
    expect(callDestination(n, sender)).toBe('+919876543210');
  expect(callDestination('+442071234567', sender)).toBe('+442071234567');
  expect(callDestination('+9876543210', sender)).toBe('+9876543210');
  expect(callDestination('9876543210', '+12025550100')).toBe('+9876543210');
  expect(() => callDestination('9876543210 ext 12', sender)).toThrow();
});
