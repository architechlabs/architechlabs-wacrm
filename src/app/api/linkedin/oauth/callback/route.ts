import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { encrypt } from '@/lib/whatsapp/encryption';
import {
  exchangeCodeForTokens,
  getLinkedInMemberProfile,
  getOrganization,
  listAdminOrganizations,
  missingLinkedInScopes,
} from '@/lib/linkedin/api';
import { linkedinAdmin } from '@/lib/linkedin/admin-client';
import { LINKEDIN_OAUTH_STATE_COOKIE } from '../start/route';
import type { LinkedInAvailablePage } from '@/types/linkedin';

interface OAuthStatePayload {
  accountId: string;
  userId: string;
  nonce: string;
  ts: number;
}

function verifyStateCookie(cookieValue: string): OAuthStatePayload | null {
  const secret =
    process.env.LINKEDIN_CLIENT_SECRET || process.env.ENCRYPTION_KEY;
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
  url.searchParams.set('tab', 'linkedin');
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  const response = NextResponse.redirect(url);
  response.cookies.delete(LINKEDIN_OAUTH_STATE_COOKIE);
  return response;
}

export async function GET(request: Request) {
  const reqUrl = new URL(request.url);
  const origin = reqUrl.origin;

  const oauthError = reqUrl.searchParams.get('error');
  if (oauthError) {
    const desc =
      reqUrl.searchParams.get('error_description') ||
      'LinkedIn authorization was cancelled';
    console.warn(
      '[linkedin-oauth] provider error:',
      oauthError,
      desc.slice(0, 300)
    );
    return redirectToSettings(origin, { li_error: desc });
  }

  const code = reqUrl.searchParams.get('code')?.trim();
  const stateParam = reqUrl.searchParams.get('state')?.trim();
  if (!code || !stateParam) {
    return redirectToSettings(origin, {
      li_error: 'Missing OAuth code or state parameter',
    });
  }

  const cookieStore = await cookies();
  const stateCookie = cookieStore.get(LINKEDIN_OAUTH_STATE_COOKIE)?.value;
  if (!stateCookie) {
    return redirectToSettings(origin, {
      li_error: 'OAuth session expired. Please try connecting again.',
    });
  }

  const state = verifyStateCookie(stateCookie);
  if (!state || state.nonce !== stateParam) {
    return redirectToSettings(origin, {
      li_error: 'Invalid OAuth state. Please try connecting again.',
    });
  }

  try {
    const redirectUri = `${origin}/api/linkedin/oauth/callback`;
    const tokens = await exchangeCodeForTokens({ code, redirectUri });

    const missingScopes = missingLinkedInScopes(tokens.scopes);
    if (missingScopes.length > 0) {
      return redirectToSettings(origin, {
        li_error: `LinkedIn did not grant the required permissions: ${missingScopes.join(
          ', '
        )}. Check the app's Auth tab scopes and products, then try again.`,
      });
    }

    const member = await getLinkedInMemberProfile(tokens.accessToken);
    const admin = linkedinAdmin();
    const adminPages = await listAdminOrganizations(tokens.accessToken);
    if (process.env.NODE_ENV !== 'production') {
      console.info(
        '[linkedin-oauth] member:',
        member.memberUrn,
        'admin pages:',
        adminPages.length
      );
    }

    if (adminPages.length === 0) {
      return redirectToSettings(origin, {
        li_error:
          'No LinkedIn Company Pages were found where you have an administrator role. Ask a Page admin to connect, or check your Page role in LinkedIn.',
      });
    }

    const enrichedPages: LinkedInAvailablePage[] = await Promise.all(
      adminPages.slice(0, 10).map(async (page) => {
        try {
          const details = await getOrganization(page.id, tokens.accessToken);
          return {
            ...page,
            name: details.name ?? page.name,
            vanityName: details.vanityName ?? page.vanityName,
            logoUrl: details.logoUrl ?? page.logoUrl,
          };
        } catch {
          return page;
        }
      })
    );

    const now = new Date().toISOString();
    const singlePage = enrichedPages.length === 1 ? enrichedPages[0] : null;

    if (singlePage) {
      const { data: claimed } = await admin
        .from('linkedin_config')
        .select('id, account_id')
        .eq('organization_urn', singlePage.urn)
        .maybeSingle();

      if (claimed && claimed.account_id !== state.accountId) {
        return redirectToSettings(origin, {
          li_error:
            'This LinkedIn Company Page is already connected to another workspace.',
        });
      }
    }

    const nextOrganizationUrn = singlePage ? singlePage.urn : null;
    const { data: existingConfig } = await admin
      .from('linkedin_config')
      .select('id, organization_urn')
      .eq('account_id', state.accountId)
      .maybeSingle();
    if (
      existingConfig &&
      existingConfig.organization_urn !== nextOrganizationUrn
    ) {
      const { error: clearError } = await admin
        .from('linkedin_posts')
        .delete()
        .eq('linkedin_config_id', existingConfig.id);
      if (clearError) {
        console.warn(
          '[linkedin-oauth] failed to clear previous page cache:',
          clearError.message
        );
      }
    }

    const baseRow = {
      account_id: state.accountId,
      connected_by_user_id: state.userId,
      member_urn: member.memberUrn,
      member_name: member.name,
      member_email: member.email,
      access_token: encrypt(tokens.accessToken),
      refresh_token: tokens.refreshToken
        ? encrypt(tokens.refreshToken)
        : null,
      token_expires_at: new Date(
        Date.now() + tokens.expiresIn * 1000
      ).toISOString(),
      refresh_token_expires_at: tokens.refreshTokenExpiresIn
        ? new Date(
            Date.now() + tokens.refreshTokenExpiresIn * 1000
          ).toISOString()
        : null,
      scopes: tokens.scopes,
      updated_at: now,
    };

    if (singlePage) {
      const page = singlePage;
      const { error } = await admin.from('linkedin_config').upsert(
        {
          ...baseRow,
          organization_urn: page.urn,
          organization_id: page.id,
          page_name: page.name,
          vanity_name: page.vanityName,
          logo_url: page.logoUrl,
          available_pages: [],
          status: 'connected',
          connected_at: now,
          last_error: null,
        },
        { onConflict: 'account_id' }
      );
      if (error) throw new Error(error.message);

      return redirectToSettings(origin, { li_connected: '1' });
    }

    const { error } = await admin.from('linkedin_config').upsert(
      {
        ...baseRow,
        organization_urn: null,
        organization_id: null,
        page_name: null,
        vanity_name: null,
        logo_url: null,
        available_pages: enrichedPages,
        status: 'selecting',
        connected_at: null,
        last_error: null,
      },
      { onConflict: 'account_id' }
    );
    if (error) throw new Error(error.message);

    return redirectToSettings(origin, { li_select: '1' });
  } catch (err) {
    console.error(
      '[linkedin-oauth] callback error:',
      err instanceof Error ? err.message : 'unknown'
    );
    return redirectToSettings(origin, {
      li_error:
        err instanceof Error
          ? err.message
          : 'Failed to connect LinkedIn account',
    });
  }
}
