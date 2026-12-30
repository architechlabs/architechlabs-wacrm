// ============================================================
// Outbound message send — the core that both the dashboard's
// `/api/whatsapp/send` route and the public `/api/v1/messages`
// endpoint call.
//
// Given a conversation and message params, this:
//   1. validates the params for the message type,
//   2. loads the conversation + contact + WhatsApp config,
//   3. sends to Meta (with phone-variant retry + contact auto-fix),
//   4. persists the message + updates the conversation,
//   5. pauses any active Flow run for the contact (agent stepped in).
//
// It is transport-agnostic: it takes a `SupabaseClient` and an
// `accountId` and throws `SendMessageError` on failure. The callers
// own auth, rate-limiting, body parsing, and mapping the error to
// their respective response shapes (internal `{ error }` vs the v1
// envelope). Behaviour is identical to the original inline route —
// this is a straight extraction so the public endpoint can reuse it
// without duplicating ~250 lines of Meta plumbing.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';

import {
  sendTextMessage,
  sendTemplateMessage,
  sendMediaMessage,
  sendInteractiveButtons,
  sendInteractiveList,
  type MediaKind,
} from '@/lib/whatsapp/meta-api';
import {
  validateInteractivePayload,
  interactivePayloadPreviewText,
  type InteractiveMessagePayload,
} from '@/lib/whatsapp/interactive';
import { decrypt, encrypt, isLegacyFormat } from '@/lib/whatsapp/encryption'
import { resolveWhatsAppConfig, WhatsAppConfigLookupError } from '@/lib/whatsapp/resolve-config';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import {
  sanitizePhoneForMeta,
  isValidE164,
  phoneVariants,
  isRecipientNotAllowedError,
} from '@/lib/whatsapp/phone-utils';
import type { MessageTemplate } from '@/types';
import {
  resolveTemplateRow,
  templateBodyParams,
  templateContentText,
} from '@/lib/whatsapp/template-body';
import {
  DeliveryRestrictionLookupError,
  findTemplateDeliveryRestriction,
  RECIPIENT_RETRY_ACKNOWLEDGEMENT_CODE,
  RECIPIENT_DELIVERY_RESTRICTION_MESSAGE,
} from '@/lib/whatsapp/delivery-errors';
import { bindStickyRoute } from '@/lib/whatsapp/sticky-routing';

export const MEDIA_KINDS = ['image', 'video', 'document', 'audio'] as const;
export const VALID_MESSAGE_TYPES = [
  'text',
  'template',
  'interactive',
  ...MEDIA_KINDS,
] as const;

/**
 * Typed failure with a machine `code` and a suggested HTTP `status`.
 * Callers map it to their own response shape (`toErrorResponse` for
 * the dashboard route, the v1 envelope for the public endpoint).
 */
export class SendMessageError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = 'SendMessageError';
    this.code = code;
    this.status = status;
  }
}

export interface SendMessageParams {
  conversationId: string;
  messageType: string;
  contentText?: string | null;
  mediaUrl?: string | null;
  filename?: string | null;
  templateName?: string | null;
  templateLanguage?: string | null;
  /** Legacy positional body params (only used if messageParams.body unset). */
  templateParams?: string[];
  /** Structured template params (header/body/buttons). */
  templateMessageParams?: unknown;
  /** Structured payload for `messageType === 'interactive'`. */
  interactivePayload?: InteractiveMessagePayload | null;
  replyToMessageId?: string | null;
  /** Pre-created idempotency row used by conversation initiation. */
  reservedMessageId?: string | null;
  /** CRM user sending this outbound message (used for sticky routing). */
  sentByUserId?: string | null;
  /** Meta Direct Send category (`'utility'` only). Allows business-initiated text messages outside the 24h window. */
  directSendCategory?: string | null;
  /** Optional business-named template attribution for Direct Send utility messages (`^[a-z0-9_]+$`, max 512 chars). */
  directSendTemplateName?: string | null;
}

export interface SendMessageResult {
  /** Our `messages.id` (the persisted row). */
  messageId: string;
  /** Meta's `wamid` for the delivered message. */
  whatsappMessageId: string;
}

/**
 * Send a message in an existing conversation and persist it.
 *
 * `db` may be an RLS-scoped user client (dashboard) or the service-
 * role client (public API) — every query is filtered by `accountId`
 * either way, so tenancy holds regardless of which client is passed.
 */
/**
 * Validate the message-shape params (type, required content, caption
 * cap) independently of any DB state, throwing `SendMessageError` on a
 * bad payload. Exported so a caller can reject a malformed request
 * *before* it finds-or-creates a contact/conversation — otherwise an
 * invalid payload leaves an orphan empty conversation behind. The send
 * core calls this too, so validation can't be skipped.
 */
export function validateSendMessageParams(params: {
  messageType: string;
  contentText?: string | null;
  mediaUrl?: string | null;
  templateName?: string | null;
  interactivePayload?: InteractiveMessagePayload | null;
  directSendCategory?: string | null;
  directSendTemplateName?: string | null;
}): void {
  const {
    messageType,
    contentText,
    mediaUrl,
    templateName,
    interactivePayload,
    directSendCategory,
    directSendTemplateName,
  } = params;

  if (!messageType) {
    throw new SendMessageError('bad_request', 'message_type is required', 400);
  }

  const isMediaKind = (MEDIA_KINDS as readonly string[]).includes(messageType);

  if (!(VALID_MESSAGE_TYPES as readonly string[]).includes(messageType)) {
    throw new SendMessageError(
      'bad_request',
      `Unsupported message_type "${messageType}"`,
      400
    );
  }

  if (messageType === 'text' && !contentText) {
    throw new SendMessageError(
      'bad_request',
      'content_text is required for text messages',
      400
    );
  }

  if (messageType === 'template' && !templateName) {
    throw new SendMessageError(
      'bad_request',
      'template_name is required for template messages',
      400
    );
  }

  // Interactive: validate the full structured payload against Meta's
  // limits up front so a bad payload 400s before we touch Meta.
  if (messageType === 'interactive') {
    const result = validateInteractivePayload(interactivePayload);
    if (!result.ok) {
      throw new SendMessageError('bad_request', result.error, 400);
    }
  }

  if (isMediaKind && !mediaUrl) {
    throw new SendMessageError(
      'bad_request',
      `media_url is required for ${messageType} messages`,
      400
    );
  }

  // Meta caps media captions at 1024 chars (audio carries none).
  if (
    isMediaKind &&
    messageType !== 'audio' &&
    typeof contentText === 'string' &&
    contentText.length > 1024
  ) {
    throw new SendMessageError(
      'bad_request',
      'Caption exceeds the 1024-character limit',
      400
    );
  }

  if (directSendCategory !== undefined && directSendCategory !== null && directSendCategory !== '') {
    if (directSendCategory !== 'utility') {
      throw new SendMessageError(
        'bad_request',
        'direct_send_category must be "utility"',
        400
      );
    }
    if (messageType !== 'text') {
      throw new SendMessageError(
        'bad_request',
        'Direct Send is only supported for text messages',
        400
      );
    }
  }

  if (directSendTemplateName !== undefined && directSendTemplateName !== null && directSendTemplateName !== '') {
    if (directSendCategory !== 'utility') {
      throw new SendMessageError(
        'bad_request',
        'direct_send_template_name requires direct_send_category to be "utility"',
        400
      );
    }
    if (
      directSendTemplateName.length > 512 ||
      !/^[a-z0-9_]+$/.test(directSendTemplateName)
    ) {
      throw new SendMessageError(
        'bad_request',
        'direct_send_template_name must use only lowercase letters, numbers, and underscores (max 512 chars)',
        400
      );
    }
  }
}

/**
 * Fail closed before Meta is called when an identical template's latest
 * recorded outcome is a non-retryable recipient restriction.
 */
export async function enforceTemplateDeliveryRestriction(
  db: SupabaseClient,
  conversationId: string,
  templateName: string,
  acknowledged = false
): Promise<void> {
  let restriction;
  try {
    restriction = await findTemplateDeliveryRestriction(
      db,
      conversationId,
      templateName
    );
  } catch (error) {
    if (error instanceof DeliveryRestrictionLookupError) {
      throw new SendMessageError(
        'db_error',
        'Could not verify whether this template can be sent safely',
        500
      );
    }
    throw error;
  }

  if (restriction && !restriction.retryableImmediately && !acknowledged) {
    throw new SendMessageError(
      RECIPIENT_RETRY_ACKNOWLEDGEMENT_CODE,
      RECIPIENT_DELIVERY_RESTRICTION_MESSAGE,
      409
    );
  }
}

export async function sendMessageToConversation(
  db: SupabaseClient,
  accountId: string,
  params: SendMessageParams
): Promise<SendMessageResult> {
  const {
    conversationId,
    messageType,
    contentText,
    mediaUrl,
    filename,
    templateName,
    templateLanguage,
    templateParams,
    templateMessageParams,
    interactivePayload,
    replyToMessageId,
    reservedMessageId,
    directSendCategory,
    directSendTemplateName,
  } = params;

  if (!conversationId) {
    throw new SendMessageError(
      'bad_request',
      'conversation_id is required',
      400
    );
  }

  const normalizedDirectSendCategory =
    directSendCategory === 'utility' ? 'utility' : undefined;
  const normalizedDirectSendTemplateName =
    typeof directSendTemplateName === 'string' && directSendTemplateName.trim()
      ? directSendTemplateName.trim()
      : undefined;

  validateSendMessageParams({
    messageType,
    contentText,
    mediaUrl,
    templateName,
    interactivePayload,
    directSendCategory,
    directSendTemplateName: normalizedDirectSendTemplateName,
  });

  const isMediaKind = (MEDIA_KINDS as readonly string[]).includes(messageType);

  // Conversation + contact or group, account-scoped.
  const { data: conversation, error: convError } = await db
    .from('conversations')
    .select('*, contact:contacts(*), group:whatsapp_groups(*)')
    .eq('id', conversationId)
    .eq('account_id', accountId)
    .single();

  if (convError || !conversation) {
    throw new SendMessageError('not_found', 'Conversation not found', 404);
  }

  const isGroup = Boolean(conversation.group_id);
  const group = conversation.group as {
    id: string;
    meta_group_id: string;
    status: string;
    whatsapp_config_id: string;
  } | null;

  if (isGroup) {
    if (!group?.meta_group_id) {
      throw new SendMessageError(
        'not_found',
        'WhatsApp group not found for this conversation',
        404
      );
    }
    if (group.status !== 'active') {
      throw new SendMessageError(
        'group_inactive',
        `Cannot send messages to a ${group.status} group`,
        409
      );
    }
    if (messageType === 'interactive') {
      throw new SendMessageError(
        'unsupported_group_message_type',
        'Interactive messages are not supported in WhatsApp groups',
        400
      );
    }
  }

  // Initiation owns the same check before it creates its reservation row.
  // All other server-side template paths are enforced here before Meta.
  if (!isGroup && messageType === 'template' && templateName && !reservedMessageId) {
    await enforceTemplateDeliveryRestriction(db, conversationId, templateName);
  }

  const contact = conversation.contact;
  let sanitizedPhone = '';
  if (!isGroup) {
    if (!contact?.phone) {
      throw new SendMessageError(
        'bad_request',
        'Contact phone number not found',
        400
      );
    }

    sanitizedPhone = sanitizePhoneForMeta(contact.phone);
    if (!isValidE164(sanitizedPhone)) {
      throw new SendMessageError(
        'bad_request',
        'Invalid phone number format',
        400
      );
    }
  }

  // The conversation's line, then the contact's line, then the default.
  let config
  try {
    config = await resolveWhatsAppConfig(db, {
      accountId,
      conversationId,
      contactId: contact?.id,
    })
    // Chat-scoped assignee (migration 110): the conversation was already
    // loaded through RLS above (line access or assignment), but the line's
    // whatsapp_config row is not visible without a line grant — resolve
    // that line's config with the service-role client.
    if (!config && conversation.whatsapp_config_id) {
      config = await resolveWhatsAppConfig(supabaseAdmin(), {
        accountId,
        configId: conversation.whatsapp_config_id,
      })
    }
  } catch (err) {
    if (err instanceof WhatsAppConfigLookupError) {
      throw new SendMessageError(
        'whatsapp_config_unavailable',
        'Saved WhatsApp settings could not be loaded. Please retry later; do not reconfigure your credentials.',
        503,
      )
    }
    throw err
  }
  if (!config) {
    throw new SendMessageError(
      'whatsapp_not_configured',
      'WhatsApp not configured. Please set up your WhatsApp integration first.',
      400
    );
  }

  if (config.billing_paused) {
    throw new SendMessageError(
      'billing_paused',
      config.billing_pause_reason
        ? `Outbound messaging is paused for this line: ${config.billing_pause_reason}`
        : 'Outbound messaging is paused for this line due to billing. Contact your administrator.',
      402
    );
  }

  const accessToken = decrypt(config.access_token);

  // Self-heal legacy CBC ciphertexts. Fire-and-forget; idempotent.
  if (isLegacyFormat(config.access_token)) {
    void db
      .from('whatsapp_config')
      .update({ access_token: encrypt(accessToken) })
      .eq('id', config.id)
      .then(({ error }: { error: { message: string } | null }) => {
        if (error) {
          console.warn(
            '[send-message] access_token GCM upgrade failed:',
            error.message
          );
        }
      });
  }

  // Resolve the reply target to its Meta message_id. The parent must
  // belong to this same conversation — otherwise a caller could quote
  // messages they can't see by guessing UUIDs.
  let contextMessageId: string | undefined;
  if (replyToMessageId) {
    const { data: parent, error: parentError } = await db
      .from('messages')
      .select('message_id, conversation_id')
      .eq('id', replyToMessageId)
      .eq('conversation_id', conversationId)
      .maybeSingle();

    if (parentError || !parent) {
      throw new SendMessageError(
        'bad_request',
        'reply_to_message_id not found in this conversation',
        400
      );
    }
    if (!parent.message_id) {
      console.warn(
        '[send-message] reply target has no Meta message_id; sending without context'
      );
    } else {
      contextMessageId = parent.message_id;
    }
  }

  // Template row — needed for the send-builder's header + button
  // components AND for the body we persist. The lookup tolerates the
  // en / en_US split so a caller that omits the language still resolves
  // a row (see resolveTemplateRow).
  let templateRow: MessageTemplate | null = null;
  let sendLanguage = templateLanguage || 'en_US';
  if (messageType === 'template' && templateName) {
    const resolved = await resolveTemplateRow(
      db,
      accountId,
      templateName,
      templateLanguage,
      config.waba_id,
    );
    if (resolved.malformed) {
      throw new SendMessageError(
        'template_malformed',
        'Template row is malformed locally — run "Sync from Meta" in Settings to repair it.',
        500
      );
    }
    templateRow = resolved.row;
    sendLanguage = resolved.language;
  }

  const recipientType = isGroup ? ('group' as const) : ('individual' as const);

  const attempt = async (target: string): Promise<string> => {
    if (messageType === 'template') {
      const result = await sendTemplateMessage({
        phoneNumberId: config.phone_number_id,
        accessToken,
        to: target,
        recipientType,
        templateName: templateName!,
        language: sendLanguage,
        template: templateRow ?? undefined,
        messageParams: templateMessageParams ?? undefined,
        params: templateParams || [],
        contextMessageId,
      });
      return result.messageId;
    }
    if (isMediaKind) {
      const result = await sendMediaMessage({
        phoneNumberId: config.phone_number_id,
        accessToken,
        to: target,
        recipientType,
        kind: messageType as MediaKind,
        link: mediaUrl!,
        caption: contentText || undefined,
        filename: filename || undefined,
        contextMessageId,
      });
      return result.messageId;
    }
    if (messageType === 'interactive') {
      const p = interactivePayload!;
      if (p.kind === 'buttons') {
        const result = await sendInteractiveButtons({
          phoneNumberId: config.phone_number_id,
          accessToken,
          to: target,
          bodyText: p.body,
          headerText: p.header || undefined,
          footerText: p.footer || undefined,
          buttons: p.buttons,
          contextMessageId,
        });
        return result.messageId;
      }
      const result = await sendInteractiveList({
        phoneNumberId: config.phone_number_id,
        accessToken,
        to: target,
        bodyText: p.body,
        buttonLabel: p.button_label,
        headerText: p.header || undefined,
        footerText: p.footer || undefined,
        sections: p.sections,
        contextMessageId,
      });
      return result.messageId;
    }
    const result = await sendTextMessage({
      phoneNumberId: config.phone_number_id,
      accessToken,
      to: target,
      recipientType,
      text: contentText!,
      contextMessageId,
      category: normalizedDirectSendCategory,
      directSendConfig: normalizedDirectSendTemplateName
        ? { template_name: normalizedDirectSendTemplateName }
        : undefined,
    });
    return result.messageId;
  };

  // Send via Meta — for groups, send directly to meta_group_id; for 1:1
  // contacts, retry across phone-number variants if Meta rejects with
  // "recipient not in allowed list" and persist a working variant back.
  let waMessageId = '';
  let workingPhone = sanitizedPhone;
  try {
    if (isGroup && group) {
      waMessageId = await attempt(group.meta_group_id);
    } else {
      const variants = phoneVariants(sanitizedPhone);
      let lastError: unknown = null;

      for (const variant of variants) {
        try {
          waMessageId = await attempt(variant);
          workingPhone = variant;
          lastError = null;
          break;
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          if (!isRecipientNotAllowedError(message)) {
            throw err;
          }
          lastError = err;
          console.warn(
            `[send-message] variant "${variant}" rejected by Meta, trying next…`
          );
        }
      }

      if (lastError) throw lastError;
    }
  } catch (err) {
    if (reservedMessageId) {
      // Mark the reservation failed so it can't ghost as 'sending'
      // forever — a stuck row would later misreport a deliberate retry
      // as duplicate_in_progress. Messages UPDATE requires inbox.manage
      // under sticky-route RLS, so a non-manager's scoped client writes
      // zero rows here; fall back to the service role exactly like the
      // success-path persistence below.
      let { data: failedRow, error: failUpdateError } = await db
        .from('messages')
        .update({ status: 'failed' })
        .eq('id', reservedMessageId)
        .eq('conversation_id', conversationId)
        .select('id')
        .maybeSingle();
      if (failUpdateError || !failedRow) {
        const fallback = await supabaseAdmin()
          .from('messages')
          .update({ status: 'failed' })
          .eq('id', reservedMessageId)
          .eq('conversation_id', conversationId)
          .select('id')
          .maybeSingle();
        failedRow = fallback.data;
        failUpdateError = fallback.error;
      }
      if (failUpdateError || !failedRow) {
        console.error('[send-message] failed-status writeback failed:', {
          code: failUpdateError?.code ?? 'missing_row',
          reservedMessageId,
        });
      }
    }
    const message =
      err instanceof Error ? err.message : 'Unknown Meta API error';
    console.error('[send-message] Meta send failed for all variants:', message);
    throw new SendMessageError('meta_error', `Meta API error: ${message}`, 502);
  }

  if (!isGroup && contact && workingPhone !== sanitizedPhone) {
    console.log(
      `[send-message] Auto-corrected contact phone: ${sanitizedPhone} → ${workingPhone}`
    );
    await db
      .from('contacts')
      .update({ phone: workingPhone })
      .eq('id', contact.id);
  }

  // Persist the sent message. Field names MUST match the messages
  // schema (see 001_initial_schema.sql).
  // Interactive messages persist the body as content_text (so the
  // conversation-list preview reads sensibly) plus the full structured
  // payload so the thread can re-render the buttons / rows.
  //
  // Templates persist the *substituted* body. The composer pre-renders
  // and posts it as contentText; every other caller (the public API,
  // most importantly) sends none, and storing null there left the
  // Inbox rendering an empty bubble — issue #483.
  const persistedText =
    messageType === 'interactive'
      ? interactivePayload!.body
      : messageType === 'template'
        ? templateContentText(
            templateRow,
            templateBodyParams(templateParams, templateMessageParams),
            contentText
          )
        : (contentText ?? null);

  const messagePayload = {
    conversation_id: conversationId,
    sender_type: 'agent',
    content_type: messageType,
    content_text: persistedText,
    media_url: mediaUrl || null,
    template_name: templateName || null,
    interactive_payload:
      messageType === 'interactive' ? interactivePayload : null,
    message_id: waMessageId,
    status: 'sent',
    reply_to_message_id: replyToMessageId || null,
    ...(params.sentByUserId ? { sent_by_user_id: params.sentByUserId } : {}),
  };

  const persistence = reservedMessageId
    ? db
        .from('messages')
        .update(messagePayload)
        .eq('id', reservedMessageId)
        .eq('conversation_id', conversationId)
        .select()
        .single()
    : db.from('messages').insert(messagePayload).select().single();

  let { data: messageRecord, error: msgError } = await persistence;

  // Meta has accepted the message at this point. If a user-scoped client
  // cannot finalize its own reserved row, retry only that row server-side so
  // the wamid remains available for delivery-status webhook reconciliation.
  if ((msgError || !messageRecord) && reservedMessageId) {
    const fallback = await supabaseAdmin()
      .from('messages')
      .update(messagePayload)
      .eq('id', reservedMessageId)
      .eq('conversation_id', conversationId)
      .select()
      .single();
    messageRecord = fallback.data;
    msgError = fallback.error;
  }

  if (msgError || !messageRecord) {
    console.error('[send-message] sent-message persistence failed:', {
      code: msgError?.code ?? 'missing_row',
      conversationId,
      reservedMessageId: reservedMessageId ?? undefined,
    });
    throw new SendMessageError(
      'db_error',
      'Message sent to Meta but failed to save safely',
      500
    );
  }

  const lastMessageText =
    messageType === 'interactive'
      ? interactivePayloadPreviewText(interactivePayload!)
      : persistedText || `[${messageType}]`;

  await db
    .from('conversations')
    .update({
      last_message_text: lastMessageText,
      last_message_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq('id', conversationId);

  if (!isGroup && contact && params.sentByUserId && conversation.whatsapp_config_id) {
    await bindStickyRoute(supabaseAdmin(), {
      accountId,
      whatsappConfigId: conversation.whatsapp_config_id,
      contactId: contact.id,
      conversationId,
      userId: params.sentByUserId,
      source: 'direct',
      sourceMessageId: messageRecord.id,
    });
  }

  // Pause any active Flow run for this contact — the agent stepping in
  // is the strongest "yield, human is here" signal. Best-effort.
  if (!isGroup && contact) {
    try {
      const { error: pauseErr } = await supabaseAdmin()
        .from('flow_runs')
        .update({
          status: 'paused_by_agent',
          ended_at: new Date().toISOString(),
          end_reason: 'agent_replied',
        })
        .eq('account_id', accountId)
        .eq('contact_id', contact.id)
        .eq('status', 'active');
      if (pauseErr) {
        console.error('[flows] pause-on-agent-send failed:', pauseErr.message);
      }
    } catch (err) {
      console.error(
        '[flows] pause-on-agent-send threw:',
        err instanceof Error ? err.message : err
      );
    }
  }

  return { messageId: messageRecord.id, whatsappMessageId: waMessageId };
}
