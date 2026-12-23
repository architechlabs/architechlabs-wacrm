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
  CallAudioRoom,
  SIMSON_SILENCE_TIMEOUT_MS,
  SIMSON_SILENCE_CHECK_MS,
} from './call-audio-room';
import { createAgentCallWsToken } from './webhook-signature';

class Socket extends EventTarget {
  sent: unknown[] = [];
  send(data: unknown) {
    this.sent.push(data);
  }
  close() {
    this.dispatchEvent(new Event('close'));
  }
  message(data: unknown) {
    this.dispatchEvent(new MessageEvent('message', { data }));
  }
  accept() {}
}
describe('signed outbound media', () => {
  const secret = crypto.randomBytes(32).toString('base64url');
  const run = crypto.randomUUID();
  const agent = (room = run) =>
    new Request(
      'https://example.test/ws/agent-call?' +
        new URLSearchParams({
          runId: run,
          roomKey: room,
          userId: 'u',
          token: createAgentCallWsToken('outbound:' + run, 'u', { secret }),
        }),
      { headers: { Upgrade: 'websocket' } }
    );
  const provider = (bindRun = true, useRawKey = false) => {
    const ts = String(Math.floor(Date.now() / 1000)),
      app = crypto.randomUUID(),
      route = crypto.randomUUID(),
      session = crypto.randomUUID();
    const payload = [ts, app, route, session, ...(bindRun ? [run] : [])].join(
      '.'
    );
    const key = useRawKey
      ? Buffer.from(secret, 'utf8')
      : Buffer.from(secret, 'base64url');
    return new Request('https://example.test/ws/simson-media', {
      headers: {
        Upgrade: 'websocket',
        'Sec-WebSocket-Protocol': 'simson.pcm.v1',
        'X-Simson-Timestamp': ts,
        'X-Simson-App': app,
        'X-Simson-Media-Route': route,
        'X-Simson-Media-Session': session,
        'X-Simson-Run': run,
        'X-Simson-Signature': crypto
          .createHmac('sha256', key)
          .update(payload)
          .digest('hex'),
      },
    });
  };
  let sockets: Socket[];
  beforeEach(() => {
    sockets = [];
    vi.stubGlobal(
      'WebSocketPair',
      class {
        0 = new Socket();
        1 = new Socket();
        constructor() {
          sockets.push(this[1]);
        }
      }
    );
    vi.stubGlobal(
      'Response',
      class {
        status: number;
        constructor(_: unknown, init: ResponseInit) {
          this.status = init.status!;
        }
      }
    );
  });
  afterEach(() => vi.unstubAllGlobals());
  it.each([true, false])(
    'bridges both directions and isolates old sockets, agent first %s',
    async (first) => {
      const room = new CallAudioRoom({} as never, {
        SIMSON_MEDIA_SIGNING_KEY: secret,
      });
      expect((await room.fetch(agent(crypto.randomUUID()))).status).toBe(401);
      expect((await room.fetch(provider(false))).status).toBe(401);
      expect((await room.fetch(first ? agent() : provider())).status).toBe(101);
      expect(sockets[0].sent).toHaveLength(0);
      expect((await room.fetch(first ? provider() : agent())).status).toBe(101);
      const [browser, simson] = first ? sockets : [sockets[1], sockets[0]];
      const pcm = new ArrayBuffer(320);
      expect(simson.sent[0]).toBe(JSON.stringify({ type: 'ready' }));
      simson.message(pcm);
      expect(browser.sent.at(-1)).toBe(pcm);
      browser.message(pcm);
      expect(simson.sent.at(-1)).toBe(pcm);
      browser.message(new ArrayBuffer(640));
      expect(simson.sent).toHaveLength(2);
      browser.close();
      expect((await room.fetch(provider())).status).toBe(409);
      expect((await room.fetch(agent())).status).toBe(410);
      expect(simson.sent.at(-1)).toBe(JSON.stringify({ type: 'stop' }));
    }
  );

  it('accepts outbound Simson upgrade signed with raw string key bytes', async () => {
    const room = new CallAudioRoom({} as never, {
      SIMSON_MEDIA_SIGNING_KEY: secret,
    });
    expect((await room.fetch(agent())).status).toBe(101);
    expect((await room.fetch(provider(true, true))).status).toBe(101);
  });

  it('waits for a browser that joins slowly, within Simson’s own deadline', async () => {
    vi.useFakeTimers();
    try {
      const room = new CallAudioRoom({} as never, {
        SIMSON_MEDIA_SIGNING_KEY: secret,
      });
      expect((await room.fetch(provider())).status).toBe(101);
      const simson = sockets[0];
      const closed = vi.spyOn(simson, 'close');
      vi.advanceTimersByTime(6000);
      expect(closed).not.toHaveBeenCalled();
      expect((await room.fetch(agent())).status).toBe(101);
      expect(simson.sent).toContain(JSON.stringify({ type: 'ready' }));
    } finally {
      vi.useRealTimers();
    }
  });

  it('releases Simson when no browser ever joins', async () => {
    vi.useFakeTimers();
    try {
      const room = new CallAudioRoom({} as never, {
        SIMSON_MEDIA_SIGNING_KEY: secret,
      });
      expect((await room.fetch(provider())).status).toBe(101);
      const closed = vi.spyOn(sockets[0], 'close');
      vi.advanceTimersByTime(8000);
      expect(closed).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  describe('remote hangup via media silence', () => {
    const sbEnv = {
      SIMSON_MEDIA_SIGNING_KEY: secret,
      NEXT_PUBLIC_SUPABASE_URL: 'https://sb.test',
      SUPABASE_SERVICE_ROLE_KEY: 'key',
    };
    const disconnected = JSON.stringify({ type: 'simson_disconnected' });

    async function connect(env: Record<string, string> = sbEnv) {
      const room = new CallAudioRoom({} as never, env);
      expect((await room.fetch(agent())).status).toBe(101);
      expect((await room.fetch(provider())).status).toBe(101);
      return { room, browser: sockets[0], simson: sockets[1] };
    }

    it('ends the call when Simson media goes silent after flowing', async () => {
      vi.useFakeTimers();
      try {
        const fetchMock = vi.fn(async () => ({ ok: true }));
        vi.stubGlobal('fetch', fetchMock);
        const { browser, simson } = await connect();

        simson.message(new ArrayBuffer(320)); // media is flowing
        vi.advanceTimersByTime(SIMSON_SILENCE_TIMEOUT_MS - 1000);
        expect(browser.sent).not.toContain(disconnected);

        // Silence past the timeout → treated as a remote hangup.
        vi.advanceTimersByTime(1000 + SIMSON_SILENCE_CHECK_MS);
        expect(browser.sent).toContain(disconnected);
        expect(fetchMock).toHaveBeenCalled();
        const [url, init] = fetchMock.mock.calls[0] as unknown as [
          string,
          RequestInit,
        ];
        expect(url).toContain(`/rest/v1/voice_calls?id=eq.${run}`);
        expect(url).toContain('state=eq.active');
        expect(JSON.parse(String(init.body)).state).toBe('ended');
      } finally {
        vi.useRealTimers();
      }
    });

    it('does not fire before any media has arrived (ringing phase)', async () => {
      vi.useFakeTimers();
      try {
        const fetchMock = vi.fn(async () => ({ ok: true }));
        vi.stubGlobal('fetch', fetchMock);
        const { browser } = await connect();

        // No frames ever sent — e.g. destination still ringing.
        vi.advanceTimersByTime(30_000);
        expect(browser.sent).not.toContain(disconnected);
        expect(fetchMock).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it('resumes after a temporary ten-second media gap', async () => {
      vi.useFakeTimers();
      try {
        const { browser, simson } = await connect();
        simson.message(new ArrayBuffer(320));
        vi.advanceTimersByTime(10_000);
        const resumed = new ArrayBuffer(320);
        simson.message(resumed);
        expect(browser.sent).not.toContain(disconnected);
        expect(browser.sent.at(-1)).toBe(resumed);
      } finally {
        vi.useRealTimers();
      }
    });

    it('keeps the call alive while frames keep arriving', async () => {
      vi.useFakeTimers();
      try {
        const fetchMock = vi.fn(async () => ({ ok: true }));
        vi.stubGlobal('fetch', fetchMock);
        const { browser, simson } = await connect();

        for (let i = 0; i < 12; i++) {
          simson.message(new ArrayBuffer(320));
          vi.advanceTimersByTime(1000);
        }
        expect(browser.sent).not.toContain(disconnected);
        expect(fetchMock).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it('marks the call ended when Simson closes the media socket', async () => {
      const fetchMock = vi.fn(async () => ({ ok: true }));
      vi.stubGlobal('fetch', fetchMock);
      const { browser, simson } = await connect();

      simson.close(); // provider-side close (callee hangup / rejection)

      expect(browser.sent).toContain(disconnected);
      const calls = fetchMock.mock.calls as unknown as Array<
        [string, RequestInit | undefined]
      >;
      const patch = calls.find(
        ([url, init]) =>
          String(url).includes('/rest/v1/voice_calls') &&
          init?.method === 'PATCH'
      );
      expect(patch).toBeTruthy();
      expect(String(patch![0])).toContain(`id=eq.${run}`);
      expect(String(patch![0])).toContain('state=eq.active');
      expect(JSON.parse(String(patch![1]?.body)).state).toBe('ended');
    });

    it('does not mark the call ended when the agent hangs up', async () => {
      const fetchMock = vi.fn(async () => ({ ok: true }));
      vi.stubGlobal('fetch', fetchMock);
      const { browser } = await connect();

      browser.close(); // agent-side teardown — the browser sends DELETE itself

      const calls = fetchMock.mock.calls as unknown as Array<
        [string, RequestInit | undefined]
      >;
      const patch = calls.find(([, init]) => init?.method === 'PATCH');
      expect(patch).toBeUndefined();
    });
  });
});
