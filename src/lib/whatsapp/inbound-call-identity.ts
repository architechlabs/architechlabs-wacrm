import type { SupabaseClient } from '@supabase/supabase-js';
import { findExistingContact } from '@/lib/contacts/dedupe';
import { normalizePhone } from '@/lib/whatsapp/phone-utils';

/**
 * Inbound caller-identity correlation.
 *
 * Simson's media bridge passes no caller metadata on the inbound media
 * socket (verified against production traffic — the only headers are the
 * signing set), so inbound voice_calls rows are born with
 * from_number='Unknown' and no contact/conversation link. Meta, however,
 * delivers `calls` webhook events for the same call — connect at call
 * start, terminate at end — and those carry the caller's number in
 * `from`. There is no shared identifier between the two worlds (the
 * Simson media session UUID and Meta's wacid never meet), so correlation
 * is time-based: the newest still-unidentified inbound row on the called
 * line within a window around the event is the same call with very high
 * confidence — concurrent inbound calls on one line are rare, and every
 * event in the call repeats the backfill attempt, so a miss simply means
 * the next event retries.
 */

/** Rows created this long before the event still count as the same call. */
export const BACKFILL_WINDOW_BEFORE_MS = 10 * 60 * 1000;
/** Rows created shortly AFTER the event too — the connect event can beat
    the media socket (and thus the row) by a second or two. */
export const BACKFILL_WINDOW_AFTER_MS = 60 * 1000;

export interface MetaCallEvent {
  id?: string;
  from?: string;
  to?: string;
  event?: string;
  timestamp?: string;
  direction?: string;
  /**
   * `biz_payload` from the wa.me/call deep link the caller tapped, echoed
   * back on connect/terminate events (WhatsApp client 2.25.27+). Doubles
   * as the call's source label and — when it exactly matches a department
   * slug — its department routing key.
   */
  deeplink_payload?: string;
  /** Same idea for click-to-WhatsApp-ad originated calls. */
  cta_payload?: string;
}

/** Defensively extract the calls[] entries from a webhook change value. */
export function parseMetaCallEvents(value: unknown): MetaCallEvent[] {
  if (!value || typeof value !== 'object') return [];
  const calls = (value as { calls?: unknown }).calls;
  if (!Array.isArray(calls)) return [];
  return calls.filter(
    (c): c is MetaCallEvent => !!c && typeof c === 'object',
  );
}

/** True when a row created at `createdMs` can plausibly be the call this
    event (at `eventMs`) describes. */
export function inBackfillWindow(createdMs: number, eventMs: number): boolean {
  return (
    createdMs >= eventMs - BACKFILL_WINDOW_BEFORE_MS &&
    createdMs <= eventMs + BACKFILL_WINDOW_AFTER_MS
  );
}

interface ConversationRow {
  id: string;
  whatsapp_config_id: string | null;
}

/** Prefer the conversation on the called line; fall back to the latest
    1:1 conversation overall (rows arrive pre-sorted newest first). */
export function selectLinkableConversation(
  conversations: readonly ConversationRow[],
  lineConfigId: string,
): string | null {
  const onLine = conversations.find(
    (c) => c.whatsapp_config_id === lineConfigId,
  );
  return (onLine ?? conversations[0])?.id ?? null;
}

export type BackfillResult =
  | 'linked'
  | 'linked-unresolved-contact'
  | 'no-caller'
  | 'no-row'
  | 'error';

/**
 * Backfill caller identity onto the matching unidentified inbound
 * voice_calls row. Never overwrites a row that already has a real
 * from_number — the UPDATE itself is guarded on from_number='Unknown',
 * so repeated events for the same call are idempotent.
 */
export async function backfillInboundCallIdentity(
  db: SupabaseClient,
  config: { id: string; account_id: string },
  call: MetaCallEvent,
): Promise<BackfillResult> {
  const digits = normalizePhone(call.from ?? '');
  if (!digits) return 'no-caller';
  const callerE164 = `+${digits}`;
  const eventMs = call.timestamp
    ? Number(call.timestamp) * 1000
    : Date.now();
  if (!Number.isFinite(eventMs)) return 'no-caller';

  const sinceIso = new Date(eventMs - BACKFILL_WINDOW_BEFORE_MS).toISOString();
  const untilIso = new Date(eventMs + BACKFILL_WINDOW_AFTER_MS).toISOString();

  const { data: rows, error } = await db
    .from('voice_calls')
    .select('id, created_at')
    .eq('whatsapp_config_id', config.id)
    .eq('direction', 'inbound')
    .eq('from_number', 'Unknown')
    .gte('created_at', sinceIso)
    .lte('created_at', untilIso)
    .order('created_at', { ascending: false })
    .limit(1);

  if (error) return 'error';
  const row = rows?.[0];
  if (!row) return 'no-row';

  // Contact + conversation resolution — same semantics as the DO-side
  // linking: strict phone match in the account, then prefer the
  // conversation on the called line.
  const contact = await findExistingContact(db, config.account_id, callerE164);
  let contactId: string | null = null;
  let conversationId: string | null = null;
  if (contact) {
    contactId = contact.id;
    const { data: convs } = await db
      .from('conversations')
      .select('id, whatsapp_config_id')
      .eq('contact_id', contact.id)
      .eq('account_id', config.account_id)
      .is('group_id', null)
      .order('last_message_at', { ascending: false, nullsFirst: false })
      .order('created_at', { ascending: false })
      .limit(10);
    conversationId = selectLinkableConversation(
      (convs as ConversationRow[]) ?? [],
      config.id,
    );
  }

  const { error: updateError, count } = await db
    .from('voice_calls')
    .update(
      {
        from_number: callerE164,
        contact_id: contactId,
        conversation_id: conversationId,
        updated_at: new Date().toISOString(),
      },
      { count: 'exact' },
    )
    .eq('id', row.id)
    // The guard that makes every retry idempotent: a row already carrying
    // a real identity (Simson header, earlier event) is never overwritten.
    .eq('from_number', 'Unknown');

  if (updateError) return 'error';
  if (!count) return 'no-row'; // lost the race to another event — fine
  return contactId ? 'linked' : 'linked-unresolved-contact';
}
export type CallSourceResult =
  | 'saved'
  | 'no-payload'
  | 'no-row'
  | 'error';

/**
 * Backfill the deep-link source payload onto the matching inbound
 * voice_calls row, and — when the payload exactly matches a department
 * slug (case-insensitive) — link the call to that department.
 *
 * Deliberately separate from backfillInboundCallIdentity: Meta's connect
 * and terminate events can each carry identity but no payload (or vice
 * versa, and in either order), so the two concerns keep independent
 * idempotency guards — this one on deeplink_payload IS NULL, the
 * identity one on from_number='Unknown'. Whichever event carries the
 * payload writes it exactly once.
 */
export async function backfillInboundCallSource(
  db: SupabaseClient,
  config: { id: string; account_id: string },
  call: MetaCallEvent,
): Promise<CallSourceResult> {
  const payload = (call.deeplink_payload ?? call.cta_payload ?? '').trim();
  if (!payload) return 'no-payload';

  const eventMs = call.timestamp
    ? Number(call.timestamp) * 1000
    : Date.now();
  if (!Number.isFinite(eventMs)) return 'no-payload';

  const sinceIso = new Date(eventMs - BACKFILL_WINDOW_BEFORE_MS).toISOString();
  const untilIso = new Date(eventMs + BACKFILL_WINDOW_AFTER_MS).toISOString();

  const { data: rows, error } = await db
    .from('voice_calls')
    .select('id, created_at')
    .eq('whatsapp_config_id', config.id)
    .eq('direction', 'inbound')
    .is('deeplink_payload', null)
    .gte('created_at', sinceIso)
    .lte('created_at', untilIso)
    .order('created_at', { ascending: false })
    .limit(1);

  if (error) return 'error';
  const row = rows?.[0];
  if (!row) return 'no-row';

  // Department resolution: exact slug match, case-insensitive. The
  // payload is NOT slug-normalised — a non-slug payload ("instagram")
  // is still recorded as the source label but links no department.
  // Departments per account are few, so a plain JS compare beats
  // fighting ilike wildcard escaping.
  const { data: departments } = await db
    .from('departments')
    .select('id, slug')
    .eq('account_id', config.account_id);
  const lowered = payload.toLowerCase();
  const department = (departments ?? []).find(
    (d: { id: string; slug: string }) => d.slug.toLowerCase() === lowered,
  );

  const { error: updateError, count } = await db
    .from('voice_calls')
    .update(
      {
        deeplink_payload: payload,
        department_id: department?.id ?? null,
        updated_at: new Date().toISOString(),
      },
      { count: 'exact' },
    )
    .eq('id', row.id)
    // The guard that makes repeated events idempotent: the first event
    // to write the payload wins, later ones no-op.
    .is('deeplink_payload', null);

  if (updateError) return 'error';
  if (!count) return 'no-row'; // lost the race to another event — fine
  return 'saved';
}
