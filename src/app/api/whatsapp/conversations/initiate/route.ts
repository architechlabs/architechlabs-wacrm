import { NextResponse } from 'next/server';

import { requirePermission, toErrorResponse } from '@/lib/auth/account';
import { requireLine } from '@/lib/auth/permissions';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';
import {
  initiateConversationWithDirectSend,
  initiateConversationWithTemplate,
} from '@/lib/whatsapp/initiate-conversation';
import { SendMessageError } from '@/lib/whatsapp/send-message';

function publicSendError(error: SendMessageError, isDirectSend: boolean): string {
  if (error.code === 'meta_error') {
    if (isDirectSend) {
      return error.message || 'Meta rejected the Direct Send message. Check Direct Send eligibility and utility guidelines.';
    }
    return 'Meta rejected the message. Check the recipient and approved template configuration.';
  }
  if (error.code === 'db_error') {
    return 'The message could not be saved safely. Please try again.';
  }
  return error.message;
}

/**
 * Initiate one WhatsApp conversation with one approved Meta template.
 * Free-form messages are intentionally unsupported by this endpoint.
 */
export async function POST(request: Request) {
  try {
    const ctx = await requirePermission('inbox.send');
    const { supabase, accountId, userId } = ctx;
    const limit = checkRateLimit(`initiate:${userId}`, RATE_LIMITS.send);
    if (!limit.success) return rateLimitResponse(limit);

    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
    }

    // Line-grant check BEFORE anything reaches Meta. The caller must hold
    // a grant for the line the send will use: the conversation's own line
    // when a conversation id is passed, otherwise the explicitly selected
    // whatsapp_config_id (validated against this account), otherwise the
    // account's default line. Admins pass unconditionally; members without
    // the grant 403 before a contact/conversation is created or a message
    // is sent.
    let lineIdToCheck: string | null = null;
    const conversationIdInput =
      typeof body.conversation_id === 'string' ? body.conversation_id : '';
    const whatsappConfigIdInput =
      typeof body.whatsapp_config_id === 'string'
        ? body.whatsapp_config_id.trim()
        : '';

    let validatedWhatsappConfigId: string | undefined;
    if (whatsappConfigIdInput) {
      const { data: requestedLine } = await supabase
        .from('whatsapp_config')
        .select('id')
        .eq('id', whatsappConfigIdInput)
        .eq('account_id', accountId)
        .maybeSingle();
      if (!requestedLine) {
        return NextResponse.json(
          { error: 'Unknown whatsapp_config_id' },
          { status: 400 }
        );
      }
      validatedWhatsappConfigId = requestedLine.id;
    }

    if (conversationIdInput) {
      const { data: targetConversation } = await supabase
        .from('conversations')
        .select('id, whatsapp_config_id')
        .eq('id', conversationIdInput)
        .eq('account_id', accountId)
        .maybeSingle();
      lineIdToCheck = targetConversation?.whatsapp_config_id ?? null;
    }
    if (!lineIdToCheck && validatedWhatsappConfigId) {
      lineIdToCheck = validatedWhatsappConfigId;
    }
    if (!lineIdToCheck) {
      const { data: defaultLine } = await supabase
        .from('whatsapp_config')
        .select('id')
        .eq('account_id', accountId)
        .eq('is_default', true)
        .maybeSingle();
      lineIdToCheck = defaultLine?.id ?? null;
    }
    await requireLine(ctx, lineIdToCheck);

    const isDirectSend = body.direct_send_category !== undefined;

    try {
      const result = isDirectSend
        ? await initiateConversationWithDirectSend(supabase, {
            accountId,
            userId,
            contactId:
              typeof body.contact_id === 'string' ? body.contact_id : undefined,
            phone: typeof body.phone === 'string' ? body.phone : undefined,
            name: typeof body.name === 'string' ? body.name : undefined,
            conversationId: conversationIdInput || undefined,
            whatsappConfigId: validatedWhatsappConfigId,
            contentText:
              typeof body.content_text === 'string' ? body.content_text : '',
            directSendCategory:
              typeof body.direct_send_category === 'string'
                ? body.direct_send_category
                : '',
            directSendTemplateName:
              typeof body.direct_send_template_name === 'string'
                ? body.direct_send_template_name
                : undefined,
            clientRequestId:
              typeof body.client_request_id === 'string'
                ? body.client_request_id
                : '',
          })
        : await initiateConversationWithTemplate(supabase, {
            accountId,
            userId,
            contactId:
              typeof body.contact_id === 'string' ? body.contact_id : undefined,
            phone: typeof body.phone === 'string' ? body.phone : undefined,
            name: typeof body.name === 'string' ? body.name : undefined,
            conversationId: conversationIdInput || undefined,
            whatsappConfigId: validatedWhatsappConfigId,
            templateId:
              typeof body.template_id === 'string' ? body.template_id : '',
            clientRequestId:
              typeof body.client_request_id === 'string'
                ? body.client_request_id
                : '',
            templateMessageParams: body.template_message_params,
            acknowledgeRecipientRestriction:
              body.acknowledge_recipient_restriction === true,
          });

      return NextResponse.json({
        success: true,
        conversation_id: result.conversationId,
        contact_id: result.contactId,
        message_id: result.messageId,
        whatsapp_message_id: result.whatsappMessageId,
        contact_created: result.contactCreated,
        conversation_created: result.conversationCreated,
        deduplicated: result.deduplicated,
      });
    } catch (error) {
      if (error instanceof SendMessageError) {
        console.error('[initiate-conversation] controlled send failure:', {
          code: error.code,
          status: error.status,
        });
        return NextResponse.json(
          { error: publicSendError(error, isDirectSend), code: error.code },
          { status: error.status }
        );
      }
      throw error;
    }
  } catch (error) {
    return toErrorResponse(error);
  }
}
