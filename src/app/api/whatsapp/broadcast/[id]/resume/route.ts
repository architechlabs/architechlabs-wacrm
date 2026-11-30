import { NextResponse } from 'next/server';
import { requirePermission, toErrorResponse } from '@/lib/auth/account';
import { requireLine } from '@/lib/auth/permissions';
import { BroadcastError } from '@/lib/whatsapp/broadcast-core';
import {
  planBroadcastResume,
  RESUME_SCOPES,
  type ResumeScope,
} from '@/lib/whatsapp/broadcast-resume';
import { enqueueBroadcast } from '@/lib/whatsapp/broadcast-queue-runtime';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requirePermission('campaigns.send');
    const { supabase, accountId, userId } = ctx;
    const limit = checkRateLimit(
      `broadcast-resume:${userId}`,
      RATE_LIMITS.broadcast
    );
    if (!limit.success) return rateLimitResponse(limit);
    const { id } = await params;
    const body = await request.json().catch(() => ({}));
    const scope: ResumeScope = RESUME_SCOPES.includes(body?.scope)
      ? body.scope
      : 'pending';
    // Resuming delivers on the broadcast's stored line — require the grant
    // before the queue is re-armed.
    const { data: broadcastLine } = await supabase
      .from('broadcasts')
      .select('whatsapp_config_id')
      .eq('id', id)
      .eq('account_id', accountId)
      .maybeSingle();
    if (!broadcastLine)
      return NextResponse.json(
        { error: 'Broadcast not found.' },
        { status: 404 }
      );
    await requireLine(ctx, broadcastLine.whatsapp_config_id ?? null);
    const { plan, remaining, unsendable } = await planBroadcastResume(
      supabase,
      accountId,
      id,
      scope,
      body?.acknowledge_pause === true
    );
    await enqueueBroadcast({ account_id: accountId, broadcast_id: id });
    return NextResponse.json(
      {
        success: true,
        broadcast_id: id,
        scope,
        resuming: plan.planned.length,
        remaining,
        unsendable,
      },
      { status: 202 }
    );
  } catch (error) {
    if (error instanceof BroadcastError)
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.status }
      );
    return toErrorResponse(error);
  }
}
