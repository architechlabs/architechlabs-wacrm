/**
 * Session-scoped client cache for the Payment & Billing page.
 *
 * Lives at module level so it survives client-side navigation (the
 * sidebar uses next/link, which never resets module state). This is
 * what makes Inbox → Billing revisits render instantly instead of
 * re-running the 5-7s Meta fan-out.
 *
 * Security keying: entries are keyed by user + account + range.
 *  - user id: a logout/login as a different user can never see the
 *    previous user's cached billing data, even without a full reload.
 *  - account id: `useAuth().accountId` reflects the *impersonated*
 *    org for platform owners (use-auth.tsx overrides it from the RBAC
 *    session), so hopping between client workspaces can never cross-
 *    contaminate cost data. Exit-workspace is a full document nav
 *    anyway, which destroys this module state entirely.
 *
 * Staleness model: entries younger than FRESH_MS are rendered as-is.
 * Older entries are still rendered instantly but revalidated in the
 * background (stale-while-revalidate). Given Meta's pricing data is
 * hours-delayed and approximate, these windows are invisible in
 * practice.
 */

import type { BillingResponse } from './types';

export interface BillingCacheEntry {
  data: BillingResponse;
  /** Client-side ms epoch when the response arrived. */
  fetchedAt: number;
}

/** Entries younger than this skip revalidation entirely. */
export const BILLING_CACHE_FRESH_MS = 2 * 60 * 1000;

const cache = new Map<string, BillingCacheEntry>();

export function billingCacheKey(
  userId: string,
  accountId: string,
  range: number,
): string {
  return `${userId}:${accountId}:${range}`;
}

export function readBillingCache(
  key: string,
): BillingCacheEntry | undefined {
  return cache.get(key);
}

export function writeBillingCache(
  key: string,
  data: BillingResponse,
  fetchedAt: number = Date.now(),
): void {
  cache.set(key, { data, fetchedAt });
}

export function isBillingCacheFresh(
  entry: BillingCacheEntry,
  now: number = Date.now(),
): boolean {
  return now - entry.fetchedAt < BILLING_CACHE_FRESH_MS;
}

/** Test-only escape hatch — production code never clears wholesale. */
export function clearBillingCacheForTests(): void {
  cache.clear();
}
