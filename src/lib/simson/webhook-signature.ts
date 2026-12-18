import crypto from 'node:crypto';

const MAX_TIMESTAMP_DRIFT_SECONDS = 300;

function timingSafeHexEqual(aHex: string, bHex: string): boolean {
  if (aHex.length !== bHex.length) return false;
  const a = Buffer.from(aHex, 'utf8');
  const b = Buffer.from(bHex, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function decodeBase64UrlKey(key: string): Buffer {
  return Buffer.from(key.trim(), 'base64url');
}

function verifyDualKeyHmac(
  signingKey: string,
  payload: Buffer | string,
  signatureHeader: string,
): boolean {
  const trimmed = signingKey.trim();
  const decodedExpected = crypto
    .createHmac('sha256', decodeBase64UrlKey(trimmed))
    .update(payload)
    .digest('hex');
  if (timingSafeHexEqual(signatureHeader, decodedExpected)) {
    return true;
  }
  const rawExpected = crypto
    .createHmac('sha256', Buffer.from(trimmed, 'utf8'))
    .update(payload)
    .digest('hex');
  return timingSafeHexEqual(signatureHeader, rawExpected);
}

/**
 * Verify Simson webhook HMAC-SHA256 signature.
 *
 * Signature is lowercase hex HMAC-SHA256 over `${timestamp}.${rawBody}`
 * keyed with `SIMSON_WEBHOOK_SIGNING_KEY` (decoded base64url or raw UTF-8 bytes).
 */
export function verifySimsonWebhookSignature(
  rawBody: string | Buffer,
  timestampHeader: string | null,
  signatureHeader: string | null,
  options?: { signingKey?: string; nowSeconds?: number },
): boolean {
  const signingKey = options?.signingKey ?? process.env.SIMSON_WEBHOOK_SIGNING_KEY;
  if (!signingKey || !timestampHeader || !signatureHeader) return false;

  const ts = Number(timestampHeader);
  if (!Number.isInteger(ts)) return false;

  const nowSeconds = options?.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(nowSeconds - ts) > MAX_TIMESTAMP_DRIFT_SECONDS) return false;

  if (!/^[a-f0-9]{64}$/.test(signatureHeader)) return false;

  const bodyBuf = typeof rawBody === 'string' ? Buffer.from(rawBody, 'utf8') : rawBody;
  const payload = Buffer.concat([Buffer.from(`${timestampHeader}.`, 'utf8'), bodyBuf]);
  return verifyDualKeyHmac(signingKey, payload, signatureHeader);
}

/**
 * Verify Simson WebSocket media upgrade signature.
 *
 * Payload: `${Timestamp}.${App}.${Media-Route}.${Media-Session}.${Run}`
 * keyed with `SIMSON_MEDIA_SIGNING_KEY` (decoded base64url or raw UTF-8 bytes).
 */
export function verifySimsonMediaSignature(
  headers: {
    timestamp: string | null;
    app: string | null;
    mediaRoute: string | null;
    mediaSession: string | null;
    run: string | null;
    signature: string | null;
  },
  options?: { signingKey?: string; nowSeconds?: number },
): boolean {
  const signingKey = options?.signingKey ?? process.env.SIMSON_MEDIA_SIGNING_KEY;
  if (
    !signingKey ||
    !headers.timestamp ||
    !headers.app ||
    !headers.mediaRoute ||
    !headers.mediaSession ||
    !headers.run ||
    !headers.signature
  ) {
    return false;
  }

  const ts = Number(headers.timestamp);
  if (!Number.isInteger(ts)) return false;

  const nowSeconds = options?.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(nowSeconds - ts) > MAX_TIMESTAMP_DRIFT_SECONDS) return false;

  if (!/^[a-f0-9]{64}$/.test(headers.signature)) return false;

  const payload = [
    headers.timestamp,
    headers.app,
    headers.mediaRoute,
    headers.mediaSession,
    headers.run,
  ].join('.');
  return verifyDualKeyHmac(signingKey, payload, headers.signature);
}

/**
 * Verify Simson inbound `#stream` WebSocket media upgrade signature.
 *
 * Payload: `${Timestamp}.${App}.${Media-Route}.${Media-Session}`
 * Clock skew: <= 60 seconds per Simson `#stream` spec.
 */
export function verifySimsonInboundMediaSignature(
  headers: {
    timestamp: string | null;
    app: string | null;
    mediaRoute: string | null;
    mediaSession: string | null;
    signature: string | null;
  },
  options?: { signingKey?: string; nowSeconds?: number },
): boolean {
  const signingKey = options?.signingKey ?? process.env.SIMSON_MEDIA_SIGNING_KEY;
  if (
    !signingKey ||
    !headers.timestamp ||
    !headers.app ||
    !headers.mediaRoute ||
    !headers.mediaSession ||
    !headers.signature
  ) {
    return false;
  }

  const ts = Number(headers.timestamp);
  if (!Number.isInteger(ts)) return false;

  const nowSeconds = options?.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(nowSeconds - ts) > 60) return false;

  if (!/^[a-f0-9]{64}$/.test(headers.signature)) return false;

  const payload = [
    headers.timestamp,
    headers.app,
    headers.mediaRoute,
    headers.mediaSession,
  ].join('.');
  return verifyDualKeyHmac(signingKey, payload, headers.signature);
}

/**
 * Sign a short-lived token for the agent browser to connect to `/ws/agent-call`.
 * Format: `${expSeconds}.${hexHmac}` over `${runId}.${userId}.${expSeconds}`.
 */
export function createAgentCallWsToken(
  runId: string,
  userId: string,
  options?: { secret?: string; ttlSeconds?: number; nowSeconds?: number },
): string {
  const secret = options?.secret ?? process.env.SIMSON_MEDIA_SIGNING_KEY ?? process.env.ENCRYPTION_KEY;
  if (!secret) {
    throw new Error('Missing SIMSON_MEDIA_SIGNING_KEY (or ENCRYPTION_KEY) for call WS token');
  }
  const nowSeconds = options?.nowSeconds ?? Math.floor(Date.now() / 1000);
  const exp = nowSeconds + (options?.ttlSeconds ?? 300);
  const sig = crypto
    .createHmac('sha256', secret)
    .update(`${runId}.${userId}.${exp}`)
    .digest('hex');
  return `${exp}.${sig}`;
}

export function verifyAgentCallWsToken(
  runId: string,
  userId: string,
  token: string | null,
  options?: { secret?: string; nowSeconds?: number },
): boolean {
  const secret = options?.secret ?? process.env.SIMSON_MEDIA_SIGNING_KEY ?? process.env.ENCRYPTION_KEY;
  if (!secret || !token) return false;

  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [expStr, sig] = parts;
  const exp = Number(expStr);
  if (!Number.isInteger(exp) || !/^[a-f0-9]{64}$/.test(sig)) return false;

  const nowSeconds = options?.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (nowSeconds > exp) return false;

  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${runId}.${userId}.${exp}`)
    .digest('hex');
  return timingSafeHexEqual(sig, expected);
}
