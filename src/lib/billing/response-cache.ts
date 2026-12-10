/**
 * Server-side response cache for GET /api/whatsapp/billing.
 *
 * Module-level Map inside the worker isolate — no external infra. Hit
 * rate depends on isolate reuse (same colo, warm isolate); a miss just
 * means the normal live fan-out, so this can never be worse than no
 * cache. Given Meta's pricing data is hours-delayed and approximate,
 * the TTL is invisible in practice.
 *
 * SECURITY keying contract:
 *  - Admins share one entry per account+range: every owner/admin sees
 *    the identical full-cost response for the same org, so sharing is
 *    safe and maximizes hits.
 *  - Members are keyed per user: line grants differ per member, so
 *    sharing across members would leak usage data for lines a member
 *    isn't granted.
 *  - Callers MUST cache the final response body AFTER stripCosts() for
 *    members, so even a keying bug cannot leak cost fields across
 *    tiers — there is simply no cost data in member entries.
 */

import type { BillingResponse } from './types';

export const BILLING_RESPONSE_TTL_MS = 10 * 60 * 1000;
const MAX_ENTRIES = 200;

interface CachedResponse {
  body: BillingResponse;
  expiresAt: number;
}

const cache = new Map<string, CachedResponse>();

export function billingResponseCacheKey(args: {
  isAdminTier: boolean;
  accountId: string;
  userId: string;
  range: number;
}): string {
  return args.isAdminTier
    ? `admin:${args.accountId}:${args.range}`
    : `member:${args.userId}:${args.range}`;
}

export function readBillingResponseCache(
  key: string,
  now: number = Date.now(),
): BillingResponse | undefined {
  const entry = cache.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt <= now) {
    cache.delete(key);
    return undefined;
  }
  return entry.body;
}

export function writeBillingResponseCache(
  key: string,
  body: BillingResponse,
  now: number = Date.now(),
): void {
  // Sweep expired entries first — cheap because writes are rare.
  if (cache.size >= MAX_ENTRIES) {
    for (const [k, entry] of cache) {
      if (entry.expiresAt <= now) cache.delete(k);
    }
  }
  // Still at capacity: evict oldest-inserted (Map iteration order).
  while (cache.size >= MAX_ENTRIES) {
    const oldest = cache.keys().next();
    if (oldest.done) break;
    cache.delete(oldest.value);
  }
  cache.set(key, { body, expiresAt: now + BILLING_RESPONSE_TTL_MS });
}

/** Test-only escape hatch. */
export function clearBillingResponseCacheForTests(): void {
  cache.clear();
}
