/**
 * Session-scoped cache for the Contacts landing view.
 *
 * Module-level so it survives client-side navigation — the contacts
 * page otherwise re-runs its 2-3 serial roundtrips (contacts page →
 * contact_tags → tags) behind a full-table spinner on every visit.
 *
 * Deliberately narrow: caches ONLY the landing view (page 0, empty
 * search, no tag filter) plus the tags map. Pagination, search, and
 * tag-filtered views always fetch live — they are explicit user
 * actions where a fetch is expected, and caching them would multiply
 * invalidation surface for no perceived win.
 *
 * Keyed by WhatsApp line (uuid, globally unique) since contact rows
 * are per-line in this schema. Revalidated in the background on every
 * mount — the cache exists purely for instant first paint.
 */

import type { Contact } from '@/types';
import type { ContactTagSummary } from '@/lib/contacts/contact-tags';

export type CachedContactRow = Omit<Contact, 'tags'> & {
  tags?: ContactTagSummary[];
};

export interface ContactsCacheEntry {
  contacts?: CachedContactRow[];
  totalCount?: number;
  tagsMap?: Record<string, ContactTagSummary>;
}

const cache = new Map<string, ContactsCacheEntry>();

export function readContactsCache(
  whatsappConfigId: string,
): ContactsCacheEntry | undefined {
  return cache.get(whatsappConfigId);
}

/** Shallow-merges into any existing entry — the contacts fetch and
 *  the tags fetch complete independently, so neither may clobber the
 *  other's section. */
export function writeContactsCache(
  whatsappConfigId: string,
  entry: ContactsCacheEntry,
): void {
  cache.set(whatsappConfigId, { ...cache.get(whatsappConfigId), ...entry });
}

/** Test-only escape hatch. */
export function clearContactsCacheForTests(): void {
  cache.clear();
}
