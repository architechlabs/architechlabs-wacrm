import crypto from 'node:crypto';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    protected ctx: unknown;
    protected env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));

import {
  IncomingCallLine,
  INBOUND_DECISION_TIMEOUT_MS,
  inboundDecisionMs,
  verifyInboundSimsonRequest,
  verifyListenerToken,
  type IncomingCallLineEnv,
} from './incoming-call-line';
import { createAgentCallWsToken } from './webhook-signature';

class FakeWebSocket {
  static OPEN = 1;
  readyState = 1;
  sent: Array<string | ArrayBuffer> = [];
  closed = false;
  closeCode?: number;
  closeReason?: string;
  private attachment: unknown = null;

  send(data: string | ArrayBuffer) {
    this.sent.push(data);
  }
  close(code?: number, reason?: string) {
    this.closed = true;
    this.readyState = 3;
    this.closeCode = code;
    this.closeReason = reason;
  }
  serializeAttachment(val: unknown) {
    this.attachment = val;
  }
  deserializeAttachment() {
    return this.attachment;
  }
  jsonMessages() {
    return this.sent
      .filter((m): m is string => typeof m === 'string')
      .map((m) => JSON.parse(m) as Record<string, unknown>);
  }
}

describe('IncomingCallLine', () => {
  const rawKey = crypto.randomBytes(32);
  const b64Key = rawKey.toString('base64url');
  const env: IncomingCallLineEnv = { SIMSON_MEDIA_SIGNING_KEY: b64Key };
  const routeId = '790fbd53-687f-4cd5-973a-7489a3469762';
  const appId = '4658263a-f643-4cfb-a151-ff58c785f36f';

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('verifies inbound 4-part HMAC and rejects skew, bad UUID, or unexpected run header', async () => {
    const now = 1_700_000_000;
    const sessionId = 'a995af47-cd51-4322-b301-504e3be5c38a';
    const payload = `${now}.${appId}.${routeId}.${sessionId}`;
    const sig = crypto.createHmac('sha256', rawKey).update(payload).digest('hex');

    const makeReq = (overrides: Record<string, string | null> = {}) => {
      const headers = new Headers({
        'X-Simson-Timestamp': String(now),
        'X-Simson-App': appId,
        'X-Simson-Media-Route': routeId,
        'X-Simson-Media-Session': sessionId,
        'X-Simson-Signature': sig,
      });
      for (const [k, v] of Object.entries(overrides)) {
        if (v === null) headers.delete(k);
        else headers.set(k, v);
      }
      return new Request('https://example.com/ws/simson-media', { headers });
    };

    expect((await verifyInboundSimsonRequest(makeReq(), env, now + 30)).ok).toBe(true);
    expect((await verifyInboundSimsonRequest(makeReq(), env, now + 61)).ok).toBe(false);
    expect(
      (await verifyInboundSimsonRequest(makeReq({ 'X-Simson-Run': 'run-1' }), env, now)).ok,
    ).toBe(false);
    expect(
      (
        await verifyInboundSimsonRequest(
          makeReq({ 'X-Simson-Media-Session': 'not-a-uuid' }),
          env,
          now,
        )
      ).ok,
    ).toBe(false);
  });

  it('verifies listener tokens and rejects expired or tampered tokens', async () => {
    const now = 1_700_000_000;
    const token = createAgentCallWsToken(routeId, 'user-1', {
      secret: b64Key,
      nowSeconds: now,
      ttlSeconds: 60,
    });
    expect(await verifyListenerToken(routeId, 'user-1', token, env, now + 30)).toBe(true);
    expect(await verifyListenerToken(routeId, 'user-1', token, env, now + 61)).toBe(false);
    expect(await verifyListenerToken(routeId, 'user-2', token, env, now + 10)).toBe(false);
  });

  it('handles first-agent-wins, answered_elsewhere, and hangup cleanly', async () => {
    const socketsByTag = new Map<string, FakeWebSocket[]>();
    const ctx = {
      acceptWebSocket(ws: FakeWebSocket, tags: string[] = []) {
        for (const tag of tags) {
          const list = socketsByTag.get(tag) ?? [];
          list.push(ws);
          socketsByTag.set(tag, list);
        }
      },
      getWebSockets(tag?: string) {
        return tag ? (socketsByTag.get(tag) ?? []) : [];
      },
      setWebSocketAutoResponse() {},
      waitUntil() {},
    };

    const line = new IncomingCallLine(ctx as never, env);
    const l1 = new FakeWebSocket();
    const l2 = new FakeWebSocket();
    const simson = new FakeWebSocket();
    const sessionId = '11111111-1111-4111-8111-111111111111';

    ctx.acceptWebSocket(l1, ['listener']);
    l1.serializeAttachment({ role: 'listener', userId: 'u1', lineKey: routeId });
    ctx.acceptWebSocket(l2, ['listener']);
    l2.serializeAttachment({ role: 'listener', userId: 'u2', lineKey: routeId });

    // Simulate inbound call session registration directly through the DO internals
    // by invoking handleSimsonUpgrade via WebSocketPair stub
    const originalPair = (globalThis as Record<string, unknown>).WebSocketPair;
    (globalThis as Record<string, unknown>).WebSocketPair = class {
      0 = new FakeWebSocket();
      1 = simson;
    };
    const originalResponse = globalThis.Response;
    // Node's Response rejects status 101, so stub Response for the upgrade return
    const ResponseStub = class {
      status: number;
      constructor(_body: unknown, init?: { status?: number }) {
        this.status = init?.status ?? 200;
      }
    };
    (globalThis as Record<string, unknown>).Response = ResponseStub;

    try {
      const now = Math.floor(Date.now() / 1000);
      const sig = crypto
        .createHmac('sha256', rawKey)
        .update(`${now}.${appId}.${routeId}.${sessionId}`)
        .digest('hex');

      const req = new Request('https://example.com/ws/simson-media', {
        headers: {
          Upgrade: 'websocket',
          'Sec-WebSocket-Protocol': 'simson.pcm.v1',
          'X-Simson-Timestamp': String(now),
          'X-Simson-App': appId,
          'X-Simson-Media-Route': routeId,
          'X-Simson-Media-Session': sessionId,
          'X-Simson-Signature': sig,
        },
      });

      const res = await line.fetch(req);
      expect(res.status).toBe(101);
      expect(l1.jsonMessages()).toContainEqual(
        expect.objectContaining({ type: 'ringing', sessionId }),
      );
      expect(l2.jsonMessages()).toContainEqual(
        expect.objectContaining({ type: 'ringing', sessionId }),
      );

      // Agent 1 answers first
      await line.webSocketMessage(l1 as never, JSON.stringify({ type: 'answer', sessionId }));
      expect(simson.jsonMessages()).toContainEqual({ type: 'ready' });
      expect(l1.jsonMessages()).toContainEqual({ type: 'connected', sessionId });
      expect(l2.jsonMessages()).toContainEqual({ type: 'answered_elsewhere', sessionId });

      // Agent 2 late answer is ignored
      await line.webSocketMessage(l2 as never, JSON.stringify({ type: 'answer', sessionId }));
      expect(simson.jsonMessages().filter((m) => m.type === 'ready')).toHaveLength(1);

      // Audio flows only through the winning agent, in both directions.
      const mic = new ArrayBuffer(320);
      const speaker = new ArrayBuffer(320);
      await line.webSocketMessage(l2 as never, mic);
      expect(simson.sent).not.toContain(mic);
      await line.webSocketMessage(l1 as never, mic);
      expect(simson.sent.at(-1)).toBe(mic);
      await line.webSocketMessage(simson as never, speaker);
      expect(l1.sent.at(-1)).toBe(speaker);
      expect(l2.sent).not.toContain(speaker);

      // Agent 1 hangs up -> Simson receives stop
      await line.webSocketMessage(l1 as never, JSON.stringify({ type: 'hangup', sessionId }));
      expect(simson.jsonMessages()).toContainEqual({ type: 'stop' });
      expect(simson.closed).toBe(true);
    } finally {
      (globalThis as Record<string, unknown>).WebSocketPair = originalPair;
      (globalThis as Record<string, unknown>).Response = originalResponse;
    }
  });

  it('bounds incoming ring windows and defaults to 20 seconds', () => {
    expect(INBOUND_DECISION_TIMEOUT_MS).toBe(20_000);
    for (const value of [null, '0', '4', '46', '20.5', '00', '30,5']) {
      expect(inboundDecisionMs(value)).toBe(20_000);
    }
    expect(inboundDecisionMs('5')).toBe(5_000);
    expect(inboundDecisionMs('45')).toBe(45_000);
  });

  it('waits for a reconnect and honors the per-call ring time', async () => {
    const socketsByTag = new Map<string, FakeWebSocket[]>();
    const ctx = {
      acceptWebSocket(ws: FakeWebSocket, tags: string[] = []) {
        for (const tag of tags) {
          const list = socketsByTag.get(tag) ?? [];
          list.push(ws);
          socketsByTag.set(tag, list);
        }
      },
      getWebSockets(tag?: string) {
        return tag ? (socketsByTag.get(tag) ?? []) : [];
      },
      setWebSocketAutoResponse() {},
      waitUntil() {},
    };

    const line = new IncomingCallLine(ctx as never, env);
    const originalPair = (globalThis as Record<string, unknown>).WebSocketPair;
    const originalResponse = globalThis.Response;
    const ResponseStub = class {
      status: number;
      constructor(_body: unknown, init?: { status?: number }) {
        this.status = init?.status ?? 200;
      }
    };
    (globalThis as Record<string, unknown>).Response = ResponseStub;

    try {
      // Case 1: no listeners -> authenticated reconnect during ringing
      const simson1 = new FakeWebSocket();
      (globalThis as Record<string, unknown>).WebSocketPair = class {
        0 = new FakeWebSocket();
        1 = simson1;
      };
      const now = Math.floor(Date.now() / 1000);
      const s1 = '22222222-2222-4222-8222-222222222222';
      const sig1 = crypto
        .createHmac('sha256', rawKey)
        .update(`${now}.${appId}.${routeId}.${s1}`)
        .digest('hex');

      await line.fetch(
        new Request('https://example.com/ws/simson-media', {
          headers: {
            Upgrade: 'websocket',
            'Sec-WebSocket-Protocol': 'simson.pcm.v1',
            'X-Simson-Timestamp': String(now),
            'X-Simson-App': appId,
            'X-Simson-Media-Route': routeId,
            'X-Simson-Media-Session': s1,
            'X-Simson-Signature': sig1,
          },
        }),
      );
      expect(simson1.closed).toBe(false);
      vi.advanceTimersByTime(2000);
      const late = new FakeWebSocket();
      (globalThis as Record<string, unknown>).WebSocketPair = class {
        0 = new FakeWebSocket();
        1 = late;
      };
      const token = createAgentCallWsToken(routeId, 'user-1', { secret: b64Key,
        nowSeconds: now, ttlSeconds: 60 });
      await line.fetch(new Request('https://example.com/ws/agent-listen?lineKey=' +
        routeId + '&userId=user-1&token=' + encodeURIComponent(token),
        { headers: { Upgrade: 'websocket' } }));
      expect(late.jsonMessages()).toContainEqual(expect.objectContaining({
        type: 'ringing', sessionId: s1, lineKey: routeId
      }));
      vi.advanceTimersByTime(18000);
      expect(simson1.jsonMessages()).toContainEqual({ type: 'reject' });
      expect(simson1.closed).toBe(true);

      // Case 2: listener present, no answer -> reject after 27s timeout
      const l1 = new FakeWebSocket();
      ctx.acceptWebSocket(l1, ['listener']);
      l1.serializeAttachment({ role: 'listener', userId: 'u1', lineKey: routeId });

      const simson2 = new FakeWebSocket();
      (globalThis as Record<string, unknown>).WebSocketPair = class {
        0 = new FakeWebSocket();
        1 = simson2;
      };
      const s2 = '33333333-3333-4333-8333-333333333333';
      const sig2 = crypto
        .createHmac('sha256', rawKey)
        .update(`${now}.${appId}.${routeId}.${s2}`)
        .digest('hex');

      await line.fetch(
        new Request('https://example.com/ws/simson-media', {
          headers: {
            Upgrade: 'websocket',
            'Sec-WebSocket-Protocol': 'simson.pcm.v1',
            'X-Simson-Timestamp': String(now),
            'X-Simson-App': appId,
            'X-Simson-Media-Route': routeId,
            'X-Simson-Media-Session': s2,
            'X-Simson-Ring-Seconds': '27',
            'X-Simson-Signature': sig2,
          },
        }),
      );
      expect(simson2.closed).toBe(false);
      vi.advanceTimersByTime(26_999);
      expect(simson2.closed).toBe(false);
      vi.advanceTimersByTime(1);
      expect(simson2.jsonMessages()).toContainEqual({ type: 'reject' });
      expect(simson2.closed).toBe(true);
      expect(l1.jsonMessages()).toContainEqual({
        type: 'ended',
        sessionId: s2,
        reason: 'timeout',
      });
    } finally {
      (globalThis as Record<string, unknown>).WebSocketPair = originalPair;
      (globalThis as Record<string, unknown>).Response = originalResponse;
    }
  });

  describe('inbound call linking', () => {
    const sbEnv: IncomingCallLineEnv = {
      SIMSON_MEDIA_SIGNING_KEY: b64Key,
      NEXT_PUBLIC_SUPABASE_URL: 'https://sb.test',
      SUPABASE_SERVICE_ROLE_KEY: 'service-key',
    };

    function makeCtx() {
      const socketsByTag = new Map<string, FakeWebSocket[]>();
      const pending: Promise<unknown>[] = [];
      const ctx = {
        acceptWebSocket(ws: FakeWebSocket, tags: string[] = []) {
          for (const tag of tags) {
            const list = socketsByTag.get(tag) ?? [];
            list.push(ws);
            socketsByTag.set(tag, list);
          }
        },
        getWebSockets(tag?: string) {
          return tag ? (socketsByTag.get(tag) ?? []) : [];
        },
        setWebSocketAutoResponse() {},
        waitUntil(p: Promise<unknown>) {
          pending.push(p);
        },
      };
      return { ctx, pending };
    }

    function installUpgradeStubs(simson: FakeWebSocket) {
      const originalPair = (globalThis as Record<string, unknown>).WebSocketPair;
      const originalResponse = globalThis.Response;
      (globalThis as Record<string, unknown>).WebSocketPair = class {
        0 = new FakeWebSocket();
        1 = simson;
      };
      const ResponseStub = class {
        status: number;
        constructor(_body: unknown, init?: { status?: number }) {
          this.status = init?.status ?? 200;
        }
      };
      (globalThis as Record<string, unknown>).Response = ResponseStub;
      return () => {
        (globalThis as Record<string, unknown>).WebSocketPair = originalPair;
        (globalThis as Record<string, unknown>).Response = originalResponse;
      };
    }

    function signedSimsonRequest(sessionId: string, caller: string) {
      const now = Math.floor(Date.now() / 1000);
      const sig = crypto
        .createHmac('sha256', rawKey)
        .update(`${now}.${appId}.${routeId}.${sessionId}`)
        .digest('hex');
      return new Request('https://example.com/ws/simson-media', {
        headers: {
          Upgrade: 'websocket',
          'Sec-WebSocket-Protocol': 'simson.pcm.v1',
          'X-Simson-Timestamp': String(now),
          'X-Simson-App': appId,
          'X-Simson-Media-Route': routeId,
          'X-Simson-Media-Session': sessionId,
          'X-Simson-Signature': sig,
          'X-Simson-From': caller,
        },
      });
    }

    async function flush(pending: Promise<unknown>[]) {
      // History registration is a chain of mocked fetch microtasks; drain
      // everything the DO handed to waitUntil.
      for (let i = 0; i < 20 && pending.length; i++) {
        await Promise.allSettled(pending.splice(0));
      }
    }

    const sbOk = (data: unknown) => ({ ok: true, json: async () => data }) as Response;

    function mockSupabaseFetch(handlers: {
      contacts?: unknown[];
      conversations?: unknown[];
      postBodies: unknown[];
    }) {
      const fetchMock = vi.fn(async (input: unknown, init?: { method?: string; body?: string }) => {
        const url = typeof input === 'string' ? input : (input as Request).url;
        if (url.includes('/rest/v1/whatsapp_config')) {
          return sbOk([
            { id: 'cfg-1', account_id: 'acc-1', display_phone_number: '911111111111' },
          ]);
        }
        if (url.includes('/rest/v1/contacts')) return sbOk(handlers.contacts ?? []);
        if (url.includes('/rest/v1/conversations')) return sbOk(handlers.conversations ?? []);
        if (url.includes('/rest/v1/voice_calls') && init?.method === 'POST') {
          handlers.postBodies.push(JSON.parse(init.body as string));
          return sbOk([]);
        }
        return sbOk([]);
      });
      vi.stubGlobal('fetch', fetchMock);
      return fetchMock;
    }

    it('links a known caller to their contact and the conversation on the ringing line', async () => {
      const { ctx, pending } = makeCtx();
      const line = new IncomingCallLine(ctx as never, sbEnv);
      const simson = new FakeWebSocket();
      const restore = installUpgradeStubs(simson);
      const postBodies: unknown[] = [];
      mockSupabaseFetch({
        contacts: [{ id: 'ct-1', phone: '+91 98765 43210', name: 'Ada Lovelace' }],
        conversations: [
          // Most-recent conversation is on a DIFFERENT line; the ringing
          // line's conversation must win anyway.
          { id: 'conv-other', whatsapp_config_id: 'cfg-2', group_id: null },
          { id: 'conv-line', whatsapp_config_id: 'cfg-1', group_id: null },
        ],
        postBodies,
      });

      try {
        const sessionId = '44444444-4444-4444-8444-444444444444';
        await line.fetch(signedSimsonRequest(sessionId, '+919876543210'));
        await flush(pending);

        expect(postBodies).toHaveLength(1);
        const body = postBodies[0] as Record<string, unknown>;
        expect(body.contact_id).toBe('ct-1');
        expect(body.conversation_id).toBe('conv-line');
        expect(body.direction).toBe('inbound');
        expect(body.account_id).toBe('acc-1');
      } finally {
        restore();
        vi.unstubAllGlobals();
      }
    });

    it('records a call to a phone number against that line', async () => {
      const { ctx, pending } = makeCtx();
      const line = new IncomingCallLine(ctx as never, sbEnv);
      const simson = new FakeWebSocket();
      const restore = installUpgradeStubs(simson);
      const postBodies: unknown[] = [];
      const fetchMock = mockSupabaseFetch({ contacts: [], postBodies });
      const answer = fetchMock.getMockImplementation()!;
      fetchMock.mockImplementation(async (input, init) => {
        const url = String(input);
        if (url.includes('/rest/v1/whatsapp_config')) return sbOk([]);
        if (url.includes('/rest/v1/phone_lines'))
          return sbOk([
            { id: 'line-9', account_id: 'acc-1', number: '+918000000001' },
          ]);
        return answer(input, init);
      });

      try {
        const sessionId = 'dddd4444-4444-4444-8444-444444444444';
        await line.fetch(signedSimsonRequest(sessionId, '+919876543210'));
        await flush(pending);

        const body = postBodies[0] as Record<string, unknown>;
        expect(body).toMatchObject({
          account_id: 'acc-1',
          phone_line_id: 'line-9',
          to_number: '+918000000001',
          direction: 'inbound',
        });
        expect(body).not.toHaveProperty('whatsapp_config_id');
      } finally {
        restore();
        vi.unstubAllGlobals();
      }
    });

    it('sends the contact name to ringing listeners once the lookup resolves', async () => {
      const { ctx, pending } = makeCtx();
      const listener = new FakeWebSocket();
      ctx.acceptWebSocket(listener, ['listener']);
      listener.serializeAttachment({ role: 'listener', userId: 'u1', lineKey: routeId });
      const line = new IncomingCallLine(ctx as never, sbEnv);
      const simson = new FakeWebSocket();
      const restore = installUpgradeStubs(simson);
      mockSupabaseFetch({
        contacts: [{ id: 'ct-1', phone: '+91 98765 43210', name: 'Ada Lovelace' }],
        conversations: [{ id: 'conv-1', whatsapp_config_id: 'cfg-1', group_id: null }],
        postBodies: [],
      });

      try {
        const sessionId = 'aaaa1111-1111-4111-8111-111111111111';
        await line.fetch(signedSimsonRequest(sessionId, '+919876543210'));

        // Ring goes out immediately with the raw number…
        expect(listener.jsonMessages()).toContainEqual(
          expect.objectContaining({ type: 'ringing', sessionId, fromNumber: '+919876543210' }),
        );
        // …and the resolved name follows once the contact lookup finishes.
        await flush(pending);
        expect(listener.jsonMessages()).toContainEqual({
          type: 'caller_contact',
          sessionId,
          contactName: 'Ada Lovelace',
        });
      } finally {
        restore();
        vi.unstubAllGlobals();
      }
    });

    it('sends no caller_contact message for an unknown caller', async () => {
      const { ctx, pending } = makeCtx();
      const listener = new FakeWebSocket();
      ctx.acceptWebSocket(listener, ['listener']);
      listener.serializeAttachment({ role: 'listener', userId: 'u1', lineKey: routeId });
      const line = new IncomingCallLine(ctx as never, sbEnv);
      const simson = new FakeWebSocket();
      const restore = installUpgradeStubs(simson);
      mockSupabaseFetch({ contacts: [], postBodies: [] });

      try {
        const sessionId = 'bbbb2222-2222-4222-8222-222222222222';
        await line.fetch(signedSimsonRequest(sessionId, '+911555000111'));
        await flush(pending);

        expect(listener.jsonMessages()).toContainEqual(
          expect.objectContaining({ type: 'ringing', sessionId }),
        );
        expect(
          listener.jsonMessages().some((m) => m.type === 'caller_contact'),
        ).toBe(false);
      } finally {
        restore();
        vi.unstubAllGlobals();
      }
    });

    it('delivers the name to the winner socket when the agent answered before the lookup resolved', async () => {
      const { ctx, pending } = makeCtx();
      const listener = new FakeWebSocket();
      ctx.acceptWebSocket(listener, ['listener']);
      listener.serializeAttachment({ role: 'listener', userId: 'u1', lineKey: routeId });
      const line = new IncomingCallLine(ctx as never, sbEnv);
      const simson = new FakeWebSocket();
      const restore = installUpgradeStubs(simson);
      mockSupabaseFetch({
        contacts: [{ id: 'ct-1', phone: '+91 98765 43210', name: 'Ada Lovelace' }],
        conversations: [{ id: 'conv-1', whatsapp_config_id: 'cfg-1', group_id: null }],
        postBodies: [],
      });

      try {
        const sessionId = 'cccc3333-3333-4333-8333-333333333333';
        await line.fetch(signedSimsonRequest(sessionId, '+919876543210'));
        // Agent answers immediately — before the async contact lookup lands.
        await line.webSocketMessage(
          listener as never,
          JSON.stringify({ type: 'answer', sessionId }),
        );
        await flush(pending);

        expect(listener.jsonMessages()).toContainEqual({ type: 'connected', sessionId });
        expect(listener.jsonMessages()).toContainEqual({
          type: 'caller_contact',
          sessionId,
          contactName: 'Ada Lovelace',
        });
      } finally {
        restore();
        vi.unstubAllGlobals();
      }
    });

    it('matches a trunk-prefix variant via last-8 digits, but never an ambiguous match', async () => {
      // Contact stored WITH the trunk 0 ("370063949836"), caller hints the
      // international form ("37063949836") — same last 8 digits, one
      // candidate, so the call links.
      const run1 = makeCtx();
      const line1 = new IncomingCallLine(run1.ctx as never, sbEnv);
      const simson1 = new FakeWebSocket();
      const restore1 = installUpgradeStubs(simson1);
      const postBodies1: unknown[] = [];
      mockSupabaseFetch({
        contacts: [{ id: 'ct-trunk', phone: '370063949836' }],
        conversations: [{ id: 'conv-1', whatsapp_config_id: 'cfg-1', group_id: null }],
        postBodies: postBodies1,
      });

      try {
        const s1 = '55555555-5555-4555-8555-555555555555';
        await line1.fetch(signedSimsonRequest(s1, '+370 63949836'));
        await flush(run1.pending);
        const body = postBodies1[0] as Record<string, unknown>;
        expect(body.contact_id).toBe('ct-trunk');
        expect(body.conversation_id).toBe('conv-1');
      } finally {
        restore1();
        vi.unstubAllGlobals();
      }

      // Two different contacts share the same last-8 suffix — ambiguous,
      // so nothing links rather than guessing wrong.
      const run2 = makeCtx();
      const line2 = new IncomingCallLine(run2.ctx as never, sbEnv);
      const simson2 = new FakeWebSocket();
      const restore2 = installUpgradeStubs(simson2);
      const postBodies2: unknown[] = [];
      mockSupabaseFetch({
        contacts: [
          { id: 'ct-a', phone: '370063949836' },
          { id: 'ct-b', phone: '91163949836' },
        ],
        conversations: [{ id: 'conv-2', whatsapp_config_id: 'cfg-1', group_id: null }],
        postBodies: postBodies2,
      });

      try {
        const s2 = '66666666-6666-4666-8666-666666666666';
        await line2.fetch(signedSimsonRequest(s2, '+370 63949836'));
        await flush(run2.pending);
        const body = postBodies2[0] as Record<string, unknown>;
        expect(body.contact_id).toBeNull();
        expect(body.conversation_id).toBeNull();
      } finally {
        restore2();
        vi.unstubAllGlobals();
      }
    });

    it('leaves unknown callers unlinked and skips group conversations', async () => {
      const { ctx, pending } = makeCtx();
      const line = new IncomingCallLine(ctx as never, sbEnv);
      const simson = new FakeWebSocket();
      const restore = installUpgradeStubs(simson);
      const postBodies: unknown[] = [];
      mockSupabaseFetch({
        contacts: [{ id: 'ct-1', phone: '+91 98765 43210' }],
        conversations: [{ id: 'conv-group', whatsapp_config_id: 'cfg-1', group_id: 'grp-1' }],
        postBodies,
      });

      try {
        // Contact matches but its only conversation is a group.
        const s1 = '77777777-7777-4777-8777-777777777777';
        await line.fetch(signedSimsonRequest(s1, '+919876543210'));
        await flush(pending);
        const linked = postBodies[0] as Record<string, unknown>;
        expect(linked.contact_id).toBe('ct-1');
        expect(linked.conversation_id).toBeNull();

        // Totally unknown caller: no contact, no conversation.
        postBodies.length = 0;
        const run2 = makeCtx();
        const line2 = new IncomingCallLine(run2.ctx as never, sbEnv);
        const simson2 = new FakeWebSocket();
        const restore2 = installUpgradeStubs(simson2);
        mockSupabaseFetch({ contacts: [], postBodies });
        try {
          const s2 = '88888888-8888-4888-8888-888888888888';
          await line2.fetch(signedSimsonRequest(s2, '+1555000111'));
          await flush(run2.pending);
          const unlinked = postBodies[0] as Record<string, unknown>;
          expect(unlinked.contact_id).toBeNull();
          expect(unlinked.conversation_id).toBeNull();
        } finally {
          restore2();
        }
      } finally {
        restore();
        vi.unstubAllGlobals();
      }
    });

    it('a missing contact still leaves conversation_id null but never blocks registration', async () => {
      const { ctx, pending } = makeCtx();
      const line = new IncomingCallLine(ctx as never, sbEnv);
      const simson = new FakeWebSocket();
      const restore = installUpgradeStubs(simson);
      const postBodies: unknown[] = [];
      mockSupabaseFetch({
        contacts: [{ id: 'ct-1', phone: '+91 98765 43210' }],
        conversations: [],
        postBodies,
      });

      try {
        const sessionId = '99999999-9999-4999-8999-999999999999';
        await line.fetch(signedSimsonRequest(sessionId, '+919876543210'));
        await flush(pending);
        expect(postBodies).toHaveLength(1);
        const body = postBodies[0] as Record<string, unknown>;
        expect(body.contact_id).toBe('ct-1');
        expect(body.conversation_id).toBeNull();
      } finally {
        restore();
        vi.unstubAllGlobals();
      }
    });
  });
});
