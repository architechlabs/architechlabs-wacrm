import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { requirePermission, toErrorResponse } from '@/lib/auth/account';
import {
  buildDriveAuthUrl,
  googleDriveCredentials,
} from '@/lib/recordings/google-drive';
import {
  GOOGLE_DRIVE_OAUTH_STATE_COOKIE,
  signGoogleDriveState,
} from '@/lib/recordings/google-drive-state';

export async function GET(request: Request) {
  try {
    const { accountId, userId } = await requirePermission('settings.manage');
    if (!googleDriveCredentials()) {
      return NextResponse.json(
        { error: 'Google Drive is not configured' },
        { status: 503 }
      );
    }
    const origin = new URL(request.url).origin;
    const redirectUri = `${origin}/api/integrations/google-drive/callback`;
    const nonce = crypto.randomBytes(16).toString('base64url');
    const signedState = signGoogleDriveState({
      accountId,
      userId,
      nonce,
      ts: Date.now(),
    });
    const authUrl = buildDriveAuthUrl({ redirectUri, state: nonce });

    const response = NextResponse.redirect(authUrl);
    response.cookies.set(GOOGLE_DRIVE_OAUTH_STATE_COOKIE, signedState, {
      httpOnly: true,
      sameSite: 'lax',
      secure: origin.startsWith('https://'),
      path: '/api/integrations/google-drive',
      maxAge: 600,
    });
    return response;
  } catch (err) {
    return toErrorResponse(err);
  }
}
