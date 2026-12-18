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

import { CallAudioRoom } from './call-audio-room';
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
});
