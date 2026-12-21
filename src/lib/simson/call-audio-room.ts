/**
 * Cloudflare Durable Object bridging a Simson `simson.pcm.v1` outbound
 * WebSocket media stream with an agent's browser WebSocket for a single
 * call `run_id`.
 *
 * Audio format (both directions):
 *   Binary 320-byte frames every 20 ms — mono 8 kHz signed PCM16 little-endian.
 *
 * Control messages (JSON text frames):
 *   - Server → Simson: `{"type":"ready"}` after both authenticated sockets join
 *   - Server → Simson: `{"type":"stop"}` on hangup
 *   - Browser ↔ Server: `{"type":"simson_connected"}`, `{"type":"stop"}`
 */

import { DurableObject } from 'cloudflare:workers';

const MAX_DRIFT_SECONDS = 300;
const INBOUND_MAX_DRIFT_SECONDS = 60;

const SIMSON_SUBPROTOCOL = 'simson.pcm.v1';

/**
 * Remote-hangup detection by media silence.
 *
 * Simson's outbound bridge does not reliably signal the end of a call:
 * when the callee hangs up, the media WebSocket stays open and the run
 * state can lag, so the browser keeps "Ongoing" until the agent clicks
 * hang up. The PCM stream itself is the reliable signal — 320-byte
 * frames arrive every 20 ms for the whole call and simply stop when the
 * far end goes away. Once media has flowed, a gap this long means the
 * call is dead; we tear down and notify the browser exactly like a
 * remote hangup.
 *
 * Tuned to end the call within ~3 s of the far-end hangup (2.5 s of
 * silence detected on a 0.5 s tick): a multi-second gap in a 20 ms
 * frame stream is a hangup, not jitter.
 */
export const SIMSON_SILENCE_TIMEOUT_MS = 2500;
export const SIMSON_SILENCE_CHECK_MS = 500;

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

async function hmacSha256Hex(
  keyBytes: Uint8Array,
  message: string
): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    keyBytes.buffer as ArrayBuffer,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(message)
  );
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

async function verifySimsonUpgrade(
  request: Request,
  env: Env
): Promise<SimsonUpgradeCheck> {
  const signingKey = env.SIMSON_MEDIA_SIGNING_KEY;
  const ts = request.headers.get('X-Simson-Timestamp');
  const app = request.headers.get('X-Simson-App');
  const route = request.headers.get('X-Simson-Media-Route');
  const session = request.headers.get('X-Simson-Media-Session');
  const run = request.headers.get('X-Simson-Run');
  const sig = request.headers.get('X-Simson-Signature');
  const direction: 'outbound' | 'inbound' = run ? 'outbound' : 'inbound';

  if (!signingKey) {
    return {
      ok: false,
      reason: 'missing_signing_key',
      direction,
      mediaRoute: route,
      mediaSession: session,
    };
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
    return {
      ok: false,
      reason: 'invalid_ts',
      direction,
      mediaRoute: route,
      mediaSession: session,
    };
  }
  const now = Math.floor(Date.now() / 1000);
  const maxDrift =
    direction === 'inbound' ? INBOUND_MAX_DRIFT_SECONDS : MAX_DRIFT_SECONDS;
  if (Math.abs(now - tsNum) > maxDrift) {
    return {
      ok: false,
      reason: `ts_drift:${now - tsNum}`,
      direction,
      mediaRoute: route,
      mediaSession: session,
    };
  }
  if (!/^[a-f0-9]{64}$/.test(sig)) {
    return {
      ok: false,
      reason: 'invalid_sig_format',
      direction,
      mediaRoute: route,
      mediaSession: session,
    };
  }

  const uuid =
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
  if (!run || ![app, route, session, run].every((value) => uuid.test(value)))
    return {
      ok: false,
      reason: 'invalid_ids',
      direction,
      mediaRoute: route,
      mediaSession: session,
    };
  const trimmedKey = signingKey.trim();
  const payload = [ts, app, route, session, run].join('.');
  const decodedExpected = await hmacSha256Hex(
    base64UrlToBytes(trimmedKey),
    payload
  );
  if (constantTimeEqual(sig, decodedExpected)) {
    return {
      ok: true,
      reason: 'ok_5part',
      direction,
      mediaRoute: route,
      mediaSession: session,
    };
  }

  const rawExpected = await hmacSha256Hex(
    new TextEncoder().encode(trimmedKey),
    payload
  );
  const ok = constantTimeEqual(sig, rawExpected);
  return {
    ok,
    reason: ok ? 'ok_5part_raw' : 'sig_mismatch',
    direction,
    mediaRoute: route,
    mediaSession: session,
  };
}

async function verifyAgentToken(
  runId: string,
  userId: string,
  token: string | null,
  env: Env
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
    `${runId}.${userId}.${exp}`
  );
  return constantTimeEqual(sig, expected);
}

export class CallAudioRoom extends DurableObject<Env> {
  private simsonSocket: WebSocket | null = null;
  private agentSocket: WebSocket | null = null;
  private joinTimer?: ReturnType<typeof setTimeout>;
  private ready = false;
  private acceptedSession = false;
  private runId: string | null = null;
  private lastSimsonFrameAt = 0;
  private lastWatchdogHeartbeatAt = 0;
  private silenceTimer?: ReturnType<typeof setInterval>;
  private connectAudio() {
    if (!this.simsonSocket || !this.agentSocket) return;
    clearTimeout(this.joinTimer);
    if (!this.ready) {
      this.simsonSocket.send(JSON.stringify({ type: 'ready' }));
      this.ready = true;
    }
    this.agentSocket.send(JSON.stringify({ type: 'simson_connected' }));
    this.startSilenceWatchdog();
  }

  private startSilenceWatchdog() {
    if (this.silenceTimer) return;
    this.lastWatchdogHeartbeatAt = 0;
    this.silenceTimer = setInterval(() => {
      if (!this.simsonSocket || !this.agentSocket) return;
      // Armed only once media has actually flowed: Simson may not stream
      // while the destination is still ringing, and "never started" must
      // not look like silence.
      if (!this.lastSimsonFrameAt) return;
      const nowMs = Date.now();
      // TEMP diagnostic: proves the interval runs in production and shows
      // whether Simson's PCM frames stop after a callee hangup. Remove
      // once the remote-hangup signal is confirmed.
      if (nowMs - this.lastWatchdogHeartbeatAt >= 5000) {
        this.lastWatchdogHeartbeatAt = nowMs;
        console.log('[CallAudioRoom] watchdog heartbeat', {
          sinceLastFrameMs: nowMs - this.lastSimsonFrameAt,
        });
      }
      if (nowMs - this.lastSimsonFrameAt < SIMSON_SILENCE_TIMEOUT_MS)
        return;
      const task = this.handleRemoteHangup();
      const ctx = this.ctx as { waitUntil?: (p: Promise<unknown>) => void };
      if (typeof ctx?.waitUntil === 'function') ctx.waitUntil(task);
    }, SIMSON_SILENCE_CHECK_MS);
  }

  private stopSilenceWatchdog() {
    if (this.silenceTimer) clearInterval(this.silenceTimer);
    this.silenceTimer = undefined;
  }

  /** Media went silent mid-call — treat it as the far end hanging up. */
  private async handleRemoteHangup() {
    if (!this.simsonSocket || !this.agentSocket) return;
    console.log('[CallAudioRoom] remote media silent — ending call', {
      runId: this.runId,
    });
    this.stopSilenceWatchdog();
    const simson = this.simsonSocket;
    const agent = this.agentSocket;
    this.simsonSocket = null;
    this.agentSocket = null;
    this.ready = false;
    try {
      simson.send(JSON.stringify({ type: 'stop' }));
      simson.close(1000, 'Remote media ended');
    } catch {
      // ignore close errors
    }
    try {
      // Same signal a provider-side socket close produces — the browser
      // finishes the call and refreshes state from the API.
      agent.send(JSON.stringify({ type: 'simson_disconnected' }));
      agent.close(1000, 'Remote media ended');
    } catch {
      // ignore close errors
    }
    await this.markCallEnded();
  }

  /** Persist the end of an active call (guarded so it never reopens). */
  private async markCallEnded() {
    const url = this.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = this.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key || !this.runId) return;
    try {
      const nowIso = new Date().toISOString();
      await fetch(
        `${url}/rest/v1/voice_calls?id=eq.${encodeURIComponent(this.runId)}&state=eq.active`,
        {
          method: 'PATCH',
          headers: {
            apikey: key,
            Authorization: `Bearer ${key}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            state: 'ended',
            ended_at: nowIso,
            updated_at: nowIso,
          }),
        }
      );
    } catch {
      // best-effort — the browser refresh also reconciles state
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
    if (
      !check.ok ||
      check.direction !== 'outbound' ||
      !request.headers
        .get('Sec-WebSocket-Protocol')
        ?.split(',')
        .some((v) => v.trim() === SIMSON_SUBPROTOCOL)
    ) {
      return new Response('Unauthorized', { status: 401 });
    }

    // Allow only one Simson media connection per run/session.
    if (this.acceptedSession || this.simsonSocket) {
      return new Response('Media session already active for run', {
        status: 409,
      });
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const pair = new (globalThis as any).WebSocketPair();
    const client = pair[0] as WebSocket;
    const server = pair[1] as WebSocket & { accept: () => void };

    server.binaryType = 'arraybuffer';
    server.accept();
    this.acceptedSession = true;
    this.simsonSocket = server;
    this.runId =
      request.headers.get('x-simson-run') || this.runId;
    this.lastSimsonFrameAt = 0;

    // Simson dials the customer after ready. Never signal readiness for an
    // absent agent, even if the provider reaches the room first.
    if (this.agentSocket) this.connectAudio();
    else
      this.joinTimer = setTimeout(() => {
        if (this.simsonSocket === server && !this.agentSocket) {
          server.close(1000, 'Browser did not join');
        }
      }, 4000);
    server.addEventListener('message', (event: MessageEvent) => {
      if (this.simsonSocket !== server) return;
      if (typeof event.data === 'string' || event.data?.byteLength !== 320) {
        // TEMP diagnostic: surface any non-PCM frame Simson sends (e.g. a
        // JSON control message on callee hangup). Remove once the bridge
        // contract is confirmed.
        console.log('[CallAudioRoom] simson control frame', {
          kind: typeof event.data === 'string' ? 'text' : 'binary',
          bytes:
            typeof event.data === 'string'
              ? event.data.length
              : (event.data?.byteLength ?? 0),
          sample:
            typeof event.data === 'string' ? event.data.slice(0, 160) : null,
        });
        return;
      }
      if (!this.agentSocket) return;
      this.lastSimsonFrameAt = Date.now();
      try {
        this.agentSocket.send(event.data);
      } catch {
        // ignore send errors on closing socket
      }
    });

    const cleanup = (ev?: Event) => {
      if (this.simsonSocket !== server) return;
      clearTimeout(this.joinTimer);
      this.stopSilenceWatchdog();
      this.ready = false;
      const closeEv = ev as CloseEvent | undefined;
      console.log('[CallAudioRoom] simson close/error', {
        type: ev?.type,
        code: closeEv?.code,
      });
      if (this.simsonSocket === server) this.simsonSocket = null;
      if (this.agentSocket) {
        try {
          this.agentSocket.send(
            JSON.stringify({ type: 'simson_disconnected' })
          );
          this.agentSocket.close(1000, 'Simson media ended');
        } catch {
          // ignore
        }
        this.agentSocket = null;
      }
      // Provider-side close (callee hangup / rejection / timeout): resolve
      // the voice_calls row even when Simson's run state lags — the
      // realtime UPDATE ends the call in every open client and the thread
      // entry (guarded on state=active, so pre-answer closes no-op).
      const ended = this.markCallEnded();
      const ctx = this.ctx as { waitUntil?: (p: Promise<unknown>) => void };
      if (typeof ctx?.waitUntil === 'function') ctx.waitUntil(ended);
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
      webSocket: client,
    });
  }

  private async handleAgentUpgrade(
    _request: Request,
    url: URL
  ): Promise<Response> {
    const runId = url.searchParams.get('runId') || '';
    const userId = url.searchParams.get('userId') || '';
    const token = url.searchParams.get('token');

    if (
      !runId ||
      !userId ||
      (url.searchParams.get('roomKey') ?? runId) !== runId ||
      !(await verifyAgentToken('outbound:' + runId, userId, token, this.env))
    ) {
      return new Response('Unauthorized', { status: 401 });
    }

    if (this.acceptedSession && !this.simsonSocket)
      return new Response('Call ended', { status: 410 });
    // Reject a second browser while a live agent owns the session.
    if (this.agentSocket?.readyState === 1)
      return new Response('Agent already connected', { status: 409 });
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

    server.binaryType = 'arraybuffer';
    server.accept();
    this.agentSocket = server;
    this.runId = runId;

    this.connectAudio();

    server.addEventListener('message', (event: MessageEvent) => {
      if (this.agentSocket !== server || !this.simsonSocket) return;
      try {
        if (typeof event.data === 'string') {
          const parsed = JSON.parse(event.data) as { type?: string };
          if (parsed.type === 'stop') {
            this.simsonSocket.send(JSON.stringify({ type: 'stop' }));
          }
        } else if (event.data?.byteLength === 320) {
          this.simsonSocket.send(event.data);
        }
      } catch {
        // ignore
      }
    });

    const cleanup = () => {
      if (this.agentSocket !== server) return;
      this.agentSocket = null;
      this.ready = false;
      this.stopSilenceWatchdog();
      if (this.simsonSocket) {
        // Null before closing so the simson socket's own cleanup guard
        // skips — an agent hangup must not run the provider-close path.
        const simson = this.simsonSocket;
        this.simsonSocket = null;
        try {
          simson.send(JSON.stringify({ type: 'stop' }));
          simson.close(1000, 'Agent disconnected');
        } catch {
          // ignore
        }
      }
    };

    server.addEventListener('close', cleanup);
    server.addEventListener('error', cleanup);

    return new Response(null, {
      status: 101,
      webSocket: client,
    });
  }
}
