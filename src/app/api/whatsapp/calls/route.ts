import { voiceLine } from '@/lib/simson/line-policy';
import crypto from 'node:crypto';
import { NextResponse, after } from 'next/server';
import {
  requirePermission,
  toErrorResponse,
  type AccountContext,
} from '@/lib/auth/account';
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
  type SimsonRun,
} from '@/lib/simson/client';
import { planPhoneCall, RunStillLive } from '@/lib/simson/phone-call';
import { createAgentCallWsToken } from '@/lib/simson/webhook-signature';
import { SendMessageError } from '@/lib/whatsapp/send-message';
import { resolveCallConversation } from '@/lib/whatsapp/resolve-call-conversation';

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
      phone?: string;
      name?: string;
      contact_id?: string;
      whatsapp_config_id?: string;
      phone_line_id?: string;
    };

    // Calling from a phone number (not WhatsApp).
    if (body.phone_line_id) {
      const plan = await planPhoneCall(ctx, {
        ...body,
        phone_line_id: body.phone_line_id,
      });
      return await placeCall(ctx, plan.fields, plan.start);
    }

    let conversationId = body.conversation_id?.trim();
    let directConfigId: string | null = null;

    if (!conversationId) {
      // Direct-number call (New Message dialog): resolve or create the
      // contact + conversation for the typed phone / chosen contact.
      if (!body.phone?.trim() && !body.contact_id?.trim()) {
        return NextResponse.json(
          { error: 'conversation_id or phone is required' },
          { status: 400 }
        );
      }

      const requestedLine = body.whatsapp_config_id?.trim();
      let requestedLineId: string | null = null;
      if (requestedLine) {
        const { data: line } = await supabase
          .from('whatsapp_config')
          .select('id')
          .eq('id', requestedLine)
          .eq('account_id', accountId)
          .maybeSingle();
        if (!line) {
          return NextResponse.json(
            { error: 'Unknown whatsapp_config_id' },
            { status: 400 }
          );
        }
        requestedLineId = line.id as string;
      } else {
        const { data: defaultLine } = await supabase
          .from('whatsapp_config')
          .select('id')
          .eq('account_id', accountId)
          .eq('is_default', true)
          .maybeSingle();
        requestedLineId = (defaultLine?.id as string | undefined) ?? null;
      }
      if (!requestedLineId) {
        return NextResponse.json(
          { error: 'No WhatsApp line selected for this call' },
          { status: 400 }
        );
      }
      await requireLine(ctx, requestedLineId);

      try {
        const target = await resolveCallConversation(supabase, {
          accountId,
          userId,
          phone: body.phone,
          name: body.name,
          contactId: body.contact_id,
          requestedConfigId: requestedLineId,
        });
        conversationId = target.conversationId;
        directConfigId = target.configId;
      } catch (err) {
        if (err instanceof SendMessageError) {
          return NextResponse.json(
            { error: err.message },
            { status: err.status }
          );
        }
        throw err;
      }
    }

    // Overlap only the read-only app inventory with RLS checks. Never cache
    // sender permissions across requests or dispatch before line validation.
    const inventory = listWhatsAppSenders().then(
      (items) => ({ items }),
      (error: unknown) => ({ error })
    );

    // Line access and the line row, read together.
    const readLine = (lineId: string) =>
      Promise.all([
        requireLine(ctx, lineId),
        supabase
          .from('whatsapp_config')
          .select('id, display_phone_number, phone_number_id, waba_id')
          .eq('id', lineId)
          .eq('account_id', accountId)
          .single(),
      ]);
    // The inbox names the line up front, so read it alongside the
    // conversation. Its outcome is only acted on further down.
    const namedLine =
      body.conversation_id && body.whatsapp_config_id
        ? readLine(body.whatsapp_config_id)
        : null;
    namedLine?.catch(() => {});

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

    const configId =
      directConfigId || body.whatsapp_config_id || conversation.whatsapp_config_id;
    if (!configId) {
      return NextResponse.json(
        { error: 'No WhatsApp line selected for this conversation' },
        { status: 400 }
      );
    }
    const [, { data: configRow, error: cfgErr }] = await (namedLine ??
      readLine(configId));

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

    return await placeCall(
      ctx,
      {
        whatsapp_config_id: configId,
        conversation_id: conversation.id,
        contact_id: conversation.contact_id,
        from_number: fromNumber,
        to_number: toNumber,
        media_source: mediaSource,
      },
      (runId) =>
        startWhatsAppCall({ runId, from: fromNumber, to: toNumber, mediaSource })
    );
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

/** Record the call, then dial it. */
async function placeCall(
  { supabase, accountId, userId }: AccountContext,
  fields: Record<string, unknown>,
  start: (runId: string) => Promise<SimsonRun>
) {
  const runId = crypto.randomUUID();
  // Generate credentials before placing a billable call.
  const wsToken = createAgentCallWsToken('outbound:' + runId, userId);
  const { data: inserted, error: insertErr } = await supabase
    .from('voice_calls')
    .insert({
      id: runId,
      account_id: accountId,
      initiated_by_user_id: userId,
      ...fields,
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
    const run = await start(runId);

    // The authenticated room needs the browser before Simson can dial.
    // The queued row is durable. A webhook may already have advanced it.
    const persist = (async () => {
      const { error } = await supabase
        .from('voice_calls')
        .update({
          simson_call_id: run.call_id ?? null,
          state: run.state || 'queued',
          failure_code: run.failure_code ?? null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', runId)
        .eq('account_id', accountId)
        .eq('state', 'queued');
      if (error) console.warn('[voice] Could not persist initial call status', runId, error.code);
    })().catch(() => console.warn('[voice] Initial call status write failed', runId));
    try {
      after(persist);
    } catch {
      // Runtimes without a request lifecycle must still return the accepted call.
      await persist;
    }

    const roomKey = runId;

    return NextResponse.json(
      {
        call: {
          ...inserted,
          simson_call_id: run.call_id ?? null,
          state: run.state || 'queued',
          failure_code: run.failure_code ?? null,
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
    // An open row can still be hung up; a rejected one cannot.
    const stillLive = err instanceof RunStillLive;
    const open = uncertain || stillLive;
    await supabase
      .from('voice_calls')
      .update({
        state: open ? 'uncertain' : 'rejected',
        failure_code: code,
        ended_at: open ? null : new Date().toISOString(),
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
        {
          error: err.message,
          code: err.code,
          requestId: err.requestId,
          // The browser hangs up a call it is handed back with an error.
          ...(stillLive && {
            call: { ...inserted, state: 'uncertain', failure_code: code },
          }),
        },
        { status: err.status }
      );
    }
    throw err;
  }
}
