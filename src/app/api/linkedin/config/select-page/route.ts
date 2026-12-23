import { NextResponse } from 'next/server';
import { requirePermission, toErrorResponse } from '@/lib/auth/account';
import { getOrganization } from '@/lib/linkedin/api';
import { linkedinAdmin } from '@/lib/linkedin/admin-client';
import {
  getValidLinkedInAccessToken,
  LinkedInReauthRequiredError,
  type LinkedInStoredConfig,
} from '@/lib/linkedin/tokens';
import type { LinkedInAvailablePage } from '@/types/linkedin';

export async function POST(request: Request) {
  try {
    const { accountId } = await requirePermission('linkedin.manage');
    const body = await request.json().catch(() => null);
    const organizationUrn =
      typeof body?.organization_urn === 'string'
        ? body.organization_urn.trim()
        : '';
    if (!organizationUrn) {
      return NextResponse.json(
        { error: 'organization_urn is required' },
        { status: 400 }
      );
    }

    const admin = linkedinAdmin();
    const { data: config, error: configError } = await admin
      .from('linkedin_config')
      .select('*')
      .eq('account_id', accountId)
      .maybeSingle();

    if (configError || !config) {
      return NextResponse.json(
        { error: 'LinkedIn connection not found' },
        { status: 404 }
      );
    }
    if (config.status !== 'selecting') {
      return NextResponse.json(
        { error: 'LinkedIn page selection is not pending' },
        { status: 400 }
      );
    }

    const available = Array.isArray(config.available_pages)
      ? (config.available_pages as LinkedInAvailablePage[])
      : [];
    const candidate = available.find((page) => page.urn === organizationUrn);
    if (!candidate) {
      return NextResponse.json(
        { error: 'Selected page is not available for this connection' },
        { status: 400 }
      );
    }

    const { data: claimed } = await admin
      .from('linkedin_config')
      .select('id, account_id')
      .eq('organization_urn', organizationUrn)
      .maybeSingle();
    if (claimed && claimed.account_id !== accountId) {
      return NextResponse.json(
        {
          error:
            'This LinkedIn Company Page is already connected to another workspace.',
        },
        { status: 409 }
      );
    }

    let details = {
      id: candidate.id,
      name: candidate.name,
      vanityName: candidate.vanityName,
      logoUrl: candidate.logoUrl,
    };
    try {
      const accessToken = await getValidLinkedInAccessToken(
        admin,
        config as LinkedInStoredConfig
      );
      const fetched = await getOrganization(candidate.id, accessToken);
      details = {
        ...details,
        name: fetched.name ?? details.name,
        vanityName: fetched.vanityName ?? details.vanityName,
        logoUrl: fetched.logoUrl ?? details.logoUrl,
      };
    } catch (err) {
      if (err instanceof LinkedInReauthRequiredError) throw err;
      // Metadata fetch is best-effort; the candidate row already has what we know.
    }

    const now = new Date().toISOString();
    const { error: clearError } = await admin
      .from('linkedin_posts')
      .delete()
      .eq('linkedin_config_id', config.id);
    if (clearError) {
      console.warn(
        '[linkedin-config] failed to clear pending page cache:',
        clearError.message
      );
    }

    const { error: updateError } = await admin
      .from('linkedin_config')
      .update({
        organization_urn: candidate.urn,
        organization_id: candidate.id,
        page_name: details.name,
        vanity_name: details.vanityName,
        logo_url: details.logoUrl,
        available_pages: [],
        status: 'connected',
        connected_at: now,
        last_error: null,
        updated_at: now,
      })
      .eq('account_id', accountId);

    if (updateError) {
      return NextResponse.json({ error: updateError.message }, { status: 500 });
    }

    return NextResponse.json({ success: true });
  } catch (err) {
    if (err instanceof LinkedInReauthRequiredError) {
      return NextResponse.json({ error: err.message }, { status: 401 });
    }
    return toErrorResponse(err);
  }
}
