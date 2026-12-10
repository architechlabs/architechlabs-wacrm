import { NextResponse } from 'next/server';
import { requirePermission, toErrorResponse } from '@/lib/auth/account';

const PUBLIC_CONFIG_COLUMNS =
  'id, account_id, ig_user_id, username, name, profile_picture_url, token_expires_at, status, connected_at, subscribed_at';

export async function GET() {
  try {
    const { supabase, accountId } = await requirePermission('instagram.view');
    const { data, error } = await supabase
      .from('instagram_config')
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
    const { supabase, accountId } = await requirePermission('instagram.manage');

    const { error } = await supabase
      .from('instagram_config')
      .update({
        status: 'disconnected',
        updated_at: new Date().toISOString(),
      })
      .eq('account_id', accountId);

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ success: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
