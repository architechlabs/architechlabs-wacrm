import type { SupabaseClient } from "@supabase/supabase-js";
import { normalizePhone, phonesMatch } from "@/lib/whatsapp/phone-utils";

/**
 * Contact de-duplication helpers, shared by the WhatsApp webhook, the
 * manual contact form, and CSV import so all paths agree on what
 * "same number" means (issue #212).
 *
 * The canonical key is `normalizePhone` (digits-only) — the same form
 * the DB stores in the generated `contacts.phone_normalized` column
 * and enforces unique per account. `phonesMatch` adds trunk-prefix
 * tolerance (last-8-digit match) for the softer "possible duplicate"
 * surfaces.
 */

/** Canonical de-dup key for a phone string (digits only). */
export function normalizeKey(phone: string): string {
  return normalizePhone(phone);
}

/** Minimal shape we need back from a contacts lookup. */
export interface ExistingContact {
  id: string;
  phone: string;
  name?: string | null;
  [key: string]: unknown;
}

export function matchContactByPhone<T extends { phone: string }>(
  candidates: readonly T[],
  phone: string,
): T | null {
  const normalized = normalizePhone(phone);
  if (!normalized) return null;

  const exact = candidates.find((contact) => normalizePhone(contact.phone) === normalized);
  if (exact) return exact;
  const matches = candidates.filter((contact) => phonesMatch(contact.phone, phone));
  return matches.length === 1 ? matches[0] : null;
}

export function isPhonePlaceholderName(
  name: string | null | undefined,
  phone: string,
): boolean {
  const normalizedName = normalizePhone(name ?? "");
  if (!normalizedName) return false;
  return phonesMatch(normalizedName, phone);
}

/**
 * Find an existing contact in `accountId` whose phone matches `phone`,
 * or null. Pre-filters in SQL by the last-8-digit suffix (so we don't
 * pull every contact), then applies the strict `phonesMatch` in JS on
 * the small candidate set — the exact approach the webhook has used.
 *
 * When `whatsappConfigId` is provided the search is scoped to that
 * WhatsApp line: contacts are one-per-line (migration 047), so an
 * inbound on line L must never match a contact that belongs to line M —
 * doing so used to create a conversation for the foreign contact on
 * the wrong line (duplicate threads for the same person). Omit the
 * config id to keep the account-wide search (call-identity paths).
 */
export async function findExistingContact(
  db: SupabaseClient,
  accountId: string,
  phone: string,
  whatsappConfigId?: string | null,
): Promise<ExistingContact | null> {
  const normalized = normalizePhone(phone);
  if (!normalized) return null;

  const suffix = normalized.length >= 8 ? normalized.slice(-8) : normalized;

  let query = db
    .from("contacts")
    .select("*")
    .eq("account_id", accountId)
    .like("phone_normalized", `%${suffix}`);
  if (whatsappConfigId) {
    query = query.eq("whatsapp_config_id", whatsappConfigId);
  }
  const { data, error } = await query.order("created_at", { ascending: true });

  if (error || !data) return null;

  const candidates = data as ExistingContact[];
  return matchContactByPhone(candidates, phone);
}

/**
 * True when an existing contact is an *exact* normalized match for
 * `phone` (vs only a fuzzy trunk-variant match). The form hard-blocks
 * exact matches but only warns on fuzzy ones.
 */
export function isExactMatch(existing: ExistingContact, phone: string): boolean {
  return normalizeKey(existing.phone) === normalizeKey(phone);
}

/**
 * True for a Postgres unique-constraint violation (SQLSTATE 23505).
 * Used as the backstop when the DB unique index rejects a racing or
 * format-equal insert that slipped past the in-app check.
 */
export function isUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  return (error as { code?: string }).code === "23505";
}

/**
 * De-duplicate parsed CSV rows by normalized phone, keeping the first
 * occurrence of each. Rows with an empty normalized phone are dropped
 * (they can't be a valid contact). Returns the unique rows plus the
 * count removed as in-file duplicates.
 */
export function dedupeByPhone<T extends { phone: string }>(
  rows: T[],
): { unique: T[]; duplicates: number } {
  const seen = new Set<string>();
  const unique: T[] = [];
  let duplicates = 0;

  for (const row of rows) {
    const key = normalizeKey(row.phone);
    if (!key) {
      duplicates++;
      continue;
    }
    if (seen.has(key)) {
      duplicates++;
      continue;
    }
    seen.add(key);
    unique.push(row);
  }

  return { unique, duplicates };
}
