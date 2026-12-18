import crypto from 'node:crypto';
import { describe, it, expect } from 'vitest';
import {
  verifySimsonWebhookSignature,
  verifySimsonMediaSignature,
  verifySimsonInboundMediaSignature,
  createAgentCallWsToken,
  verifyAgentCallWsToken,
} from './webhook-signature';

describe('simson signatures', () => {
  const rawKey = crypto.randomBytes(32);
  const b64Key = rawKey.toString('base64url');
  const now = 1_700_000_000;

  it('verifies valid webhook signature and rejects tampered or stale ones', () => {
    const body = JSON.stringify({ id: 'evt-1', type: 'call.active' });
    const ts = String(now);
    const sig = crypto
      .createHmac('sha256', rawKey)
      .update(`${ts}.${body}`)
      .digest('hex');

    expect(
      verifySimsonWebhookSignature(body, ts, sig, { signingKey: b64Key, nowSeconds: now }),
    ).toBe(true);
    expect(
      verifySimsonWebhookSignature(body + ' ', ts, sig, { signingKey: b64Key, nowSeconds: now }),
    ).toBe(false);
    expect(
      verifySimsonWebhookSignature(body, ts, sig, {
        signingKey: b64Key,
        nowSeconds: now + 301,
      }),
    ).toBe(false);

    const rawStringSig = crypto
      .createHmac('sha256', Buffer.from(b64Key, 'utf8'))
      .update(`${ts}.${body}`)
      .digest('hex');
    expect(
      verifySimsonWebhookSignature(body, ts, rawStringSig, {
        signingKey: b64Key,
        nowSeconds: now,
      }),
    ).toBe(true);
  });

  it('verifies valid media upgrade signature', () => {
    const headers = {
      timestamp: String(now),
      app: 'app-1',
      mediaRoute: 'route-1',
      mediaSession: 'sess-1',
      run: 'run-1',
    };
    const payload = `${headers.timestamp}.${headers.app}.${headers.mediaRoute}.${headers.mediaSession}.${headers.run}`;
    const sig = crypto.createHmac('sha256', rawKey).update(payload).digest('hex');

    expect(
      verifySimsonMediaSignature(
        { ...headers, signature: sig },
        { signingKey: b64Key, nowSeconds: now },
      ),
    ).toBe(true);
    expect(
      verifySimsonMediaSignature(
        { ...headers, run: 'run-2', signature: sig },
        { signingKey: b64Key, nowSeconds: now },
      ),
    ).toBe(false);
  });

  it('verifies valid inbound 4-part media signature and enforces 60s skew', () => {
    const headers = {
      timestamp: String(now),
      app: 'app-1',
      mediaRoute: 'route-1',
      mediaSession: 'sess-1',
    };
    const payload = `${headers.timestamp}.${headers.app}.${headers.mediaRoute}.${headers.mediaSession}`;
    const sig = crypto.createHmac('sha256', rawKey).update(payload).digest('hex');

    expect(
      verifySimsonInboundMediaSignature(
        { ...headers, signature: sig },
        { signingKey: b64Key, nowSeconds: now + 30 },
      ),
    ).toBe(true);
    expect(
      verifySimsonInboundMediaSignature(
        { ...headers, signature: sig },
        { signingKey: b64Key, nowSeconds: now + 61 },
      ),
    ).toBe(false);
    expect(
      verifySimsonInboundMediaSignature(
        { ...headers, mediaSession: 'sess-2', signature: sig },
        { signingKey: b64Key, nowSeconds: now },
      ),
    ).toBe(false);
  });

  it('creates and verifies agent WS tokens with expiry', () => {
    const token = createAgentCallWsToken('run-1', 'user-1', {
      secret: b64Key,
      nowSeconds: now,
      ttlSeconds: 60,
    });
    expect(
      verifyAgentCallWsToken('run-1', 'user-1', token, {
        secret: b64Key,
        nowSeconds: now + 30,
      }),
    ).toBe(true);
    expect(
      verifyAgentCallWsToken('run-1', 'user-1', token, {
        secret: b64Key,
        nowSeconds: now + 61,
      }),
    ).toBe(false);
  });
});
