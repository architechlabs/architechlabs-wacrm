import crypto from 'node:crypto';

/**
 * Verify the HMAC-SHA256 signature Meta attaches to Instagram webhook POSTs.
 * Uses INSTAGRAM_APP_SECRET if set, falling back to META_APP_SECRET.
 * Fails closed if neither secret is configured.
 */
export function verifyInstagramWebhookSignature(
  rawBody: string,
  signatureHeader: string | null
): boolean {
  const secret =
    process.env.INSTAGRAM_APP_SECRET || process.env.META_APP_SECRET;
  if (!secret) {
    console.error(
      '[instagram-webhook] Neither INSTAGRAM_APP_SECRET nor META_APP_SECRET is set — rejecting request.'
    );
    return false;
  }

  if (!signatureHeader || !signatureHeader.startsWith('sha256=')) {
    return false;
  }

  const expected =
    'sha256=' +
    crypto.createHmac('sha256', secret).update(rawBody).digest('hex');

  const a = Buffer.from(signatureHeader);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
