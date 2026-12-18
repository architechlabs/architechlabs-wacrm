import { voiceLine } from '@/lib/simson/line-policy';
import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { requirePermission, toErrorResponse } from '@/lib/auth/account';
import { requireLine } from '@/lib/auth/permissions';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';
import {
  listWhatsAppSenders,
  selectMediaSource,
  startWhatsAppCall,
  callDestination,
  SimsonApiError,
} from '@/lib/simson/client';
import { createAgentCallWsToken } from '@/lib/simson/webhook-signature';

export async function POST(request: Request) {
  try {
    const ctx = await requirePermission('calls.make');
    const { supabase, accountId, userId } = ctx;

    const limit = checkRateLimit(`voice-call:${userId}`, RATE_LIMITS.send);
    if (!limit.success) {
      return rateLimitResponse(limit);
    }

    const body = (await request.json()) as {
      conversation_id?: string;
      whatsapp_config_id?: string;
    };

    const conversationId = body.conversation_id?.trim();
    if (!conversationId) {
      return NextResponse.json(
        { error: 'conversation_id is required' },
        { status: 400 }
      );
    }

    // Overlap only the read-only app inventory with RLS checks. Never cache
    // sender permissions across requests or dispatch before line validation.
    const inventory = listWhatsAppSenders().then(
      (items) => ({ items }),
      (error: unknown) => ({ error })
    );

    const { data: conversation, error: convErr } = await supabase
      .from('conversations')
      .select(
        'id, contact_id, whatsapp_config_id, group_id, contacts(id, phone, name)'
      )
      .eq('id', conversationId)
      .eq('account_id', accountId)
      .single();

    if (convErr || !conversation) {
      return NextResponse.json(
        { error: 'Conversation not found' },
        { status: 404 }
      );
    }
    if (conversation.group_id) {
      return NextResponse.json(
        { error: 'Voice calls are not supported for group conversations' },
        { status: 400 }
      );
    }

    const contactRow = Array.isArray(conversation.contacts)
      ? conversation.contacts[0]
      : conversation.contacts;
    const rawContactPhone = contactRow?.phone as string | undefined;
    if (!rawContactPhone) {
      return NextResponse.json(
        { error: 'Contact has no phone number' },
        { status: 400 }
      );
    }

    const configId = body.whatsapp_config_id || conversation.whatsapp_config_id;
    if (!configId) {
      return NextResponse.json(
        { error: 'No WhatsApp line selected for this conversation' },
        { status: 400 }
      );
    }

    if (
      conversation.whatsapp_config_id &&
      configId !== conversation.whatsapp_config_id
    ) {
      return NextResponse.json(
        { error: 'Switch to the conversation’s WhatsApp line to call.' },
        { status: 409 }
      );
    }
    const [, { data: configRow, error: cfgErr }] = await Promise.all([
      requireLine(ctx, configId),
      supabase
        .from('whatsapp_config')
        .select('id, display_phone_number, phone_number_id, waba_id')
        .eq('id', configId)
        .eq('account_id', accountId)
        .single(),
    ]);

    if (cfgErr || !configRow) {
      return NextResponse.json(
        { error: 'WhatsApp line not found' },
        { status: 404 }
      );
    }

    const rawFrom = configRow.display_phone_number as string | null;
    if (!rawFrom) {
      return NextResponse.json(
        { error: 'Selected WhatsApp line has no phone number configured' },
        { status: 400 }
      );
    }

    const policy = voiceLine(accountId, configId, rawFrom);
    if (!policy.outbound)
      return NextResponse.json(
        { error: 'This line is not approved for outbound calls.' },
        { status: 403 }
      );
    const toNumber = callDestination(rawContactPhone, rawFrom);
    const senders = await inventory;
    if ('error' in senders) throw senders.error;
    const { from: fromNumber, mediaSource } = selectMediaSource(
      senders.items,
      rawFrom,
      policy.source,
      { phone: configRow.phone_number_id, business: configRow.waba_id }
    );

    const runId = crypto.randomUUID();
    // Generate credentials before placing a billable call.
    const wsToken = createAgentCallWsToken('outbound:' + runId, userId);
    const { data: inserted, error: insertErr } = await supabase
      .from('voice_calls')
      .insert({
        id: runId,
        account_id: accountId,
        whatsapp_config_id: configId,
        conversation_id: conversation.id,
        contact_id: conversation.contact_id,
        initiated_by_user_id: userId,
        from_number: fromNumber,
        to_number: toNumber,
        media_source: mediaSource,
        state: 'queued',
      })
      .select('*')
      .single();

    if (insertErr || !inserted) {
      return NextResponse.json(
        { error: insertErr?.message || 'Failed to persist voice call' },
        { status: 500 }
      );
    }

    try {
      const run = await startWhatsAppCall({
        runId,
        from: fromNumber,
        to: toNumber,
        mediaSource,
      });

      const { data: updated } = await supabase
        .from('voice_calls')
        .update({
          simson_call_id: run.call_id ?? null,
          state: run.state || 'queued',
          failure_code: run.failure_code ?? null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', runId)
        .eq('account_id', accountId)
        .eq('state', 'queued')
        .select('*')
        .maybeSingle();

      const roomKey = runId;

      return NextResponse.json(
        {
          call: updated ?? {
            ...inserted,
            state: run.state,
            failure_code: run.failure_code,
          },
          wsToken,
          userId,
          roomKey,
        },
        { status: 202 }
      );
    } catch (err) {
      const code = err instanceof SimsonApiError ? err.code : 'dispatch_failed';
      const uncertain = code === 'submission_uncertain';
      await supabase
        .from('voice_calls')
        .update({
          state: uncertain ? 'uncertain' : 'rejected',
          failure_code: code,
          ended_at: uncertain ? null : new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq('id', runId)
        .eq('account_id', accountId)
        .eq('state', 'queued');
      if (uncertain) {
        return NextResponse.json(
          {
            call: { ...inserted, state: 'uncertain', failure_code: code },
            wsToken,
            userId,
            roomKey: runId,
          },
          { status: 202 }
        );
      }

      if (err instanceof SimsonApiError) {
        return NextResponse.json(
          { error: err.message, code: err.code, requestId: err.requestId },
          { status: err.status }
        );
      }
      throw err;
    }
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
