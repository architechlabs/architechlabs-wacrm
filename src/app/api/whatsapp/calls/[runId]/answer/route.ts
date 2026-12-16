import { NextResponse } from 'next/server';
import { requirePermission, toErrorResponse } from '@/lib/auth/account';
import { createAgentCallWsToken } from '@/lib/simson/webhook-signature';

export async function POST(
  _request: Request,
  context: { params: Promise<{ runId: string }> },
) {
  try {
    const { supabase, accountId, userId } = await requirePermission('inbox.send');
    const { runId } = await context.params;
    const now = new Date().toISOString();

    // Atomic first-agent-wins claim on a ringing inbound call.
    // RLS on voice_calls enforces can_access_line(account_id, whatsapp_config_id).
    const { data: claimed, error } = await supabase
      .from('voice_calls')
      .update({
        state: 'active',
        answered_by_user_id: userId,
        answered_at: now,
        updated_at: now,
      })
      .eq('id', runId)
      .eq('account_id', accountId)
      .eq('direction', 'inbound')
      .eq('state', 'ringing')
      .is('answered_by_user_id', null)
      .select('*')
      .maybeSingle();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    if (!claimed) {
      return NextResponse.json(
        { error: 'Call was already answered or is no longer ringing' },
        { status: 409 },
      );
    }

    const roomKey = claimed.simson_media_session_id || claimed.id;
    const wsToken = createAgentCallWsToken(claimed.id, userId);

    return NextResponse.json({
      call: claimed,
      wsToken,
      userId,
      roomKey,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
