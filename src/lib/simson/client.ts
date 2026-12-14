const DEFAULT_SIMSON_BASE_URL = 'https://api-simson.architechlabs.in';

export interface SimsonSenderSource {
  route_id: string;
  extension: string;
  phone_source: string;
  media_source?: string;
}

export interface SimsonWhatsAppSender {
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
  | 'submission_uncertain';

export interface SimsonRun {
  id: string;
  route_id: string;
  call_id: string;
  state: string;
  destination?: string;
  failure_code?: SimsonFailureCode;
  created_at: string;
}

export class SimsonApiError extends Error {
  status: number;
  code: string;
  requestId?: string;
  retryAfter?: number;

  constructor(
    message: string,
    opts: { status: number; code: string; requestId?: string; retryAfter?: number },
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
  return (process.env.SIMSON_API_BASE_URL || DEFAULT_SIMSON_BASE_URL).replace(/\/+$/, '');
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

async function simsonFetch<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const url = `${getBaseUrl()}${path}`;
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${getToken()}`);
  headers.set('Accept', 'application/json');

  const response = await fetch(url, { ...init, headers });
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
    const code = typeof parsed.code === 'string' ? parsed.code : `http_${response.status}`;
    const message =
      typeof parsed.message === 'string'
        ? parsed.message
        : `Simson API error (${code})`;
    const requestId =
      typeof parsed.request_id === 'string' ? parsed.request_id : undefined;
    const retryAfterRaw = response.headers.get('Retry-After');
    const retryAfter = retryAfterRaw ? Number.parseInt(retryAfterRaw, 10) : undefined;

    throw new SimsonApiError(message, {
      status: response.status,
      code,
      requestId,
      retryAfter: Number.isFinite(retryAfter) ? retryAfter : undefined,
    });
  }

  return parsed as T;
}

export async function listWhatsAppSenders(): Promise<SimsonWhatsAppSender[]> {
  const res = await simsonFetch<{ items?: SimsonWhatsAppSender[] }>(
    '/v1/developer/whatsapp/senders',
    { method: 'GET' },
  );
  return Array.isArray(res.items) ? res.items : [];
}

export async function getCapacity(): Promise<SimsonCapacity> {
  return simsonFetch<SimsonCapacity>('/v1/developer/capacity', { method: 'GET' });
}

export async function resolveMediaSourceForNumber(
  fromNumber: string,
): Promise<{ from: string; mediaSource: string; routeId: string }> {
  const normalizedFrom = toE164(fromNumber);
  const senders = await listWhatsAppSenders();
  const sender = senders.find((s) => s.from === normalizedFrom);
  if (!sender) {
    throw new SimsonApiError(
      `WhatsApp number ${normalizedFrom} is not an approved Simson sender`,
      { status: 403, code: 'from_not_allowed' },
    );
  }
  const mediaEntry = sender.sources?.find(
    (src) => typeof src.media_source === 'string' && src.media_source.startsWith('media:'),
  );
  if (!mediaEntry?.media_source) {
    throw new SimsonApiError(
      `WhatsApp number ${normalizedFrom} has no outbound browser audio route configured in Simson`,
      { status: 403, code: 'media_source_unavailable' },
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
    { method: 'GET' },
  );
}

export async function endWhatsAppCall(runId: string): Promise<SimsonRun> {
  return simsonFetch<SimsonRun>(
    `/v1/developer/whatsapp/calls/${encodeURIComponent(runId)}`,
    { method: 'DELETE' },
  );
}
