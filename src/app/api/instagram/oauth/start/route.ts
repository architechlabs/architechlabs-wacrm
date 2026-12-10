import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { requirePermission, toErrorResponse } from '@/lib/auth/account';
import { buildInstagramAuthUrl } from '@/lib/instagram/api';

export const INSTAGRAM_OAUTH_STATE_COOKIE = 'ig_oauth_state';

function signStatePayload(payload: string): string {
  const secret =
    process.env.INSTAGRAM_APP_SECRET ||
    process.env.META_APP_SECRET ||
    process.env.ENCRYPTION_KEY;
  if (!secret) {
    throw new Error('Missing server secret for OAuth state signing');
  }
  const sig = crypto
    .createHmac('sha256', secret)
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

export async function GET(request: Request) {
  try {
    const { accountId, userId } = await requirePermission('instagram.manage');

    const origin = new URL(request.url).origin;
    const redirectUri = `${origin}/api/instagram/oauth/callback`;

    const nonce = crypto.randomBytes(16).toString('base64url');
    const rawPayload = Buffer.from(
      JSON.stringify({
        accountId,
        userId,
        nonce,
        ts: Date.now(),
      })
    ).toString('base64url');

    const signedState = signStatePayload(rawPayload);
    const authUrl = buildInstagramAuthUrl({
      redirectUri,
      state: nonce,
    });

    const response = NextResponse.redirect(authUrl);
    response.cookies.set(INSTAGRAM_OAUTH_STATE_COOKIE, signedState, {
      httpOnly: true,
      sameSite: 'lax',
      secure: origin.startsWith('https://'),
      path: '/api/instagram/oauth',
      maxAge: 600,
    });
    return response;
  } catch (err) {
    return toErrorResponse(err);
  }
}
