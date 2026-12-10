import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { createClient as createAdminClient } from '@supabase/supabase-js';
import { encrypt } from '@/lib/whatsapp/encryption';
import {
  exchangeCodeForShortLivedToken,
  exchangeForLongLivedToken,
  getInstagramBusinessProfile,
  subscribeInstagramWebhooks,
} from '@/lib/instagram/api';
import { INSTAGRAM_OAUTH_STATE_COOKIE } from '../start/route';

function adminClient() {
  return createAdminClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
}

interface OAuthStatePayload {
  accountId: string;
  userId: string;
  nonce: string;
  ts: number;
}

function verifyStateCookie(cookieValue: string): OAuthStatePayload | null {
  const secret =
    process.env.INSTAGRAM_APP_SECRET ||
    process.env.META_APP_SECRET ||
    process.env.ENCRYPTION_KEY;
  if (!secret) return null;

  const parts = cookieValue.split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sig] = parts;

  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(payloadB64)
    .digest('base64url');

  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(payloadB64, 'base64url').toString('utf8')
    ) as OAuthStatePayload;
    // Reject states older than 10 minutes
    if (Date.now() - parsed.ts > 10 * 60 * 1000) return null;
    return parsed;
  } catch {
    return null;
  }
}

function redirectToSettings(
  origin: string,
  params: Record<string, string>
): NextResponse {
  const url = new URL('/settings', origin);
  url.searchParams.set('tab', 'instagram');
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  const response = NextResponse.redirect(url);
  response.cookies.delete(INSTAGRAM_OAUTH_STATE_COOKIE);
  return response;
}

export async function GET(request: Request) {
  const reqUrl = new URL(request.url);
  const origin = reqUrl.origin;

  const oauthError = reqUrl.searchParams.get('error');
  if (oauthError) {
    const desc =
      reqUrl.searchParams.get('error_description') ||
      'Instagram authorization was cancelled';
    return redirectToSettings(origin, { ig_error: desc });
  }

  const code = reqUrl.searchParams.get('code')?.trim();
  const stateParam = reqUrl.searchParams.get('state')?.trim();
  if (!code || !stateParam) {
    return redirectToSettings(origin, {
      ig_error: 'Missing OAuth code or state parameter',
    });
  }

  const cookieStore = await cookies();
  const stateCookie = cookieStore.get(INSTAGRAM_OAUTH_STATE_COOKIE)?.value;
  if (!stateCookie) {
    return redirectToSettings(origin, {
      ig_error: 'OAuth session expired. Please try connecting again.',
    });
  }

  const state = verifyStateCookie(stateCookie);
  if (!state || state.nonce !== stateParam) {
    return redirectToSettings(origin, {
      ig_error: 'Invalid OAuth state. Please try connecting again.',
    });
  }

  try {
    const redirectUri = `${origin}/api/instagram/oauth/callback`;
    const shortLived = await exchangeCodeForShortLivedToken({
      code,
      redirectUri,
    });
    const longLived = await exchangeForLongLivedToken(shortLived.accessToken);
    const profile = await getInstagramBusinessProfile(longLived.accessToken);

    const admin = adminClient();

    // Ensure this IG account isn't already connected to another workspace
    const { data: claimed } = await admin
      .from('instagram_config')
      .select('id, account_id')
      .eq('ig_user_id', profile.userId)
      .maybeSingle();

    if (claimed && claimed.account_id !== state.accountId) {
      return redirectToSettings(origin, {
        ig_error:
          'This Instagram account is already connected to another workspace.',
      });
    }

    let subscribedAt: string | null = null;
    try {
      await subscribeInstagramWebhooks({
        igUserId: profile.userId,
        accessToken: longLived.accessToken,
      });
      subscribedAt = new Date().toISOString();
    } catch (subErr) {
      console.warn(
        '[instagram-oauth] webhook subscription failed (continuing):',
        subErr
      );
    }

    const now = new Date().toISOString();
    const tokenExpiresAt = new Date(
      Date.now() + longLived.expiresIn * 1000
    ).toISOString();

    const row = {
      account_id: state.accountId,
      user_id: state.userId,
      ig_user_id: profile.userId,
      username: profile.username,
      name: profile.name,
      profile_picture_url: profile.profilePictureUrl,
      access_token: encrypt(longLived.accessToken),
      token_expires_at: tokenExpiresAt,
      status: 'connected' as const,
      connected_at: now,
      subscribed_at: subscribedAt,
      updated_at: now,
    };

    const { error: upsertError } = await admin
      .from('instagram_config')
      .upsert(row, { onConflict: 'account_id' });

    if (upsertError) {
      throw new Error(upsertError.message);
    }

    return redirectToSettings(origin, { ig_connected: '1' });
  } catch (err) {
    console.error('[instagram-oauth] callback error:', err);
    const message =
      err instanceof Error
        ? err.message
        : 'Failed to connect Instagram account';
    return redirectToSettings(origin, { ig_error: message });
  }
}
