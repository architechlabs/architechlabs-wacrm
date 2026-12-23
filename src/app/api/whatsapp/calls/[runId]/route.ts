import { acceptsVoiceState, missingSubmission } from '@/lib/simson/voice-state';
import { NextResponse } from 'next/server';
import {
  requireAnyPermission,
  requirePermission,
  toErrorResponse,
} from '@/lib/auth/account';
import {
  endWhatsAppCall,
  getWhatsAppCall,
  SimsonApiError,
} from '@/lib/simson/client';
import { endTrunkRun, getTrunkRun, lineRouteId } from '@/lib/simson/trunks';

const TERMINAL_STATES = new Set(['ended', 'rejected', 'cancelled']);

// Phone number calls live under the number's own route, WhatsApp calls do not.
async function remoteRun(
  accountId: string,
  call: { phone_line_id?: string | null },
  runId: string,
  action: 'read' | 'end'
) {
  if (!call.phone_line_id)
    return action === 'read' ? getWhatsAppCall(runId) : endWhatsAppCall(runId);
  const routeId = await lineRouteId(accountId, call.phone_line_id);
  return action === 'read'
    ? getTrunkRun(routeId, runId)
    : endTrunkRun(routeId, runId);
}

export async function GET(
  request: Request,
  context: { params: Promise<{ runId: string }> }
) {
  try {
    const { supabase, accountId } = await requireAnyPermission([
      'calls.view',
      'calls.make',
      'calls.receive',
    ]);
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
        const remote = await remoteRun(accountId, call, runId, 'read');
        if (remote.id !== runId || !acceptsVoiceState(call.state, remote.state))
          return NextResponse.json({ call });
        // Progress polling must not trigger a fresh realtime broadcast on
        // every unchanged read, especially while the destination rings.
        if (
          remote.state === call.state &&
          (!remote.call_id || remote.call_id === call.simson_call_id) &&
          (!remote.failure_code || remote.failure_code === call.failure_code) &&
          (remote.state !== 'active' || call.answered_at) &&
          (!remote.answered_at || Date.parse(remote.answered_at) === Date.parse(call.answered_at ?? ''))
        ) return NextResponse.json({ call });
        const now = new Date().toISOString();
        const updates: Record<string, unknown> = {
          state: remote.state || call.state,
          simson_call_id: remote.call_id ?? call.simson_call_id,
          failure_code: remote.failure_code ??
            (call.failure_code === 'submission_uncertain' ? null : call.failure_code),
          updated_at: now,
        };
        // A poll can arrive seconds after pickup or miss the entire active phase.
        // Only the destination leg qualifies, never the agent audio socket.
        if (remote.answered_at && Number.isFinite(Date.parse(remote.answered_at))) {
          updates.answered_at = remote.answered_at;
        } else if (remote.state === 'active' && !call.answered_at) {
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
        if (updated) return NextResponse.json({ call: updated });
        // A webhook may have won the compare-and-set. Never return a stale
        // ringing row if the same authorized call has already advanced.
        const { data: latest } = await supabase
          .from('voice_calls')
          .select('*')
          .eq('id', runId)
          .eq('account_id', accountId)
          .eq('direction', 'outbound')
          .maybeSingle();
        return NextResponse.json({ call: latest ?? call });
      } catch (error) {
        if (error instanceof SimsonApiError &&
            missingSubmission(call, error.status, error.code)) {
          const now = new Date().toISOString();
          const { data: failed } = await supabase.from('voice_calls')
            .update({state:'rejected', failure_code:'submission_not_found',
              ended_at:now, updated_at:now})
            .eq('id',runId).eq('account_id',accountId).eq('direction','outbound')
            .eq('state','uncertain').is('simson_call_id',null)
            .select('*').maybeSingle();
          if (failed) return NextResponse.json({ call: failed });
        }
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
      await requirePermission('calls.make');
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
      const remote = await remoteRun(accountId, call, runId, 'end');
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
