import { DurableObject, type DurableObjectState } from 'cloudflare:workers';
import { normalizePhone, phonesMatch } from '../whatsapp/phone-utils';

const INBOUND_MAX_DRIFT_SECONDS = 60;
export const INBOUND_DECISION_TIMEOUT_MS = 20_000;

// The outer SIP deadline is authoritative. Only use a bounded ring hint on
// an authenticated inbound socket. Keep time for the final ready/reject.
export function inboundDecisionMs(value: string | null) {
  if (!value || !/^(?:[5-9]|[1-3][0-9]|4[0-5])$/.test(value)) {
    return INBOUND_DECISION_TIMEOUT_MS;
  }
  return Number(value) * 1000;
}
const SIMSON_SUBPROTOCOL = 'simson.pcm.v1';
const UUID_RE =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

export interface IncomingCallLineEnv {
  SIMSON_MEDIA_SIGNING_KEY?: string;
  SIMSON_INBOUND_MEDIA_SIGNING_KEY?: string;
  ENCRYPTION_KEY?: string;
  NEXT_PUBLIC_SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
}

type SocketAttachment =
  | { role: 'listener'; userId: string; lineKey: string }
  | { role: 'simson'; sessionId: string; mediaRoute: string };

interface InboundCallSession {
  sessionId: string;
  mediaRoute: string;
  simsonWs: WebSocket;
  offers: Set<WebSocket>;
  fromNumber: string;
  winner: WebSocket | null;
  winnerUserId: string | null;
  done: boolean;
  expiresAt: number;
  timer: ReturnType<typeof setTimeout> | null;
  history: Promise<InboundLink | null>;
}

/** Contact/conversation resolved for an inbound caller, if any. */
interface InboundLink {
  contactId: string;
  conversationId: string | null;
  contactName: string | null;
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

export async function verifyInboundSimsonRequest(
  request: Request,
  env: IncomingCallLineEnv,
  nowSeconds = Math.floor(Date.now() / 1000)
): Promise<{
  ok: boolean;
  reason: string;
  mediaRoute: string | null;
  mediaSession: string | null;
  timestamp: number;
}> {
  const signingKey = (
    env.SIMSON_INBOUND_MEDIA_SIGNING_KEY ?? env.SIMSON_MEDIA_SIGNING_KEY
  )?.trim();
  const ts = request.headers.get('X-Simson-Timestamp');
  const app = request.headers.get('X-Simson-App');
  const route = request.headers.get('X-Simson-Media-Route');
  const session = request.headers.get('X-Simson-Media-Session');
  const run = request.headers.get('X-Simson-Run');
  const sig = request.headers.get('X-Simson-Signature');

  if (!signingKey) {
    return {
      ok: false,
      reason: 'missing_signing_key',
      mediaRoute: route,
      mediaSession: session,
      timestamp: 0,
    };
  }
  if (run) {
    return {
      ok: false,
      reason: 'unexpected_run_header',
      mediaRoute: route,
      mediaSession: session,
      timestamp: 0,
    };
  }
  if (!ts || !app || !route || !session || !sig) {
    return {
      ok: false,
      reason: 'missing_header',
      mediaRoute: route,
      mediaSession: session,
      timestamp: 0,
    };
  }
  if (!UUID_RE.test(session)) {
    return {
      ok: false,
      reason: 'invalid_session_uuid',
      mediaRoute: route,
      mediaSession: session,
      timestamp: 0,
    };
  }
  const tsNum = Number(ts);
  if (!Number.isInteger(tsNum)) {
    return {
      ok: false,
      reason: 'invalid_ts',
      mediaRoute: route,
      mediaSession: session,
      timestamp: 0,
    };
  }
  if (Math.abs(nowSeconds - tsNum) > INBOUND_MAX_DRIFT_SECONDS) {
    return {
      ok: false,
      reason: `ts_drift:${nowSeconds - tsNum}`,
      mediaRoute: route,
      mediaSession: session,
      timestamp: tsNum,
    };
  }
  if (!/^[a-f0-9]{64}$/.test(sig)) {
    return {
      ok: false,
      reason: 'invalid_sig_format',
      mediaRoute: route,
      mediaSession: session,
      timestamp: tsNum,
    };
  }

  const payload = `${ts}.${app}.${route}.${session}`;
  const decodedExpected = await hmacSha256Hex(
    base64UrlToBytes(signingKey),
    payload
  );
  if (constantTimeEqual(sig, decodedExpected)) {
    return {
      ok: true,
      reason: 'ok',
      mediaRoute: route,
      mediaSession: session,
      timestamp: tsNum,
    };
  }

  const rawExpected = await hmacSha256Hex(
    new TextEncoder().encode(signingKey),
    payload
  );
  if (constantTimeEqual(sig, rawExpected)) {
    return {
      ok: true,
      reason: 'ok_raw',
      mediaRoute: route,
      mediaSession: session,
      timestamp: tsNum,
    };
  }

  return {
    ok: false,
    reason: 'sig_mismatch',
    mediaRoute: route,
    mediaSession: session,
    timestamp: tsNum,
  };
}

export async function verifyListenerToken(
  lineKey: string,
  userId: string,
  token: string | null,
  env: IncomingCallLineEnv,
  nowSeconds = Math.floor(Date.now() / 1000)
): Promise<boolean> {
  const secret = env.SIMSON_MEDIA_SIGNING_KEY || env.ENCRYPTION_KEY;
  if (!secret || !token) return false;

  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [expStr, sig] = parts;
  const exp = Number(expStr);
  if (!Number.isInteger(exp) || !/^[a-f0-9]{64}$/.test(sig)) return false;
  if (nowSeconds > exp) return false;

  const expected = await hmacSha256Hex(
    new TextEncoder().encode(secret),
    `${lineKey}.${userId}.${exp}`
  );
  return constantTimeEqual(sig, expected);
}

function safeSendJson(ws: WebSocket, payload: Record<string, unknown>) {
  try {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  } catch {
    // ignore
  }
}

function safeClose(ws: WebSocket, code = 1000, reason = 'Closed') {
  try {
    if (
      ws.readyState === WebSocket.OPEN ||
      ws.readyState === WebSocket.CONNECTING
    ) {
      ws.close(code, reason);
    }
  } catch {
    // ignore
  }
}

export class IncomingCallLine extends DurableObject<IncomingCallLineEnv> {
  private sessions = new Map<string, InboundCallSession>();
  private listenerToSession = new Map<WebSocket, string>();
  private seenSessions = new Map<string, number>();

  constructor(ctx: DurableObjectState, env: IncomingCallLineEnv) {
    super(ctx, env);
    if (typeof WebSocketRequestResponsePair !== 'undefined') {
      this.ctx.setWebSocketAutoResponse(
        new WebSocketRequestResponsePair('ping', 'pong')
      );
    }
  }

  private getSupabaseHeaders() {
    const supabaseUrl = this.env.NEXT_PUBLIC_SUPABASE_URL;
    const serviceKey = this.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!supabaseUrl || !serviceKey) return null;
    return {
      supabaseUrl,
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        'Content-Type': 'application/json',
      },
    };
  }

  private async registerInboundCall(
    mediaRoute: string,
    sessionId: string,
    callerHint: string | null,
    initialState: 'ringing' | 'ended'
  ): Promise<InboundLink | null> {
    const sb = this.getSupabaseHeaders();
    if (!sb) return null;
    try {
      const cfg = await this.findInboundLine(sb, mediaRoute);
      if (!cfg) return null;

      const link = await this.resolveInboundLink(
        sb,
        cfg.accountId,
        cfg.lineId,
        callerHint
      );

      const nowIso = new Date().toISOString();
      await fetch(`${sb.supabaseUrl}/rest/v1/voice_calls`, {
        method: 'POST',
        headers: { ...sb.headers, Prefer: 'resolution=ignore-duplicates' },
        body: JSON.stringify({
          id: sessionId,
          account_id: cfg.accountId,
          [cfg.column]: cfg.lineId,
          contact_id: link?.contactId ?? null,
          conversation_id: link?.conversationId ?? null,
          direction: 'inbound',
          from_number: callerHint?.trim() || 'Unknown',
          to_number: cfg.number,
          media_source: `media:${mediaRoute}`,
          simson_media_route_id: mediaRoute,
          simson_media_session_id: sessionId,
          state: initialState,
          ended_at: initialState === 'ended' ? nowIso : null,
          updated_at: nowIso,
        }),
      });
      return link;
    } catch {
      // best-effort history
      return null;
    }
  }

  /** The WhatsApp line, or else the phone number, this media route serves. */
  private async findInboundLine(
    sb: NonNullable<ReturnType<IncomingCallLine['getSupabaseHeaders']>>,
    mediaRoute: string
  ) {
    const route = encodeURIComponent(mediaRoute);
    const first = async <T>(query: string) => {
      const res = await fetch(`${sb.supabaseUrl}/rest/v1/${query}&limit=1`, {
        headers: sb.headers,
      });
      return res.ok ? ((await res.json()) as T[])[0] : undefined;
    };

    const whatsapp = await first<{
      id: string;
      account_id: string;
      display_phone_number: string | null;
    }>(
      `whatsapp_config?select=id,account_id,display_phone_number&simson_inbound_media_route_id=eq.${route}`
    );
    if (whatsapp)
      return {
        column: 'whatsapp_config_id',
        lineId: whatsapp.id,
        accountId: whatsapp.account_id,
        number: whatsapp.display_phone_number?.trim() || 'WhatsApp',
      };

    const phone = await first<{
      id: string;
      account_id: string;
      number: string;
    }>(
      `phone_lines?select=id,account_id,number&inbound_media_route_id=eq.${route}`
    );
    return phone
      ? {
          column: 'phone_line_id',
          lineId: phone.id,
          accountId: phone.account_id,
          number: phone.number,
        }
      : null;
  }

  /**
   * Link an inbound call to the caller's contact + conversation so it can
   * surface in the inbox thread. Mirrors the webhook's contact matching:
   * SQL pre-filter on the last-8-digit phone_normalized suffix, then a
   * strict phonesMatch in JS. Unknown callers stay unlinked (nulls), and
   * a contact without any conversation links only the contact. All
   * best-effort — failures resolve to null rather than blocking the call.
   */
  private async resolveInboundLink(
    sb: NonNullable<ReturnType<IncomingCallLine['getSupabaseHeaders']>>,
    accountId: string,
    lineConfigId: string,
    callerHint: string | null
  ): Promise<InboundLink | null> {
    try {
      const normalized = normalizePhone(callerHint ?? '');
      if (!normalized) return null;
      const suffix =
        normalized.length >= 8 ? normalized.slice(-8) : normalized;

      const contactsRes = await fetch(
        `${sb.supabaseUrl}/rest/v1/contacts?select=id,phone,name&account_id=eq.${encodeURIComponent(accountId)}&phone_normalized=like.*${encodeURIComponent(suffix)}&limit=20`,
        { headers: sb.headers }
      );
      if (!contactsRes.ok) return null;
      const candidates = (await contactsRes.json()) as Array<{
        id: string;
        phone: string;
        name?: string | null;
      }>;

      const exact = candidates.find(
        (c) => normalizePhone(c.phone) === normalized
      );
      let contact = exact ?? null;
      if (!contact) {
        const fuzzy = candidates.filter((c) =>
          phonesMatch(c.phone, normalized)
        );
        if (fuzzy.length === 1) contact = fuzzy[0];
      }
      if (!contact) return null;

      const contactName = contact.name?.trim() || null;
      const convRes = await fetch(
        `${sb.supabaseUrl}/rest/v1/conversations?select=id,whatsapp_config_id,group_id,last_message_at,created_at&contact_id=eq.${encodeURIComponent(contact.id)}&account_id=eq.${encodeURIComponent(accountId)}&order=last_message_at.desc.nullslast,created_at.desc&limit=10`,
        { headers: sb.headers }
      );
      if (!convRes.ok)
        return { contactId: contact.id, conversationId: null, contactName };
      const conversations = (
        (await convRes.json()) as Array<{
          id: string;
          whatsapp_config_id: string | null;
          group_id: string | null;
        }>
      ).filter((c) => !c.group_id);

      const onLine =
        conversations.find((c) => c.whatsapp_config_id === lineConfigId) ??
        null;
      const conversationId = (onLine ?? conversations[0])?.id ?? null;
      return { contactId: contact.id, conversationId, contactName };
    } catch {
      return null;
    }
  }

  private async markInboundCallActive(sessionId: string, userId: string) {
    const sb = this.getSupabaseHeaders();
    if (!sb) return;
    try {
      const nowIso = new Date().toISOString();
      await fetch(
        `${sb.supabaseUrl}/rest/v1/voice_calls?id=eq.${encodeURIComponent(sessionId)}`,
        {
          method: 'PATCH',
          headers: sb.headers,
          body: JSON.stringify({
            state: 'active',
            answered_by_user_id: userId,
            answered_at: nowIso,
            updated_at: nowIso,
          }),
        }
      );
    } catch {
      // best-effort history
    }
  }

  private async markInboundCallEnded(sessionId: string) {
    const sb = this.getSupabaseHeaders();
    if (!sb) return;
    try {
      const nowIso = new Date().toISOString();
      await fetch(
        `${sb.supabaseUrl}/rest/v1/voice_calls?id=eq.${encodeURIComponent(sessionId)}&state=neq.ended`,
        {
          method: 'PATCH',
          headers: sb.headers,
          body: JSON.stringify({
            state: 'ended',
            ended_at: nowIso,
            updated_at: nowIso,
          }),
        }
      );
    } catch {
      // best-effort history
    }
  }

  private endSession(sessionId: string, reason: string) {
    const session = this.sessions.get(sessionId);
    if (!session || session.done) return;
    session.done = true;
    console.info('[inbound-call] ended', {sessionId, reason, answered: !!session.winner});
    if (session.timer) {
      clearTimeout(session.timer);
      session.timer = null;
    }
    this.sessions.delete(sessionId);

    for (const offeredWs of session.offers) {
      if (this.listenerToSession.get(offeredWs) === sessionId) {
        this.listenerToSession.delete(offeredWs);
      }
      safeSendJson(offeredWs, { type: 'ended', sessionId, reason });
      this.offerWaiting(offeredWs, session.mediaRoute);
    }
    session.offers.clear();

    if (session.winner) {
      if (this.listenerToSession.get(session.winner) === sessionId) {
        this.listenerToSession.delete(session.winner);
      }
      safeSendJson(session.winner, { type: 'ended', sessionId, reason });
    }

    if (session.simsonWs.readyState === WebSocket.OPEN) {
      safeSendJson(session.simsonWs, {
        type: session.winner ? 'stop' : 'reject',
      });
      safeClose(session.simsonWs, 1000, reason);
    }

    this.ctx.waitUntil(
      session.history.then(() => this.markInboundCallEnded(sessionId))
    );
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('Expected WebSocket upgrade', { status: 426 });
    }

    const url = new URL(request.url);
    if (url.pathname === '/ws/agent-listen') {
      return this.handleListenerUpgrade(request, url);
    }
    if (url.pathname === '/ws/simson-media') {
      return this.handleSimsonUpgrade(request);
    }
    return new Response('Not found', { status: 404 });
  }

  private async handleListenerUpgrade(
    request: Request,
    url: URL
  ): Promise<Response> {
    const lineKey = url.searchParams.get('lineKey');
    const userId = url.searchParams.get('userId');
    const token = url.searchParams.get('token');
    if (!lineKey || !userId || !token) {
      return new Response('Missing listener auth parameters', { status: 400 });
    }

    const valid = await verifyListenerToken(lineKey, userId, token, this.env);
    if (!valid) {
      return new Response('Unauthorized', { status: 401 });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server, ['listener']);
    server.serializeAttachment?.({
      role: 'listener',
      userId,
      lineKey,
    } satisfies SocketAttachment);
    safeSendJson(server, { type: 'listener_ready', lineKey });

    this.offerWaiting(server, lineKey);
    return new Response(null, { status: 101, webSocket: client });
  }

  private offerWaiting(server: WebSocket, lineKey: string) {
    if (server.readyState !== WebSocket.OPEN || this.listenerToSession.has(server)) return;
    for (const session of this.sessions.values()) {
      if (session.mediaRoute !== lineKey || session.done || session.winner ||
          session.expiresAt <= Date.now() || session.simsonWs.readyState !== WebSocket.OPEN) continue;
      session.offers.add(server);
      this.listenerToSession.set(server, session.sessionId);
      safeSendJson(server, { type: 'ringing', sessionId: session.sessionId,
        lineKey, fromNumber: session.fromNumber });
      break;
    }
  }

  private async handleSimsonUpgrade(request: Request): Promise<Response> {
    const protoHeader = request.headers.get('Sec-WebSocket-Protocol') || '';
    const offered = protoHeader.split(',').map((s) => s.trim());
    if (!offered.includes(SIMSON_SUBPROTOCOL)) {
      return new Response('Unsupported WebSocket subprotocol', { status: 400 });
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const check = await verifyInboundSimsonRequest(request, this.env, nowSec);
    if (!check.ok || !check.mediaRoute || !check.mediaSession) {
      return new Response(`Invalid Simson signature (${check.reason})`, {
        status: 401,
      });
    }

    for (const [id, exp] of this.seenSessions) {
      if (nowSec > exp) this.seenSessions.delete(id);
    }
    if (this.sessions.has(check.mediaSession) || this.seenSessions.has(check.mediaSession)) {
      return new Response('Replay detected', { status: 409 });
    }
    this.seenSessions.set(
      check.mediaSession,
      check.timestamp + INBOUND_MAX_DRIFT_SECONDS
    );

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    const sessionId = check.mediaSession;
    const mediaRoute = check.mediaRoute;

    this.ctx.acceptWebSocket(server, ['simson']);
    server.serializeAttachment?.({
      role: 'simson',
      sessionId,
      mediaRoute,
    } satisfies SocketAttachment);

    // Caller identity: the architecture doc records that Simson's media
    // bridge passes no caller metadata on this socket, but the bridge is
    // Architech's own infrastructure and may gain it under any of these
    // header names. Values land in voice_calls.from_number and drive the
    // contact/conversation linking in registerInboundCall.
    const callerHint =
      request.headers.get('X-Simson-From') ||
      request.headers.get('X-Simson-Caller') ||
      request.headers.get('X-Simson-From-Number') ||
      request.headers.get('X-Simson-Caller-Number') ||
      request.headers.get('X-Simson-Caller-Id') ||
      request.headers.get('X-Simson-Remote-Number') ||
      request.headers.get('X-Simson-Ani');

    const availableListeners = this.ctx
      .getWebSockets('listener')
      .filter(
        (ws) =>
          ws.readyState === WebSocket.OPEN && !this.listenerToSession.has(ws)
      );

    console.info('[inbound-call] offered', {sessionId, available: availableListeners.length});
    // Keep the offer alive during brief browser reconnects, within the original deadline.
    const timeoutMs = inboundDecisionMs(request.headers.get('X-Simson-Ring-Seconds'));
    const session: InboundCallSession = {
      expiresAt: Date.now() + timeoutMs,
      sessionId,
      mediaRoute,
      simsonWs: server,
      history: this.registerInboundCall(
        mediaRoute,
        sessionId,
        callerHint,
        'ringing'
      ),
      offers: new Set(availableListeners),
      fromNumber: callerHint?.trim() || "Unknown",
      winner: null,
      winnerUserId: null,
      done: false,
      timer: setTimeout(() => {
        if (this.sessions.get(sessionId) === session && !session.winner) {
          this.endSession(sessionId, 'timeout');
        }
      }, timeoutMs),
    };
    this.sessions.set(sessionId, session);

    for (const listenerWs of availableListeners) {
      this.listenerToSession.set(listenerWs, sessionId);
      safeSendJson(listenerWs, {
        type: 'ringing',
        sessionId,
        lineKey: mediaRoute,
        fromNumber: callerHint?.trim() || 'Unknown',
      });
    }

    this.ctx.waitUntil(session.history);

    // The caller lookup is async — the ring above goes out immediately so
    // the browser shows the number without delay. Once the contact is
    // resolved, tell whoever is still ringing (or the winner, if the agent
    // already answered) the contact's name so the call card can show it.
    this.ctx.waitUntil(
      session.history.then((link) => {
        const contactName = link?.contactName?.trim();
        if (!contactName) return;
        const live = this.sessions.get(sessionId);
        if (!live || live.done) return;
        const targets = live.winner ? [live.winner] : [...live.offers];
        for (const target of targets) {
          safeSendJson(target, { type: 'caller_contact', sessionId, contactName });
        }
      })
    );

    return new Response(null, {
      status: 101,
      webSocket: client,
      headers: { 'Sec-WebSocket-Protocol': SIMSON_SUBPROTOCOL },
    });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    const attachment = ws.deserializeAttachment?.() as
      SocketAttachment | null | undefined;
    if (!attachment) return;

    if (attachment.role === 'simson') {
      if (typeof message === 'string' || message.byteLength !== 320) return;
      const session = this.sessions.get(attachment.sessionId);
      if (session?.simsonWs === ws && session.winner?.readyState === WebSocket.OPEN) {
        try {
          session.winner.send(message);
        } catch {
          // ignore
        }
      }
      return;
    }

    const sessionId = this.listenerToSession.get(ws);
    if (!sessionId) return;
    const session = this.sessions.get(sessionId);
    if (!session || session.done) return;

    if (typeof message !== 'string') {
      if (
        message.byteLength === 320 &&
        session.winner === ws &&
        session.simsonWs.readyState === WebSocket.OPEN
      ) {
        try {
          session.simsonWs.send(message);
        } catch {
          // ignore
        }
      }
      return;
    }

    let msg: { type?: string; sessionId?: string };
    try {
      msg = JSON.parse(message) as { type?: string; sessionId?: string };
    } catch {
      return;
    }
    if (msg.sessionId && msg.sessionId !== sessionId) return;

    if (msg.type === 'decline') {
      if (session.winner === ws) {
        this.endSession(sessionId, 'agent_hangup');
        return;
      }
      session.offers.delete(ws);
      this.listenerToSession.delete(ws);
      safeSendJson(ws, { type: 'ended', sessionId, reason: 'declined' });
      if (!session.winner && session.offers.size === 0) {
        this.endSession(sessionId, 'all_declined');
      }
      return;
    }

    if (msg.type === 'hangup') {
      if (session.winner === ws) {
        this.endSession(sessionId, 'agent_hangup');
      }
      return;
    }

    if (msg.type === 'answer') {
      if (
        session.winner ||
        !session.offers.has(ws) ||
        session.simsonWs.readyState !== WebSocket.OPEN
      ) {
        return;
      }
      if (Date.now() >= session.expiresAt) {
        this.endSession(sessionId, 'timeout');
        return;
      }
      session.winner = ws;
      session.winnerUserId = attachment.userId;
      if (session.timer) {
        clearTimeout(session.timer);
        session.timer = null;
      }

      for (const otherWs of session.offers) {
        if (otherWs !== ws) {
          if (this.listenerToSession.get(otherWs) === sessionId) {
            this.listenerToSession.delete(otherWs);
          }
          safeSendJson(otherWs, { type: 'answered_elsewhere', sessionId });
          this.offerWaiting(otherWs, session.mediaRoute);
        }
      }
      session.offers.clear();

      safeSendJson(session.simsonWs, { type: 'ready' });
      safeSendJson(ws, { type: 'connected', sessionId });
      session.history = session.history.then(async (link) => {
        await this.markInboundCallActive(sessionId, attachment.userId);
        return link;
      });
      this.ctx.waitUntil(session.history);
    }
  }

  async webSocketClose(ws: WebSocket) {
    this.handleDisconnect(ws);
  }

  async webSocketError(ws: WebSocket) {
    this.handleDisconnect(ws);
  }

  private handleDisconnect(ws: WebSocket) {
    const attachment = ws.deserializeAttachment?.() as
      SocketAttachment | null | undefined;
    if (!attachment) return;

    if (attachment.role === 'simson') {
      if (this.sessions.get(attachment.sessionId)?.simsonWs === ws) {
        this.endSession(attachment.sessionId, 'simson_closed');
      }
      return;
    }

    const sessionId = this.listenerToSession.get(ws);
    this.listenerToSession.delete(ws);
    if (!sessionId) return;
    const session = this.sessions.get(sessionId);
    if (!session || session.done) return;

    session.offers.delete(ws);
    if (session.winner === ws) {
      this.endSession(sessionId, 'agent_disconnected');

    }
  }
}
