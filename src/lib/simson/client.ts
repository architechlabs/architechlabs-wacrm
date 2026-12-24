const DEFAULT_SIMSON_BASE_URL = 'https://api-simson.architechlabs.in';

export interface SimsonSenderSource {
  route_id: string;
  extension: string;
  phone_source: string;
  media_source?: string;
}

export interface SimsonWhatsAppSender {
  inbound_media_route_id?: string;
  phone_number_id?: string;
  business_id?: string;
  from: string;
  route_ids: string[];
  requires_route: boolean;
  sources?: SimsonSenderSource[];
}

export interface SimsonCapacity {
  reserved: number;
  limit: number | null;
}

export type SimsonFailureCode =
  | 'call_rejected'
  | 'line_busy'
  | 'no_answer'
  | 'line_unavailable'
  | 'destination_not_connected'
  | 'submission_uncertain'
  | 'whatsapp_permission_required'
  | 'whatsapp_payment_issue';

export interface SimsonRun {
  id: string;
  route_id: string;
  call_id: string;
  state: string;
  /** "media:<id>" when the run's audio comes from a browser audio route. */
  source?: string;
  destination?: string;
  failure_code?: SimsonFailureCode;
  answered_at?: string;
  created_at: string;
}

export class SimsonApiError extends Error {
  status: number;
  code: string;
  requestId?: string;
  retryAfter?: number;

  constructor(
    message: string,
    opts: {
      status: number;
      code: string;
      requestId?: string;
      retryAfter?: number;
    }
  ) {
    super(message);
    this.name = 'SimsonApiError';
    this.status = opts.status;
    this.code = opts.code;
    this.requestId = opts.requestId;
    this.retryAfter = opts.retryAfter;
  }
}

function getBaseUrl(): string {
  return (process.env.SIMSON_API_BASE_URL || DEFAULT_SIMSON_BASE_URL).replace(
    /\/+$/,
    ''
  );
}

function getToken(): string {
  const token = process.env.SIMSON_API_TOKEN?.trim();
  if (!token) {
    throw new SimsonApiError('SIMSON_API_TOKEN is not configured', {
      status: 503,
      code: 'simson_not_configured',
    });
  }
  return token;
}

export function toE164(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (!digits || digits.length > 15 || digits.startsWith('0')) {
    throw new SimsonApiError(`Invalid E.164 phone number: ${raw}`, {
      status: 400,
      code: 'invalid_phone_number',
    });
  }
  return `+${digits}`;
}

// WhatsApp contacts may store a national mobile number. Never reinterpret
// an explicit international address or guess a country on another line.
export function callDestination(raw: string, sender: string): string {
  const value = raw.trim().replace(/[ ().-]/g, '');
  if (!/^\+?[0-9]+$/.test(value)) {
    throw new SimsonApiError('Enter a phone number with its country code.', {
      status: 400, code: 'invalid_phone_number',
    });
  }
  if (value.startsWith('00')) return toE164(value.slice(2));
  if (/^\+91[0-9]{10}$/.test(toE164(sender)) && /^0?[6-9][0-9]{9}$/.test(value))
    return '+91' + value.slice(-10);
  return toE164(value);
}

export async function simsonFetch<T>(
  path: string,
  init: RequestInit = {}
): Promise<T> {
  const url = `${getBaseUrl()}${path}`;
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${getToken()}`);
  headers.set('Accept', 'application/json');

  // A dropped response can hide an accepted call. Replay only with the
  // original Simson idempotency key, never mint a second run.
  const dispatch =
    init.method === 'POST' &&
    headers.has('Idempotency-Key') &&
    path.endsWith('/calls');
  const request = () =>
    fetch(url, {
      ...init,
      headers,
      cache: 'no-store',
      // workerd rejects redirect: 'error' before issuing a request.
      redirect: 'manual',
      signal: AbortSignal.timeout(path.endsWith('/lines/sync') ? 13000 : 6500),
    });
  let replayed = false;
  async function requestOnceMore() {
    replayed = true;
    await new Promise(resolve => setTimeout(resolve, 180));
    return request();
  }
  let response: Response;
  try {
    const recoverable = dispatch || path.endsWith('/senders');
    try {
      response = await request();
      if (recoverable && [502, 503, 504].includes(response.status) &&
          !response.headers.has('Retry-After')) {
        void response.body?.cancel().catch(() => {});
        response = await requestOnceMore();
      }
    } catch (err) {
      if (!recoverable || replayed) throw err;
      response = await requestOnceMore();
    }
  } catch (error) {
    const timeout =
      error instanceof Error &&
      ['TimeoutError', 'AbortError'].includes(error.name);
    console.warn('[simson] transport failure', {
      method: init.method,
      timeout,
      operation: dispatch
        ? 'dispatch'
        : path.endsWith('/senders')
          ? 'senders'
          : 'call',
    });
    throw new SimsonApiError(
      dispatch
        ? 'Call status unknown. Check call activity before retrying.'
        : timeout
          ? 'The calling service timed out. Please retry.'
          : 'Could not reach the calling service. Check the API connection.',
      {
        status: 503,
        code: dispatch ? 'submission_uncertain' : 'service_unavailable',
      }
    );
  }
  if (response.status >= 300 && response.status < 400) {
    throw new SimsonApiError(
      'The calling API redirected the request. Check the Simson API base URL.',
      {
        status: 502,
        code: 'unexpected_redirect',
      }
    );
  }
  const text = await response.text();
  let parsed: Record<string, unknown> = {};
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      parsed = {};
    }
  }

  if (!response.ok) {
    const code =
      typeof parsed.code === 'string' ? parsed.code : `http_${response.status}`;
    if (dispatch && response.status >= 500) {
      throw new SimsonApiError('Checking whether the call started. Please wait before dialing again.', {
        status: 503, code: 'submission_uncertain',
      });
    }
    const hints: Record<string, string> = {
      unavailable: 'Calling is temporarily unavailable. Try again shortly.',
      destination_not_allowed:
        'Check the contact country code and whether this line allows the destination.',
      source_busy:
        'Another call is using this browser audio route. Wait for it to finish or ask an administrator for another source.',
      gateway_busy:
        'All channels for this WhatsApp number are in use. Try again when a call ends.',
      app_limit_reached: 'The calling app is at its concurrent call limit.',
      route_cooldown:
        'This line is temporarily cooling down. Wait before trying again.',
      cleanup_pending:
        'The previous call is still ending. Wait a moment before redialing.',
    };
    const message =
      hints[code] ||
      (typeof parsed.message === 'string' && parsed.message
        ? parsed.message
        : `Simson API error (${code})`);
    const requestId =
      typeof parsed.request_id === 'string' ? parsed.request_id : undefined;
    const retryAfterRaw = response.headers.get('Retry-After');
    const retryAfter = retryAfterRaw
      ? Number.parseInt(retryAfterRaw, 10)
      : undefined;

    throw new SimsonApiError(message, {
      status: response.status,
      code,
      requestId,
      retryAfter: Number.isFinite(retryAfter) ? retryAfter : undefined,
    });
  }

  if (
    dispatch &&
    (parsed.id !== headers.get('Idempotency-Key') ||
      typeof parsed.state !== 'string')
  ) {
    throw new SimsonApiError('Call submission could not be confirmed.', {
      status: 503,
      code: 'submission_uncertain',
    });
  }
  return parsed as T;
}

export async function listWhatsAppSenders(): Promise<SimsonWhatsAppSender[]> {
  const res = await simsonFetch<{ items?: SimsonWhatsAppSender[] }>(
    '/v1/developer/whatsapp/senders',
    { method: 'GET' }
  );
  return Array.isArray(res.items) ? res.items : [];
}

export async function getCapacity(): Promise<SimsonCapacity> {
  return simsonFetch<SimsonCapacity>('/v1/developer/capacity', {
    method: 'GET',
  });
}

export async function resolveMediaSourceForNumber(
  fromNumber: string,
  mediaSource?: string,
  identity?: { phone: string; business: string }
): Promise<{ from: string; mediaSource: string; routeId: string }> {
  return selectMediaSource(await listWhatsAppSenders(), fromNumber, mediaSource, identity);
}

export function selectMediaSource(
  senders: SimsonWhatsAppSender[],
  fromNumber: string,
  mediaSource?: string,
  identity?: { phone: string; business: string }
) {
  const normalizedFrom = toE164(fromNumber);
  const sender = senders.find((s) => s.from === normalizedFrom);
  if (!sender) {
    throw new SimsonApiError(
      `Calling is not active on ${normalizedFrom}. Open Settings â†’ WhatsApp â†’ Sync numbers to check voice readiness. No other number was used.`,
      { status: 403, code: 'from_not_allowed' }
    );
  }
  if (identity && ((sender.phone_number_id && sender.phone_number_id !== identity.phone) ||
      (sender.business_id && sender.business_id !== identity.business) ||
      (process.env.SIMSON_LINE_SYNC === 'yes' && (!sender.phone_number_id || !sender.business_id)))) {
    throw new SimsonApiError('WhatsApp account or phone changed. Sync numbers in Settings before calling.', {
      status: 409, code: 'line_identity_mismatch',
    });
  }
  const candidates = sender.sources?.filter(
    (src) =>
      typeof src.media_source === 'string' &&
      src.media_source.startsWith('media:') &&
      (!mediaSource || src.media_source === mediaSource)
  );
  if (new Set(candidates?.map((s) => s.media_source)).size > 1) {
    throw new SimsonApiError(
      'Multiple browser audio routes are approved for this line. Ask an administrator to pin a browser audio route for this CRM line.',
      { status: 409, code: 'ambiguous_media_source' }
    );
  }
  const mediaEntry = candidates?.[0];
  if (!mediaEntry?.media_source) {
    throw new SimsonApiError(
      `WhatsApp number ${normalizedFrom} has no outbound browser audio route configured in Simson`,
      { status: 403, code: 'media_source_unavailable' }
    );
  }
  return {
    from: normalizedFrom,
    mediaSource: mediaEntry.media_source,
    routeId: mediaEntry.route_id,
  };
}

export async function startWhatsAppCall(params: {
  runId: string;
  from: string;
  to: string;
  mediaSource: string;
}): Promise<SimsonRun> {
  return simsonFetch<SimsonRun>('/v1/developer/whatsapp/calls', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': params.runId,
    },
    body: JSON.stringify({
      from: toE164(params.from),
      to: toE164(params.to),
      source: params.mediaSource,
    }),
  });
}

export async function getWhatsAppCall(runId: string): Promise<SimsonRun> {
  return simsonFetch<SimsonRun>(
    `/v1/developer/whatsapp/calls/${encodeURIComponent(runId)}`,
    { method: 'GET' }
  );
}

export async function endWhatsAppCall(runId: string): Promise<SimsonRun> {
  return simsonFetch<SimsonRun>(
    `/v1/developer/whatsapp/calls/${encodeURIComponent(runId)}`,
    { method: 'DELETE' }
  );
}


// Only send a customer grant to the trusted production origin. No redirects.
export function syncVoiceLine(business: string, phone: string, token: string) {
  if (getBaseUrl() !== DEFAULT_SIMSON_BASE_URL || process.env.SIMSON_LINE_SYNC !== 'yes')
    throw new Error('Voice sync disabled');
  return simsonFetch<{ phone_number_id: string; from: string; status: string; inbound_media_route_id?: string }>(
    '/v1/developer/whatsapp/lines/sync', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ business_id: business, phone_number_id: phone, access_token: token, activate_sip: true }),
    });
}
