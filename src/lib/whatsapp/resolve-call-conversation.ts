// ============================================================
// Resolve (or create) the conversation a direct voice call needs.
//
// Calling a typed number from the New Message dialog has no
// `conversation_id` yet — this helper finds the contact (by id or by
// phone dedupe) and its conversation, creating both on the selected
// line when the number is new. Same conventions as every other
// write path: one conversation per (account, contact), contact phone
// dedupe via `findExistingContact`, and `resolveConversationByPhone`
// for the create side.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';

import { findExistingContact } from '@/lib/contacts/dedupe';
import { sanitizePhoneForMeta, isValidE164 } from '@/lib/whatsapp/phone-utils';
import { SendMessageError } from '@/lib/whatsapp/send-message';
import { resolveConversationByPhone } from '@/lib/whatsapp/resolve-conversation';

export interface ResolveCallConversationParams {
  accountId: string;
  userId: string;
  phone?: string;
  name?: string;
  contactId?: string;
  /** Account-owned line to create the conversation on (requested or default). */
  requestedConfigId: string;
}

export interface ResolvedCallConversation {
  conversationId: string;
  contactId: string;
  /** Line the call must run on — the conversation's own line when it has one. */
  configId: string;
}

export async function resolveCallConversation(
  db: SupabaseClient,
  params: ResolveCallConversationParams,
): Promise<ResolvedCallConversation> {
  let contact: { id: string; phone: string; name?: string | null } | null = null;

  const contactId = params.contactId?.trim();
  if (contactId) {
    const { data } = await db
      .from('contacts')
      .select('id, phone, name')
      .eq('id', contactId)
      .eq('account_id', params.accountId)
      .maybeSingle();
    if (!data) {
      throw new SendMessageError('not_found', 'Contact not found', 404);
    }
    contact = data as { id: string; phone: string; name?: string | null };
  }

  const rawPhone = contact?.phone ?? params.phone ?? '';
  const sanitized = sanitizePhoneForMeta(rawPhone);
  if (!isValidE164(sanitized)) {
    throw new SendMessageError(
      'bad_request',
      'Enter a phone number with its country code.',
      400,
    );
  }

  if (!contact) {
    const existing = await findExistingContact(db, params.accountId, sanitized);
    if (existing) {
      contact = {
        id: existing.id,
        phone: existing.phone,
        name: existing.name ?? null,
      };
    }
  }

  // An existing conversation (on any line) wins — the call must run on
  // the line that owns the thread.
  if (contact) {
    const { data: conversation } = await db
      .from('conversations')
      .select('id, whatsapp_config_id')
      .eq('account_id', params.accountId)
      .eq('contact_id', contact.id)
      .limit(1)
      .maybeSingle();
    if (conversation) {
      const row = conversation as { id: string; whatsapp_config_id: string | null };
      return {
        conversationId: row.id,
        contactId: contact.id,
        configId: row.whatsapp_config_id || params.requestedConfigId,
      };
    }
  }

  // New contact (or a contact with no conversation yet): create on the
  // requested line, exactly like a first send would.
  const resolved = await resolveConversationByPhone(
    db,
    params.accountId,
    sanitized,
    params.name ?? null,
    params.userId,
    contact?.id ?? null,
    params.requestedConfigId,
  );
  return {
    conversationId: resolved.conversationId,
    contactId: resolved.contactId,
    configId: params.requestedConfigId,
  };
}
