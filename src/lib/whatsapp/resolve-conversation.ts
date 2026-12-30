// ============================================================
// Resolve (or create) the conversation for a phone number.
//
// The dashboard composer always has a `conversation_id` in hand. The
// public API doesn't — an external automation knows a *phone number*,
// not an internal UUID. This helper bridges that: given an E.164
// phone, it finds-or-creates the contact and its conversation so the
// shared `sendMessageToConversation` core can run unchanged.
//
// It deliberately reuses the exact find-or-create logic the inbound
// webhook uses (the `findExistingContact` dedupe helper, the
// one-conversation-per-(account, contact) convention, the
// account_id-tenancy / user_id-audit split) so a contact created via
// the API is indistinguishable from one created by an inbound message.
//
// Audit user: created rows need a NOT NULL `user_id`. As with the
// webhook (where there's no logged-in human either), we attribute
// them to the WhatsApp config owner — a stable account-level default.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';

import {
  findExistingContact,
  isPhonePlaceholderName,
  isUniqueViolation,
} from '@/lib/contacts/dedupe';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { resolveWhatsAppConfig } from '@/lib/whatsapp/resolve-config';
import {
  countryCodeFromDisplayNumber,
  isValidE164,
  normalizeLocalPhoneInput,
  sanitizePhoneForMeta,
} from '@/lib/whatsapp/phone-utils';
import { SendMessageError } from '@/lib/whatsapp/send-message';
import { resolveAuditUserId, ContactError } from '@/lib/api/v1/contacts';

export interface ResolvedConversation {
  conversationId: string;
  contactId: string;
  /** True if this call created the contact (vs matched an existing one). */
  contactCreated: boolean;
  /** True if this call created the conversation (vs matched an existing one). */
  conversationCreated: boolean;
}

/**
 * Find or create the contact + conversation for `phone` within
 * `accountId`. Throws `SendMessageError` (shared with the send core,
 * so the route maps one error family) on a bad phone, a missing
 * WhatsApp config, or a DB failure.
 */
export async function resolveConversationByPhone(
  db: SupabaseClient,
  accountId: string,
  phone: string,
  name?: string | null,
  auditUserId?: string | null,
  preferredContactId?: string | null,
  whatsappConfigId?: string | null,
): Promise<ResolvedConversation> {
  const sanitizedInput = sanitizePhoneForMeta(phone);
  if (!isValidE164(sanitizedInput)) {
    throw new SendMessageError(
      'bad_request',
      "'to' must be a valid phone number in E.164 format (e.g. +14155550123)",
      400
    );
  }

  // Fail fast (and create nothing) when the account has no WhatsApp
  // connected — the same error the send would raise anyway.
  const config = await resolveWhatsAppConfig(db, { accountId, configId: whatsappConfigId }).catch(() => null);
  if (!config) {
    throw new SendMessageError(
      'whatsapp_not_configured',
      'WhatsApp not configured. Please set up your WhatsApp integration first.',
      400
    );
  }

  // Auto-prefix bare local numbers with the line's country code
  // ("9999966633" → "919999966633") so a manual send doesn't create a
  // second contact next to the Meta wa_id form of the same number.
  const sanitized = normalizeLocalPhoneInput(
    phone,
    countryCodeFromDisplayNumber(config.display_phone_number)
  );
  if (!isValidE164(sanitized)) {
    throw new SendMessageError(
      'bad_request',
      "'to' must be a valid phone number in E.164 format (e.g. +14155550123)",
      400
    );
  }

  // Audit user for created rows = the single account-wide default used
  // by every public-API write (see resolveAuditUserId), so a contact
  // created here is attributed identically to one created via
  // POST /api/v1/contacts. resolveAuditUserId throws ContactError only
  // if the owner can't be resolved — remap it to the send error family
  // the callers already handle.
  let ownerUserId = auditUserId ?? null;
  if (!ownerUserId) {
    try {
      ownerUserId = await resolveAuditUserId(db, accountId);
    } catch (err) {
      if (err instanceof ContactError) {
        throw new SendMessageError('db_error', err.message, err.status);
      }
      throw err;
    }
  }

  // ---- contact -------------------------------------------------
  let contactId: string;
  let contactCreated = false;

  const existing = preferredContactId
    ? { id: preferredContactId, name: null as string | null }
    : await findExistingContact(db, accountId, sanitized, config.id);
  if (existing) {
    contactId = existing.id;
    const existingName = existing.name?.trim() ?? '';
    const nameIsPhonePlaceholder = isPhonePlaceholderName(
      existingName,
      sanitized
    );
    if (
      name &&
      name !== existing.name &&
      (!existingName || nameIsPhonePlaceholder)
    ) {
      await db
        .from('contacts')
        .update({
          name,
          // Keep the optional name so the webhook can compose
          // "Profile name (optional name)" once the profile syncs.
          manual_name: name,
          updated_at: new Date().toISOString(),
        })
        .eq('id', existing.id);
    }
  } else {
    const { data: created, error: createErr } = await db
      .from('contacts')
      .insert({
        account_id: accountId,
        user_id: ownerUserId,
        phone: sanitized,
        name: name || sanitized,
        manual_name: name || null,
        whatsapp_config_id: config.id ?? null,
      })
      .select('id')
      .single();

    if (createErr || !created) {
      // Lost a race against a concurrent inbound/API create — the
      // unique index (migration 022) rejected the duplicate. Re-resolve.
      if (isUniqueViolation(createErr)) {
        const raced = await findExistingContact(db, accountId, sanitized, config.id);
        if (raced) {
          contactId = raced.id;
        } else {
          throw new SendMessageError(
            'db_error',
            'Failed to create contact',
            500
          );
        }
      } else {
        console.error(
          '[resolve-conversation] contact create error:',
          createErr
        );
        throw new SendMessageError('db_error', 'Failed to create contact', 500);
      }
    } else {
      contactId = created.id;
      contactCreated = true;
    }
  }

  // ---- conversation -------------------------------------------
  // One conversation per (account, contact) — same convention as the
  // webhook. Order oldest-first and take one row rather than
  // `.maybeSingle()`, which errors on ≥2 rows: if duplicates predate the
  // unique index (migration 036), we resolve to the canonical survivor
  // instead of falling through and creating yet another (issue #363).
  const conversation = await findOrCreateConversationRow(
    db,
    accountId,
    contactId,
    ownerUserId,
    config.id,
  );

  return {
    conversationId: conversation.id,
    contactId,
    contactCreated,
    conversationCreated: conversation.created,
  };
}

/**
 * Find (oldest-first) or create the single conversation for
 * `(accountId, contactId)`. Handles the unique-index race the same way
 * the inbound webhook does: on a 23505 from a concurrent create,
 * re-resolve the winning row rather than failing the send.
 */
async function findOrCreateConversationRow(
  db: SupabaseClient,
  accountId: string,
  contactId: string,
  ownerUserId: string,
  whatsappConfigId?: string | null,
): Promise<{ id: string; created: boolean }> {
  let lookup = db
    .from('conversations')
    .select('id')
    .eq('account_id', accountId)
    .eq('contact_id', contactId)
  if (whatsappConfigId) lookup = lookup.eq('whatsapp_config_id', whatsappConfigId)
  const { data: existing, error: findErr } = await lookup
    .order('created_at', { ascending: true })
    .limit(1);

  if (findErr) {
    console.error('[resolve-conversation] conversation lookup error:', findErr);
    throw new SendMessageError('db_error', 'Failed to resolve conversation', 500);
  }

  if (existing && existing.length > 0) {
    return { id: existing[0].id, created: false };
  }

  const { data: newConv, error: convErr } = await db
    .from('conversations')
    .insert({
      account_id: accountId,
      user_id: ownerUserId,
      contact_id: contactId,
      whatsapp_config_id: whatsappConfigId ?? null,
    })
    .select('id')
    .single();

  if (convErr || !newConv) {
    if (isUniqueViolation(convErr)) {
      let racedQuery = db
        .from('conversations')
        .select('id')
        .eq('account_id', accountId)
        .eq('contact_id', contactId)
      if (whatsappConfigId) racedQuery = racedQuery.eq('whatsapp_config_id', whatsappConfigId)
      const { data: raced } = await racedQuery
        .order('created_at', { ascending: true })
        .limit(1);
      if (raced && raced.length > 0) {
        return { id: raced[0].id, created: false };
      }

      // A unique violation with no visible winner means the row exists but
      // RLS hid it — under sticky routing, a conversation assigned to
      // another agent is invisible to the caller. Confirm with the service
      // role so the caller gets an honest 403 instead of a cryptic 500.
      let hiddenQuery = supabaseAdmin()
        .from('conversations')
        .select('id')
        .eq('account_id', accountId)
        .eq('contact_id', contactId)
      if (whatsappConfigId) hiddenQuery = hiddenQuery.eq('whatsapp_config_id', whatsappConfigId)
      const { data: hidden } = await hiddenQuery.limit(1);
      if (hidden && hidden.length > 0) {
        throw new SendMessageError(
          'conversation_not_accessible',
          'This conversation is assigned to another team member. Ask a manager to reassign it before messaging this contact.',
          403
        );
      }
    }
    console.error('[resolve-conversation] conversation create error:', convErr);
    throw new SendMessageError('db_error', 'Failed to create conversation', 500);
  }

  return { id: newConv.id, created: true };
}
