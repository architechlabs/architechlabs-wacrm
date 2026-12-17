import { NextResponse } from 'next/server';
import { requirePermission, toErrorResponse } from '@/lib/auth/account';
import {
  endWhatsAppCall,
  getWhatsAppCall,
  SimsonApiError,
} from '@/lib/simson/client';

const TERMINAL_STATES = new Set(['ended', 'rejected', 'cancelled']);

export async function GET(
  request: Request,
  context: { params: Promise<{ runId: string }> }
) {
  try {
    const { supabase, accountId } = await requirePermission('inbox.view');
    const { runId } = await context.params;

    const { data: call, error } = await supabase
      .from('voice_calls')
      .select('*')
      .eq('id', runId)
      .eq('account_id', accountId)
      .eq('direction', 'outbound')
      .single();

    if (error || !call) {
      return NextResponse.json({ error: 'Call not found' }, { status: 404 });
    }

    const url = new URL(request.url);
    const shouldRefresh =
      url.searchParams.get('refresh') === '1' &&
      !TERMINAL_STATES.has(call.state);

    if (shouldRefresh) {
      try {
        const remote = await getWhatsAppCall(runId);
        const now = new Date().toISOString();
        const updates: Record<string, unknown> = {
          state: remote.state || call.state,
          simson_call_id: remote.call_id ?? call.simson_call_id,
          failure_code: remote.failure_code ?? call.failure_code,
          updated_at: now,
        };
        if (remote.state === 'active' && !call.answered_at) {
          updates.answered_at = now;
        }
        if (TERMINAL_STATES.has(remote.state) && !call.ended_at) {
          updates.ended_at = now;
        }
        const { data: updated } = await supabase
          .from('voice_calls')
          .update(updates)
          .eq('state', call.state)
          .eq('id', runId)
          .eq('account_id', accountId)
          .select('*')
          .single();
        return NextResponse.json({ call: updated ?? call });
      } catch {
        return NextResponse.json({ call });
      }
    }

    return NextResponse.json({ call });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ runId: string }> }
) {
  try {
    const { supabase, accountId, userId } =
      await requirePermission('inbox.send');
    const { runId } = await context.params;

    const { data: call, error } = await supabase
      .from('voice_calls')
      .select('*')
      .eq('id', runId)
      .eq('account_id', accountId)
      .eq('direction', 'outbound')
      .single();

    if (error || !call) {
      return NextResponse.json({ error: 'Call not found' }, { status: 404 });
    }

    if (call.initiated_by_user_id !== userId)
      return NextResponse.json(
        { error: 'Only the calling agent can hang up.' },
        { status: 403 }
      );
    if (TERMINAL_STATES.has(call.state)) return NextResponse.json({ call });
    let remoteState = 'cancelled';
    let failureCode: string | null = call.failure_code;
    try {
      const remote = await endWhatsAppCall(runId);
      remoteState = remote.state || 'cancelled';
      failureCode = remote.failure_code ?? failureCode;
    } catch (err) {
      if (!(err instanceof SimsonApiError && err.status === 404)) {
        throw err;
      }
      remoteState = 'ended';
    }

    const now = new Date().toISOString();
    const { data: updated } = await supabase
      .from('voice_calls')
      .update({
        state: remoteState,
        failure_code: failureCode,
        ended_at: call.ended_at ?? now,
        updated_at: now,
      })
      .eq('id', runId)
      .eq('account_id', accountId)
      .select('*')
      .single();

    return NextResponse.json({ call: updated ?? call });
  } catch (err) {
    if (err instanceof SimsonApiError) {
      return NextResponse.json(
        { error: err.message, code: err.code, requestId: err.requestId },
        { status: err.status }
      );
    }
    return toErrorResponse(err);
  }
}
