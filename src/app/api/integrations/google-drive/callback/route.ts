import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import {
  encryptDriveTokens,
  ensureDriveFolder,
  exchangeDriveCode,
  fetchGoogleAccountEmail,
  googleDriveCredentials,
} from '@/lib/recordings/google-drive';
import {
  GOOGLE_DRIVE_OAUTH_STATE_COOKIE,
  verifyGoogleDriveState,
} from '@/lib/recordings/google-drive-state';

function redirectToSettings(
  origin: string,
  params: Record<string, string>
): NextResponse {
  const url = new URL('/settings', origin);
  url.searchParams.set('tab', 'recording-storage');
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  const response = NextResponse.redirect(url);
  response.cookies.delete(GOOGLE_DRIVE_OAUTH_STATE_COOKIE);
  return response;
}

export async function GET(request: Request) {
  const reqUrl = new URL(request.url);
  const origin = reqUrl.origin;

  const oauthError = reqUrl.searchParams.get('error');
  if (oauthError) {
    return redirectToSettings(origin, {
      googleDrive: 'error',
      googleDriveError:
        reqUrl.searchParams.get('error_description') ||
        'Google authorization was cancelled',
    });
  }

  const code = reqUrl.searchParams.get('code')?.trim();
  const stateParam = reqUrl.searchParams.get('state')?.trim();
  if (!code || !stateParam) {
    return redirectToSettings(origin, {
      googleDrive: 'error',
      googleDriveError: 'Missing OAuth code or state parameter',
    });
  }

  const cookieStore = await cookies();
  const stateCookie = cookieStore.get(GOOGLE_DRIVE_OAUTH_STATE_COOKIE)?.value;
  if (!stateCookie) {
    return redirectToSettings(origin, {
      googleDrive: 'error',
      googleDriveError: 'OAuth session expired. Please try connecting again.',
    });
  }
  const state = verifyGoogleDriveState(stateCookie);
  if (!state || state.nonce !== stateParam) {
    return redirectToSettings(origin, {
      googleDrive: 'error',
      googleDriveError: 'Invalid OAuth state. Please try connecting again.',
    });
  }

  try {
    if (!googleDriveCredentials()) {
      throw new Error('Google Drive is not configured');
    }
    const redirectUri = `${origin}/api/integrations/google-drive/callback`;
    const tokens = await exchangeDriveCode({ code, redirectUri });
    const email = await fetchGoogleAccountEmail(tokens.accessToken);
    const folder = await ensureDriveFolder(tokens.accessToken);

    const admin = supabaseAdmin();
    const now = new Date().toISOString();
    const { error } = await admin.from('recording_destinations').upsert(
      {
        account_id: state.accountId,
        provider: 'google_drive',
        status: 'connected',
        config: {
          folder_id: folder.id,
          folder_name: folder.name,
          account_email: email ?? '',
        },
        credentials: encryptDriveTokens(tokens),
        connected_by_user_id: state.userId,
        last_error: null,
        updated_at: now,
      },
      { onConflict: 'account_id,provider' }
    );
    if (error) throw new Error(error.message);

    return redirectToSettings(origin, { googleDrive: 'connected' });
  } catch (err) {
    console.error('[google-drive-oauth] callback error:', err);
    return redirectToSettings(origin, {
      googleDrive: 'error',
      googleDriveError:
        err instanceof Error ? err.message : 'Failed to connect Google Drive',
    });
  }
}
