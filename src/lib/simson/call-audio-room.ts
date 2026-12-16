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
const INBOUND_MAX_DRIFT_SECONDS = 60;
const INBOUND_DECISION_TIMEOUT_MS = 7500;
const SIMSON_SUBPROTOCOL = 'simson.pcm.v1';

interface Env {
  SIMSON_MEDIA_SIGNING_KEY?: string;
  ENCRYPTION_KEY?: string;
  NEXT_PUBLIC_SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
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

interface SimsonUpgradeCheck {
  ok: boolean;
  reason: string;
  direction: 'outbound' | 'inbound';
  mediaRoute: string | null;
  mediaSession: string | null;
}

async function verifySimsonUpgrade(request: Request, env: Env): Promise<SimsonUpgradeCheck> {
  const signingKey = env.SIMSON_MEDIA_SIGNING_KEY;
  const ts = request.headers.get('X-Simson-Timestamp');
  const app = request.headers.get('X-Simson-App');
  const route = request.headers.get('X-Simson-Media-Route');
  const session = request.headers.get('X-Simson-Media-Session');
  const run = request.headers.get('X-Simson-Run');
  const sig = request.headers.get('X-Simson-Signature');
  const direction: 'outbound' | 'inbound' = run ? 'outbound' : 'inbound';

  if (!signingKey) {
    return { ok: false, reason: 'missing_signing_key', direction, mediaRoute: route, mediaSession: session };
  }

  if (!ts || !app || !route || !session || !sig) {
    return {
      ok: false,
      reason: `missing_header:${JSON.stringify({ ts: !!ts, app: !!app, route: !!route, session: !!session, run: !!run, sig: !!sig })}`,
      direction,
      mediaRoute: route,
      mediaSession: session,
    };
  }
  const tsNum = Number(ts);
  if (!Number.isInteger(tsNum)) {
    return { ok: false, reason: 'invalid_ts', direction, mediaRoute: route, mediaSession: session };
  }
  const now = Math.floor(Date.now() / 1000);
  const maxDrift = direction === 'inbound' ? INBOUND_MAX_DRIFT_SECONDS : MAX_DRIFT_SECONDS;
  if (Math.abs(now - tsNum) > maxDrift) {
    return { ok: false, reason: `ts_drift:${now - tsNum}`, direction, mediaRoute: route, mediaSession: session };
  }
  if (!/^[a-f0-9]{64}$/.test(sig)) {
    return { ok: false, reason: 'invalid_sig_format', direction, mediaRoute: route, mediaSession: session };
  }

  const keyBytes = base64UrlToBytes(signingKey);
  if (run) {
    const payload5 = `${ts}.${app}.${route}.${session}.${run}`;
    const expected5 = await hmacSha256Hex(keyBytes, payload5);
    if (constantTimeEqual(sig, expected5)) {
      return { ok: true, reason: 'ok_5part', direction: 'outbound', mediaRoute: route, mediaSession: session };
    }
  }

  const payload4 = `${ts}.${app}.${route}.${session}`;
  const expected4 = await hmacSha256Hex(keyBytes, payload4);
  if (constantTimeEqual(sig, expected4)) {
    return { ok: true, reason: 'ok_4part', direction, mediaRoute: route, mediaSession: session };
  }

  return { ok: false, reason: 'sig_mismatch', direction, mediaRoute: route, mediaSession: session };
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
  private pendingInboundReady = false;
  private inboundDecisionTimer: ReturnType<typeof setTimeout> | null = null;
  private inboundMediaSession: string | null = null;

  constructor(ctx: unknown, env: Env) {
    super(ctx, env);
  }

  private clearInboundTimer() {
    if (this.inboundDecisionTimer) {
      clearTimeout(this.inboundDecisionTimer);
      this.inboundDecisionTimer = null;
    }
  }

  private async registerInboundCall(mediaRoute: string, mediaSession: string, callerHint: string | null) {
    const supabaseUrl = this.env.NEXT_PUBLIC_SUPABASE_URL;
    const serviceKey = this.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!supabaseUrl || !serviceKey) return;

    const headers = {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      'Content-Type': 'application/json',
    };

    try {
      const cfgRes = await fetch(
        `${supabaseUrl}/rest/v1/whatsapp_config?select=id,account_id,display_phone_number&simson_inbound_media_route_id=eq.${encodeURIComponent(mediaRoute)}&limit=1`,
        { headers },
      );
      if (!cfgRes.ok) return;
      const configs = (await cfgRes.json()) as Array<{
        id: string;
        account_id: string;
        display_phone_number: string | null;
      }>;
      const cfg = configs[0];
      if (!cfg) return;

      const fromNumber = callerHint?.trim() || 'Unknown';
      const toNumber = cfg.display_phone_number?.trim() || 'WhatsApp';

      await fetch(`${supabaseUrl}/rest/v1/voice_calls`, {
        method: 'POST',
        headers: { ...headers, Prefer: 'resolution=ignore-duplicates' },
        body: JSON.stringify({
          account_id: cfg.account_id,
          whatsapp_config_id: cfg.id,
          direction: 'inbound',
          from_number: fromNumber,
          to_number: toNumber,
          media_source: `media:${mediaRoute}`,
          simson_media_route_id: mediaRoute,
          simson_media_session_id: mediaSession,
          state: 'ringing',
        }),
      });
    } catch (err) {
      console.error('[CallAudioRoom] failed to register inbound call', err);
    }
  }

  private async markInboundCallEnded(mediaSession: string) {
    const supabaseUrl = this.env.NEXT_PUBLIC_SUPABASE_URL;
    const serviceKey = this.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!supabaseUrl || !serviceKey) return;

    try {
      const now = new Date().toISOString();
      await fetch(
        `${supabaseUrl}/rest/v1/voice_calls?simson_media_session_id=eq.${encodeURIComponent(mediaSession)}&state=eq.ringing`,
        {
          method: 'PATCH',
          headers: {
            apikey: serviceKey,
            Authorization: `Bearer ${serviceKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            state: 'ended',
            ended_at: now,
            updated_at: now,
          }),
        },
      );
    } catch {
      // best-effort cleanup
    }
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
      direction: check.direction,
      proto: request.headers.get('Sec-WebSocket-Protocol'),
      hasAgent: !!this.agentSocket,
    });
    if (!check.ok) {
      return new Response('Unauthorized', { status: 401 });
    }

    // Allow only one Simson media connection per run/session.
    if (this.simsonSocket) {
      return new Response('Media session already active for run', { status: 409 });
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const pair = new (globalThis as any).WebSocketPair();
    const client = pair[0] as WebSocket;
    const server = pair[1] as WebSocket & { accept: () => void };

    server.accept();
    this.simsonSocket = server;

    if (check.direction === 'outbound') {
      // Immediately acknowledge readiness per Simson simson.pcm.v1 outbound protocol.
      server.send(JSON.stringify({ type: 'ready' }));
      if (this.agentSocket) {
        try {
          this.agentSocket.send(JSON.stringify({ type: 'simson_connected' }));
        } catch {
          // ignore if agent socket is closing
        }
      }
    } else {
      // Inbound #stream protocol: wait up to 7.5s for an agent to answer before
      // sending {"type":"ready"} or {"type":"reject"} (Simson enforces an 8s limit).
      this.pendingInboundReady = true;
      this.inboundMediaSession = check.mediaSession;
      const callerHint =
        request.headers.get('X-Simson-From') || request.headers.get('X-Simson-Caller');

      if (check.mediaRoute && check.mediaSession) {
        void this.registerInboundCall(check.mediaRoute, check.mediaSession, callerHint);
      }

      this.clearInboundTimer();
      this.inboundDecisionTimer = setTimeout(() => {
        if (!this.pendingInboundReady || this.simsonSocket !== server) return;
        this.pendingInboundReady = false;
        try {
          server.send(JSON.stringify({ type: 'reject' }));
          server.close(1000, 'No agent answered in time');
        } catch {
          // ignore
        }
        if (this.inboundMediaSession) {
          void this.markInboundCallEnded(this.inboundMediaSession);
        }
      }, INBOUND_DECISION_TIMEOUT_MS);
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
      this.clearInboundTimer();
      if (this.pendingInboundReady && this.inboundMediaSession) {
        void this.markInboundCallEnded(this.inboundMediaSession);
      }
      this.pendingInboundReady = false;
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
      if (this.pendingInboundReady) {
        this.pendingInboundReady = false;
        this.clearInboundTimer();
        try {
          this.simsonSocket.send(JSON.stringify({ type: 'ready' }));
        } catch {
          // ignore
        }
      }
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
