import { NextResponse } from 'next/server';
import {
  requireAnyPermission,
  toErrorResponse,
} from '@/lib/auth/account';
import { linkedinAdmin } from '@/lib/linkedin/admin-client';

export async function GET() {
  try {
    const { accountId } = await requireAnyPermission([
      'linkedin.view',
      'linkedin.comments',
      'linkedin.manage',
    ]);
    const admin = linkedinAdmin();
    const { data, error } = await admin
      .from('quick_replies')
      .select('id, title, content_text')
      .eq('account_id', accountId)
      .eq('kind', 'text')
      .not('content_text', 'is', null)
      .order('created_at', { ascending: false })
      .limit(100);

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ quick_replies: data ?? [] });
  } catch (err) {
    return toErrorResponse(err);
  }
}
