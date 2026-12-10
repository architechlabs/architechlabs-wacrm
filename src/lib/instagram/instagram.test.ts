import crypto from 'node:crypto';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { verifyInstagramWebhookSignature } from './webhook-signature';
import { buildInstagramAuthUrl, isWithin24HourWindow } from './api';

describe('verifyInstagramWebhookSignature', () => {
  const originalIgSecret = process.env.INSTAGRAM_APP_SECRET;
  const originalMetaSecret = process.env.META_APP_SECRET;

  beforeEach(() => {
    process.env.INSTAGRAM_APP_SECRET = 'test-ig-secret';
    delete process.env.META_APP_SECRET;
  });

  afterEach(() => {
    if (originalIgSecret === undefined) delete process.env.INSTAGRAM_APP_SECRET;
    else process.env.INSTAGRAM_APP_SECRET = originalIgSecret;
    if (originalMetaSecret === undefined) delete process.env.META_APP_SECRET;
    else process.env.META_APP_SECRET = originalMetaSecret;
  });

  it('accepts a valid HMAC-SHA256 signature', () => {
    const body = JSON.stringify({ object: 'instagram', entry: [] });
    const sig =
      'sha256=' +
      crypto.createHmac('sha256', 'test-ig-secret').update(body).digest('hex');
    expect(verifyInstagramWebhookSignature(body, sig)).toBe(true);
  });

  it('rejects a tampered body or wrong signature', () => {
    const body = JSON.stringify({ object: 'instagram', entry: [] });
    expect(
      verifyInstagramWebhookSignature(body, 'sha256=0000000000000000')
    ).toBe(false);
    expect(verifyInstagramWebhookSignature(body, null)).toBe(false);
  });

  it('fails closed when no secret is configured', () => {
    delete process.env.INSTAGRAM_APP_SECRET;
    delete process.env.META_APP_SECRET;
    expect(verifyInstagramWebhookSignature('{}', 'sha256=abc')).toBe(false);
  });
});

describe('Instagram API helpers', () => {
  const originalAppId = process.env.INSTAGRAM_APP_ID;
  const originalSecret = process.env.INSTAGRAM_APP_SECRET;

  beforeEach(() => {
    process.env.INSTAGRAM_APP_ID = '123456789';
    process.env.INSTAGRAM_APP_SECRET = 'secret-xyz';
  });

  afterEach(() => {
    if (originalAppId === undefined) delete process.env.INSTAGRAM_APP_ID;
    else process.env.INSTAGRAM_APP_ID = originalAppId;
    if (originalSecret === undefined) delete process.env.INSTAGRAM_APP_SECRET;
    else process.env.INSTAGRAM_APP_SECRET = originalSecret;
  });

  it('builds the Instagram Login OAuth URL with expected params', () => {
    const url = new URL(
      buildInstagramAuthUrl({
        redirectUri: 'https://example.com/api/instagram/oauth/callback',
        state: 'nonce-123',
      })
    );
    expect(url.origin + url.pathname).toBe(
      'https://www.instagram.com/oauth/authorize'
    );
    expect(url.searchParams.get('client_id')).toBe('123456789');
    expect(url.searchParams.get('state')).toBe('nonce-123');
    expect(url.searchParams.get('scope')).toContain(
      'instagram_business_manage_messages'
    );
  });

  it('evaluates the 24-hour messaging window accurately', () => {
    const now = Date.parse('2026-12-10T12:00:00Z');
    expect(isWithin24HourWindow('2026-12-10T11:00:00Z', now)).toBe(true);
    expect(isWithin24HourWindow('2026-12-09T12:00:00Z', now)).toBe(true);
    expect(isWithin24HourWindow('2026-12-09T11:59:59Z', now)).toBe(false);
    expect(isWithin24HourWindow(null, now)).toBe(false);
  });
});
