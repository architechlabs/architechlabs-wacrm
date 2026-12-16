import { NextResponse } from 'next/server';
import { requirePermission, toErrorResponse } from '@/lib/auth/account';

export async function POST(
  _request: Request,
  context: { params: Promise<{ runId: string }> },
) {
  try {
    const { supabase, accountId } = await requirePermission('inbox.view');
    const { runId } = await context.params;

    const { data: call, error } = await supabase
      .from('voice_calls')
      .select('id, state, direction')
      .eq('id', runId)
      .eq('account_id', accountId)
      .maybeSingle();

    if (error || !call) {
      return NextResponse.json({ error: 'Call not found' }, { status: 404 });
    }

    return NextResponse.json({ ok: true, id: call.id, state: call.state });
  } catch (err) {
    return toErrorResponse(err);
  }
}
