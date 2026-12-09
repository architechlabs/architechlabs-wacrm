import { afterEach, describe, expect, it } from 'vitest';
import {
  billingResponseCacheKey,
  clearBillingResponseCacheForTests,
  readBillingResponseCache,
  writeBillingResponseCache,
} from './response-cache';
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
  clearBillingResponseCacheForTests();
});

describe('billingResponseCacheKey', () => {
  const base = { isAdminTier: true, accountId: 'a1', userId: 'u1', range: 30 };

  it('shares one key across admins of the same account+range', () => {
    expect(billingResponseCacheKey({ ...base, userId: 'u2' })).toBe(
      billingResponseCacheKey(base),
    );
  });

  it('isolates admins across accounts and ranges', () => {
    const key = billingResponseCacheKey(base);
    expect(billingResponseCacheKey({ ...base, accountId: 'a2' })).not.toBe(key);
    expect(billingResponseCacheKey({ ...base, range: 7 })).not.toBe(key);
  });

  it('keys members per user and never collides with admins', () => {
    const memberU1 = billingResponseCacheKey({ ...base, isAdminTier: false });
    const memberU2 = billingResponseCacheKey({
      ...base,
      isAdminTier: false,
      userId: 'u2',
    });
    expect(memberU1).not.toBe(memberU2);
    expect(memberU1).not.toBe(billingResponseCacheKey(base));
  });
});

describe('read/write', () => {
  it('round-trips within the TTL', () => {
    const key = billingResponseCacheKey({
      isAdminTier: true,
      accountId: 'a1',
      userId: 'u1',
      range: 30,
    });
    const body = sampleResponse(30);
    writeBillingResponseCache(key, body, 1000);
    expect(readBillingResponseCache(key, 1000 + 60_000)).toBe(body);
  });

  it('expires entries after the TTL', () => {
    const key = billingResponseCacheKey({
      isAdminTier: true,
      accountId: 'a1',
      userId: 'u1',
      range: 30,
    });
    writeBillingResponseCache(key, sampleResponse(30), 1000);
    expect(
      readBillingResponseCache(key, 1000 + 10 * 60 * 1000),
    ).toBeUndefined();
    expect(
      readBillingResponseCache(key, 1000 + 10 * 60 * 1000 + 1),
    ).toBeUndefined();
  });

  it('returns undefined for absent keys', () => {
    expect(readBillingResponseCache('nope', 1000)).toBeUndefined();
  });
});
