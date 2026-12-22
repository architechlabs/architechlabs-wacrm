import crypto from 'node:crypto';

export const GOOGLE_DRIVE_OAUTH_STATE_COOKIE = 'gd_oauth_state';

export interface GoogleDriveOAuthState {
  accountId: string;
  userId: string;
  nonce: string;
  ts: number;
}

function stateSecret(): string | null {
  return (
    process.env.GOOGLE_DRIVE_CLIENT_SECRET ||
    process.env.ENCRYPTION_KEY ||
    null
  );
}

export function signGoogleDriveState(payload: GoogleDriveOAuthState): string {
  const secret = stateSecret();
  if (!secret) {
    throw new Error('Missing server secret for OAuth state signing');
  }
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', secret)
    .update(payloadB64)
    .digest('base64url');
  return `${payloadB64}.${sig}`;
}

export function verifyGoogleDriveState(
  cookieValue: string
): GoogleDriveOAuthState | null {
  const secret = stateSecret();
  if (!secret) return null;
  const parts = cookieValue.split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sig] = parts;
  const expected = crypto
    .createHmac('sha256', secret)
    .update(payloadB64)
    .digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(
      Buffer.from(payloadB64, 'base64url').toString('utf8')
    ) as GoogleDriveOAuthState;
    if (Date.now() - parsed.ts > 10 * 60 * 1000) return null;
    return parsed;
  } catch {
    return null;
  }
}
