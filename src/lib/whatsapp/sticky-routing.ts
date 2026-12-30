import type { SupabaseClient } from '@supabase/supabase-js';

export type StickyRouteSource =
  | 'broadcast'
  | 'direct'
  | 'manual'
  | 'reply_context';

export interface BindStickyRouteParams {
  accountId: string;
  whatsappConfigId: string | null | undefined;
  contactId: string;
  conversationId: string;
  userId: string;
  source: StickyRouteSource;
  sourceBroadcastId?: string | null;
  sourceMessageId?: string | null;
  expiresAt?: string | null;
}

export interface ResolveInboundRouteParams {
  accountId: string;
  whatsappConfigId: string;
  contactId: string;
  conversationId: string;
  replyToMessageId?: string | null;
  currentAssignedAgentId?: string | null;
}

export interface ResolvedInboundRoute {
  userId: string | null;
  reason:
    | 'reply_context'
    | 'sticky_route'
    | 'existing_assignment'
    | 'recent_outbound'
    | 'unassigned';
}

/**
 * Verify that a candidate user is still an active member of the account
 * and still holds access to the given WhatsApp line (either via owner/admin
 * membership or an explicit `member_line_grants` row).
 *
 * Delegates to the `can_user_access_line` SECURITY DEFINER function, which
 * mirrors the membership branch of `can_access_line` — the RBAC logic lives
 * in one place (SQL) instead of being reimplemented here.
 *
 * Throws on RPC failure rather than returning false: an eligibility check
 * that errored must never be treated as "definitively ineligible", or a
 * transient failure would strip conversation assignments and delete sticky
 * routes (exactly what the broken `role`-column query did in production).
 */
export async function isEligibleLineUser(
  admin: SupabaseClient,
  accountId: string,
  whatsappConfigId: string,
  userId: string
): Promise<boolean> {
  const { data, error } = await admin.rpc('can_user_access_line', {
    p_account_id: accountId,
    p_line_id: whatsappConfigId,
    p_user_id: userId,
  });

  if (error) {
    throw new Error(`can_user_access_line failed: ${error.message}`);
  }

  return data === true;
}

/**
 * Conversation-aware eligibility for inbound routing: an active member who
 * holds access to the line OR is the conversation's assigned agent (a
 * chat-scoped assignee without a line grant). Delegates to the
 * `can_user_access_conversation` SECURITY DEFINER function (migration 110).
 *
 * Throws on RPC failure rather than returning false — a transient error must
 * never strip assignments or delete sticky routes.
 */
export async function isEligibleConversationUser(
  admin: SupabaseClient,
  accountId: string,
  conversationId: string,
  userId: string
): Promise<boolean> {
  const { data, error } = await admin.rpc('can_user_access_conversation', {
    p_account_id: accountId,
    p_conversation_id: conversationId,
    p_user_id: userId,
  });

  if (error) {
    throw new Error(`can_user_access_conversation failed: ${error.message}`);
  }

  return data === true;
}

/**
 * Bind (or update) the sticky route for `(accountId, whatsappConfigId, contactId)`
 * and synchronize `conversations.assigned_agent_id`.
 *
 * Uses the `upsert_sticky_route` SECURITY DEFINER RPC (service_role) so that
 * regular agents with `inbox.send` can claim sticky ownership on outbound sends
 * without needing `inbox.assign`.
 */
export async function bindStickyRoute(
  admin: SupabaseClient,
  params: BindStickyRouteParams
): Promise<void> {
  if (!params.whatsappConfigId || !params.userId) return;

  const { error } = await admin.rpc('upsert_sticky_route', {
    p_account_id: params.accountId,
    p_whatsapp_config_id: params.whatsappConfigId,
    p_contact_id: params.contactId,
    p_conversation_id: params.conversationId,
    p_user_id: params.userId,
    p_source: params.source,
    p_source_broadcast_id: params.sourceBroadcastId ?? null,
    p_source_message_id: params.sourceMessageId ?? null,
    p_expires_at: params.expiresAt ?? null,
  });

  if (error) {
    console.error('[sticky-routing] bindStickyRoute failed:', error.message);
  }
}

/**
 * Look up the CRM user who sent a specific outbound message (either via
 * `messages.sent_by_user_id` or, for legacy broadcast rows, `broadcasts.user_id`).
 */
async function resolveMessageSenderUserId(
  admin: SupabaseClient,
  conversationId: string,
  messageId: string
): Promise<{ userId: string | null; broadcastId: string | null }> {
  const { data: msg } = await admin
    .from('messages')
    .select('sent_by_user_id, broadcast_id, sender_type')
    .eq('id', messageId)
    .eq('conversation_id', conversationId)
    .maybeSingle();

  if (!msg || msg.sender_type !== 'agent') {
    return { userId: null, broadcastId: null };
  }

  if (msg.sent_by_user_id) {
    return { userId: msg.sent_by_user_id, broadcastId: msg.broadcast_id ?? null };
  }

  if (msg.broadcast_id) {
    const { data: broadcast } = await admin
      .from('broadcasts')
      .select('user_id')
      .eq('id', msg.broadcast_id)
      .maybeSingle();
    return {
      userId: broadcast?.user_id ?? null,
      broadcastId: msg.broadcast_id,
    };
  }

  return { userId: null, broadcastId: null };
}

/**
 * Resolve which CRM user should receive an inbound WhatsApp message on a
 * shared number, then persist the resolved assignment on the conversation.
 *
 * Resolution priority:
 *  1. Explicit reply-to context (`replyToMessageId`) -> sender of quoted/button-replied message.
 *  2. Active sticky route in `conversation_sticky_routes` for `(account, line, contact)`.
 *  3. Existing `conversation.assigned_agent_id`.
 *  4. Most recent outbound agent message on this conversation (legacy fallback).
 *  5. Unassigned (`null`) for organic / cold inbound messages.
 *
 * Every candidate is validated against `isEligibleConversationUser` (line
 * access OR assigned to this conversation) so replies never route to a
 * removed member or a user whose line grant was revoked, while a chat-scoped
 * assignee without a line grant keeps the thread.
 */
export async function resolveAndApplyInboundStickyRoute(
  admin: SupabaseClient,
  params: ResolveInboundRouteParams
): Promise<ResolvedInboundRoute> {
  const {
    accountId,
    whatsappConfigId,
    contactId,
    conversationId,
    replyToMessageId,
    currentAssignedAgentId,
  } = params;

  // 1. Explicit swipe-reply or template quick-reply button context
  if (replyToMessageId) {
    const { userId, broadcastId } = await resolveMessageSenderUserId(
      admin,
      conversationId,
      replyToMessageId
    );
    if (
      userId &&
      (await isEligibleConversationUser(admin, accountId, conversationId, userId))
    ) {
      await bindStickyRoute(admin, {
        accountId,
        whatsappConfigId,
        contactId,
        conversationId,
        userId,
        source: 'reply_context',
        sourceBroadcastId: broadcastId,
        sourceMessageId: replyToMessageId,
      });
      return { userId, reason: 'reply_context' };
    }
  }

  // 2. Active sticky route for (account, line, contact)
  const { data: sticky } = await admin
    .from('conversation_sticky_routes')
    .select('user_id, expires_at')
    .eq('account_id', accountId)
    .eq('whatsapp_config_id', whatsappConfigId)
    .eq('contact_id', contactId)
    .maybeSingle();

  if (sticky?.user_id) {
    const isExpired =
      sticky.expires_at != null && Date.parse(sticky.expires_at) <= Date.now();
    if (
      !isExpired &&
      (await isEligibleConversationUser(
        admin,
        accountId,
        conversationId,
        sticky.user_id
      ))
    ) {
      if (currentAssignedAgentId !== sticky.user_id) {
        await admin
          .from('conversations')
          .update({
            assigned_agent_id: sticky.user_id,
            updated_at: new Date().toISOString(),
          })
          .eq('id', conversationId)
          .eq('account_id', accountId);
      }
      return { userId: sticky.user_id, reason: 'sticky_route' };
    }
  }

  // 3. Existing conversation assignment
  if (
    currentAssignedAgentId &&
    (await isEligibleConversationUser(
      admin,
      accountId,
      conversationId,
      currentAssignedAgentId
    ))
  ) {
    await bindStickyRoute(admin, {
      accountId,
      whatsappConfigId,
      contactId,
      conversationId,
      userId: currentAssignedAgentId,
      source: 'manual',
    });
    return { userId: currentAssignedAgentId, reason: 'existing_assignment' };
  }

  // 4. Fallback: most recent outbound agent message on this conversation
  const { data: recentOutbound } = await admin
    .from('messages')
    .select('id, sent_by_user_id, broadcast_id')
    .eq('conversation_id', conversationId)
    .eq('sender_type', 'agent')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (recentOutbound) {
    let fallbackUserId: string | null = recentOutbound.sent_by_user_id ?? null;
    if (!fallbackUserId && recentOutbound.broadcast_id) {
      const { data: broadcast } = await admin
        .from('broadcasts')
        .select('user_id')
        .eq('id', recentOutbound.broadcast_id)
        .maybeSingle();
      fallbackUserId = broadcast?.user_id ?? null;
    }

    if (
      fallbackUserId &&
      (await isEligibleConversationUser(
        admin,
        accountId,
        conversationId,
        fallbackUserId
      ))
    ) {
      await bindStickyRoute(admin, {
        accountId,
        whatsappConfigId,
        contactId,
        conversationId,
        userId: fallbackUserId,
        source: recentOutbound.broadcast_id ? 'broadcast' : 'direct',
        sourceBroadcastId: recentOutbound.broadcast_id ?? null,
        sourceMessageId: recentOutbound.id,
      });
      return { userId: fallbackUserId, reason: 'recent_outbound' };
    }
  }

  // 5. Cold / organic inbound: leave unassigned so any user on the line can pick it up.
  if (currentAssignedAgentId) {
    // Previously assigned user is no longer eligible — clear assignment.
    await admin
      .from('conversations')
      .update({
        assigned_agent_id: null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', conversationId)
      .eq('account_id', accountId);
  }

  return { userId: null, reason: 'unassigned' };
}
