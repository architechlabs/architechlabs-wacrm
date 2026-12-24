import { NextResponse } from 'next/server';
import {
  requireAnyPermission,
  requirePermission,
  toErrorResponse,
} from '@/lib/auth/account';

const PUBLIC_CONFIG_COLUMNS =
  'id, account_id, connected_by_user_id, member_urn, member_name, member_email, organization_urn, organization_id, page_name, vanity_name, logo_url, scopes, available_pages, status, token_expires_at, refresh_token_expires_at, last_synced_at, last_analytics_synced_at, last_error, connected_at, created_at, updated_at';

export async function GET() {
  try {
    const { supabase, accountId } = await requireAnyPermission([
      'linkedin.view',
      'linkedin.manage',
    ]);
    const { data, error } = await supabase
      .from('linkedin_config')
      .select(PUBLIC_CONFIG_COLUMNS)
      .eq('account_id', accountId)
      .maybeSingle();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ config: data ?? null });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE() {
  try {
    const { supabase, accountId } = await requirePermission('linkedin.manage');
    const now = new Date().toISOString();
    const { error } = await supabase
      .from('linkedin_config')
      .update({
        status: 'disconnected',
        organization_urn: null,
        organization_id: null,
        access_token: null,
        refresh_token: null,
        token_expires_at: null,
        refresh_token_expires_at: null,
        scopes: [],
        available_pages: [],
        last_error: null,
        updated_at: now,
      })
      .eq('account_id', accountId);

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    const { error: clearError } = await supabase
      .from('linkedin_posts')
      .delete()
      .eq('account_id', accountId);
    if (clearError) {
      console.warn(
        '[linkedin-config] failed to clear cached posts on disconnect:',
        clearError.message
      );
    }

    return NextResponse.json({ success: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
