import { afterEach, describe, expect, it } from 'vitest';
import {
  BILLING_CACHE_FRESH_MS,
  billingCacheKey,
  clearBillingCacheForTests,
  isBillingCacheFresh,
  readBillingCache,
  writeBillingCache,
} from './client-cache';
import type { BillingResponse } from './types';

function sampleResponse(range: number): BillingResponse {
  return {
    viewerRole: 'admin',
    range,
    generatedAt: 1_700_000_000,
    lines: [],
  };
}

afterEach(() => {
  clearBillingCacheForTests();
});

describe('billingCacheKey', () => {
  it('isolates by user, account, and range', () => {
    const base = billingCacheKey('u1', 'a1', 30);
    expect(billingCacheKey('u2', 'a1', 30)).not.toBe(base);
    expect(billingCacheKey('u1', 'a2', 30)).not.toBe(base);
    expect(billingCacheKey('u1', 'a1', 7)).not.toBe(base);
    expect(billingCacheKey('u1', 'a1', 30)).toBe(base);
  });
});

describe('read/write', () => {
  it('round-trips an entry', () => {
    const key = billingCacheKey('u1', 'a1', 30);
    const data = sampleResponse(30);
    writeBillingCache(key, data, 1000);
    expect(readBillingCache(key)).toEqual({ data, fetchedAt: 1000 });
  });

  it('returns undefined for an absent key', () => {
    expect(readBillingCache(billingCacheKey('nobody', 'nothing', 7))).toBeUndefined();
  });

  it('does not leak across users or accounts', () => {
    writeBillingCache(billingCacheKey('u1', 'a1', 30), sampleResponse(30), 1000);
    expect(readBillingCache(billingCacheKey('u2', 'a1', 30))).toBeUndefined();
    expect(readBillingCache(billingCacheKey('u1', 'a2', 30))).toBeUndefined();
    expect(readBillingCache(billingCacheKey('u1', 'a1', 90))).toBeUndefined();
  });

  it('uses the write time as fetchedAt by default', () => {
    const key = billingCacheKey('u1', 'a1', 30);
    const before = Date.now();
    writeBillingCache(key, sampleResponse(30));
    const entry = readBillingCache(key);
    expect(entry).toBeDefined();
    expect(entry!.fetchedAt).toBeGreaterThanOrEqual(before);
  });
});

describe('isBillingCacheFresh', () => {
  it('is fresh within the threshold', () => {
    writeBillingCache(billingCacheKey('u1', 'a1', 30), sampleResponse(30), 10_000);
    const entry = readBillingCache(billingCacheKey('u1', 'a1', 30))!;
    expect(isBillingCacheFresh(entry, 10_000 + BILLING_CACHE_FRESH_MS - 1)).toBe(true);
  });

  it('is stale at or past the threshold', () => {
    writeBillingCache(billingCacheKey('u1', 'a1', 30), sampleResponse(30), 10_000);
    const entry = readBillingCache(billingCacheKey('u1', 'a1', 30))!;
    expect(isBillingCacheFresh(entry, 10_000 + BILLING_CACHE_FRESH_MS)).toBe(false);
    expect(isBillingCacheFresh(entry, 10_000 + BILLING_CACHE_FRESH_MS * 2)).toBe(false);
  });
});
