import type { Conversation, Contact, Tag } from "@/types";

/**
 * Conversation select that embeds the contact plus its tags, so the Inbox
 * can filter conversations by contact tag without a second round-trip.
 * `contact_tags(tags(*))` returns the join rows; {@link normalizeConversation}
 * flattens them onto `contact.tags`.
 */
export const CONVERSATION_SELECT =
  "*, contact:contacts(*, contact_tags(tags(*))), group:whatsapp_groups(*)";

/** Raw shape returned by {@link CONVERSATION_SELECT} before flattening. */
type RawContact = Contact & { contact_tags?: { tags: Tag | null }[] };
type RawConversation = Omit<Conversation, "contact"> & {
  contact?: RawContact | null;
};

/**
 * Flatten the embedded `contact_tags(tags(*))` join into `contact.tags`.
 * Safe to call on rows fetched with {@link CONVERSATION_SELECT}; a row with
 * no contact (e.g. a freshly-inserted conversation) passes through untouched.
 */
export function normalizeConversation(raw: RawConversation): Conversation {
  const rawContact = raw.contact;
  if (!rawContact) return raw as Conversation;

  const { contact_tags, ...contact } = rawContact;
  return {
    ...raw,
    contact: {
      ...contact,
      tags: (contact_tags ?? [])
        .map((ct) => ct.tags)
        .filter((t): t is Tag => t != null),
    },
  };
}

export function normalizeConversations(
  rows: RawConversation[],
): Conversation[] {
  return rows.map(normalizeConversation);
}

/**
 * Postgres DESC ordering puts NULLs first (nulls rank larger than any
 * value), which is what the conversation list query produces — never-
 * messaged conversations sort above everything else. The merge below
 * re-sorts client-side and must match that ordering exactly or rows
 * would jump around when a background completion lands.
 */
function compareByLastMessageDesc(a: Conversation, b: Conversation): number {
  const ta = a.last_message_at;
  const tb = b.last_message_at;
  if (ta == null && tb == null) return a.id.localeCompare(b.id);
  if (ta == null) return -1;
  if (tb == null) return 1;
  const byTs = tb.localeCompare(ta);
  // The list query orders by (last_message_at desc, id asc) so the
  // chunked completion pages are stable — the merge sort must match
  // exactly or rows shuffle when a background chunk lands.
  return byTs !== 0 ? byTs : a.id.localeCompare(b.id);
}

/**
 * Union-merge two conversation snapshots by id, re-sorted by
 * last_message_at desc. Incoming rows win on overlap: they are the
 * fresher authoritative DB read, while rows only in `existing` survive
 * untouched (realtime-inserted rows, or newer rows outside the
 * incoming fetch window).
 *
 * The acknowledged race — a realtime patch landing while the incoming
 * fetch was in flight gets overwritten — is identical to the semantics
 * the inbox always had with full-list replacement fetches, and
 * self-corrects on the next resync.
 *
 * Used by the two-tier inbox load: the background completion window
 * merges into the already-rendered first page this way, so realtime
 * updates applied in the meantime are never lost wholesale.
 */
export function mergeConversations(
  existing: Conversation[],
  incoming: Conversation[],
): Conversation[] {
  const byId = new Map<string, Conversation>();
  for (const c of existing) byId.set(c.id, c);
  for (const c of incoming) byId.set(c.id, c);
  return [...byId.values()].sort(compareByLastMessageDesc);
}

export interface ContactFilters {
  /** Tag ids; a conversation matches if its contact has ANY of them (OR). */
  tagIds: string[];
  /** Exact company match, or null for no company filter. */
  company: string | null;
}

/**
 * Whether a conversation passes the contact-based Inbox filters (issue #272).
 * Empty `tagIds` and null `company` are no-ops, so the default (no filters)
 * always matches. Tags use OR logic, consistent with Broadcast audiences.
 */
export function matchesContactFilters(
  conversation: Conversation,
  { tagIds, company }: ContactFilters,
): boolean {
  if (tagIds.length > 0) {
    const contactTagIds = conversation.contact?.tags ?? [];
    if (!contactTagIds.some((t) => tagIds.includes(t.id))) return false;
  }

  if (company !== null && conversation.contact?.company?.trim() !== company) {
    return false;
  }

  return true;
}
