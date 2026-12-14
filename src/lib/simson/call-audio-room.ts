/**
 * Cloudflare Durable Object bridging a Simson `simson.pcm.v1` outbound
 * WebSocket media stream with an agent's browser WebSocket for a single
 * call `run_id`.
 *
 * Audio format (both directions):
 *   Binary 320-byte frames every 20 ms — mono 8 kHz signed PCM16 little-endian.
 *
 * Control messages (JSON text frames):
 *   - Server → Simson: `{"type":"ready"}` immediately after validation
 *   - Server → Simson: `{"type":"stop"}` on hangup
 *   - Browser ↔ Server: `{"type":"simson_connected"}`, `{"type":"stop"}`
 */

import { DurableObject } from 'cloudflare:workers';

const MAX_DRIFT_SECONDS = 300;
const SIMSON_SUBPROTOCOL = 'simson.pcm.v1';

interface Env {
  SIMSON_MEDIA_SIGNING_KEY?: string;
  ENCRYPTION_KEY?: string;
}

function base64UrlToBytes(b64url: string): Uint8Array {
  const padded = b64url.trim().replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  const bin = atob(padded + '='.repeat(padLen));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function hmacSha256Hex(keyBytes: Uint8Array, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    keyBytes.buffer as ArrayBuffer,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function verifySimsonUpgrade(request: Request, env: Env): Promise<{ ok: boolean; reason: string }> {
  const signingKey = env.SIMSON_MEDIA_SIGNING_KEY;
  if (!signingKey) return { ok: false, reason: 'missing_signing_key' };

  const ts = request.headers.get('X-Simson-Timestamp');
  const app = request.headers.get('X-Simson-App');
  const route = request.headers.get('X-Simson-Media-Route');
  const session = request.headers.get('X-Simson-Media-Session');
  const run = request.headers.get('X-Simson-Run');
  const sig = request.headers.get('X-Simson-Signature');

  if (!ts || !app || !route || !session || !run || !sig) {
    return {
      ok: false,
      reason: `missing_header:${JSON.stringify({ ts: !!ts, app: !!app, route: !!route, session: !!session, run: !!run, sig: !!sig })}`,
    };
  }
  const tsNum = Number(ts);
  if (!Number.isInteger(tsNum)) return { ok: false, reason: 'invalid_ts' };
  const now = Math.floor(Date.now() / 1000);
  if (Math.abs(now - tsNum) > MAX_DRIFT_SECONDS) {
    return { ok: false, reason: `ts_drift:${now - tsNum}` };
  }
  if (!/^[a-f0-9]{64}$/.test(sig)) return { ok: false, reason: 'invalid_sig_format' };

  const keyBytes = base64UrlToBytes(signingKey);
  const payload5 = `${ts}.${app}.${route}.${session}.${run}`;
  const expected5 = await hmacSha256Hex(keyBytes, payload5);
  if (constantTimeEqual(sig, expected5)) {
    return { ok: true, reason: 'ok_5part' };
  }

  const payload4 = `${ts}.${app}.${route}.${session}`;
  const expected4 = await hmacSha256Hex(keyBytes, payload4);
  if (constantTimeEqual(sig, expected4)) {
    return { ok: true, reason: 'ok_4part' };
  }

  return { ok: false, reason: 'sig_mismatch' };
}

async function verifyAgentToken(
  runId: string,
  userId: string,
  token: string | null,
  env: Env,
): Promise<boolean> {
  const secret = env.SIMSON_MEDIA_SIGNING_KEY || env.ENCRYPTION_KEY;
  if (!secret || !token) return false;

  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [expStr, sig] = parts;
  const exp = Number(expStr);
  if (!Number.isInteger(exp) || !/^[a-f0-9]{64}$/.test(sig)) return false;
  if (Math.floor(Date.now() / 1000) > exp) return false;

  const expected = await hmacSha256Hex(
    new TextEncoder().encode(secret),
    `${runId}.${userId}.${exp}`,
  );
  return constantTimeEqual(sig, expected);
}

export class CallAudioRoom extends DurableObject<Env> {
  private simsonSocket: WebSocket | null = null;
  private agentSocket: WebSocket | null = null;

  constructor(ctx: unknown, env: Env) {
    super(ctx, env);
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('Expected WebSocket upgrade', { status: 426 });
    }

    const url = new URL(request.url);
    if (url.pathname === '/ws/simson-media') {
      return this.handleSimsonUpgrade(request);
    }
    if (url.pathname === '/ws/agent-call') {
      return this.handleAgentUpgrade(request, url);
    }
    return new Response('Not found', { status: 404 });
  }

  private async handleSimsonUpgrade(request: Request): Promise<Response> {
    const check = await verifySimsonUpgrade(request, this.env);
    console.log('[CallAudioRoom] simson upgrade', {
      ok: check.ok,
      reason: check.reason,
      proto: request.headers.get('Sec-WebSocket-Protocol'),
      hasAgent: !!this.agentSocket,
    });
    if (!check.ok) {
      return new Response('Unauthorized', { status: 401 });
    }

    // Allow only one Simson media connection per run.
    if (this.simsonSocket) {
      return new Response('Media session already active for run', { status: 409 });
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const pair = new (globalThis as any).WebSocketPair();
    const client = pair[0] as WebSocket;
    const server = pair[1] as WebSocket & { accept: () => void };

    server.accept();
    this.simsonSocket = server;

    // Immediately acknowledge readiness per Simson simson.pcm.v1 protocol.
    server.send(JSON.stringify({ type: 'ready' }));

    if (this.agentSocket) {
      try {
        this.agentSocket.send(JSON.stringify({ type: 'simson_connected' }));
      } catch {
        // ignore if agent socket is closing
      }
    }

    server.addEventListener('message', (event: MessageEvent) => {
      if (typeof event.data === 'string') {
        console.log('[CallAudioRoom] simson text msg', event.data.slice(0, 200));
      }
      if (!this.agentSocket) return;
      try {
        if (event.data instanceof ArrayBuffer) {
          this.agentSocket.send(event.data);
        } else if (ArrayBuffer.isView(event.data)) {
          this.agentSocket.send(new Uint8Array(event.data.buffer as ArrayBuffer, event.data.byteOffset, event.data.byteLength));
        } else if (typeof event.data === 'string') {
          this.agentSocket.send(event.data);
        }
      } catch {
        // ignore send errors on closing socket
      }
    });

    const cleanup = (ev?: Event) => {
      const closeEv = ev as CloseEvent | undefined;
      console.log('[CallAudioRoom] simson close/error', {
        type: ev?.type,
        code: closeEv?.code,
        reason: closeEv?.reason,
      });
      if (this.simsonSocket === server) this.simsonSocket = null;
      if (this.agentSocket) {
        try {
          this.agentSocket.send(JSON.stringify({ type: 'simson_disconnected' }));
          this.agentSocket.close(1000, 'Simson media ended');
        } catch {
          // ignore
        }
        this.agentSocket = null;
      }
    };

    server.addEventListener('close', cleanup);
    server.addEventListener('error', cleanup);

    const headers = new Headers();
    const requested = request.headers.get('Sec-WebSocket-Protocol') || '';
    if (requested.includes(SIMSON_SUBPROTOCOL)) {
      headers.set('Sec-WebSocket-Protocol', SIMSON_SUBPROTOCOL);
    }

    return new Response(null, {
      status: 101,
      headers,
      // @ts-expect-error Cloudflare Workers WebSocket response init
      webSocket: client,
    });
  }

  private async handleAgentUpgrade(_request: Request, url: URL): Promise<Response> {
    const runId = url.searchParams.get('runId') || '';
    const userId = url.searchParams.get('userId') || '';
    const token = url.searchParams.get('token');

    if (!runId || !userId || !(await verifyAgentToken(runId, userId, token, this.env))) {
      return new Response('Unauthorized', { status: 401 });
    }

    // Replace any stale agent socket on reconnect.
    if (this.agentSocket) {
      try {
        this.agentSocket.close(1000, 'Replaced by new connection');
      } catch {
        // ignore
      }
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const pair = new (globalThis as any).WebSocketPair();
    const client = pair[0] as WebSocket;
    const server = pair[1] as WebSocket & { accept: () => void };

    server.accept();
    this.agentSocket = server;

    if (this.simsonSocket) {
      server.send(JSON.stringify({ type: 'simson_connected' }));
    }

    server.addEventListener('message', (event: MessageEvent) => {
      if (!this.simsonSocket) return;
      try {
        if (event.data instanceof ArrayBuffer) {
          this.simsonSocket.send(event.data);
        } else if (ArrayBuffer.isView(event.data)) {
          this.simsonSocket.send(new Uint8Array(event.data.buffer as ArrayBuffer, event.data.byteOffset, event.data.byteLength));
        } else if (typeof event.data === 'string') {
          const parsed = JSON.parse(event.data) as { type?: string };
          if (parsed.type === 'stop') {
            this.simsonSocket.send(JSON.stringify({ type: 'stop' }));
          }
        }
      } catch {
        // ignore
      }
    });

    const cleanup = () => {
      if (this.agentSocket === server) this.agentSocket = null;
      if (this.simsonSocket) {
        try {
          this.simsonSocket.send(JSON.stringify({ type: 'stop' }));
          this.simsonSocket.close(1000, 'Agent disconnected');
        } catch {
          // ignore
        }
        this.simsonSocket = null;
      }
    };

    server.addEventListener('close', cleanup);
    server.addEventListener('error', cleanup);

    return new Response(null, {
      status: 101,
      // @ts-expect-error Cloudflare Workers WebSocket response init
      webSocket: client,
    });
  }
}
