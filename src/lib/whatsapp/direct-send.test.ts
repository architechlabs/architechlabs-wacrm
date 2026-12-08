import { describe, it, expect, vi, afterEach } from 'vitest';
import { sendTextMessage } from './meta-api';
import { validateSendMessageParams, SendMessageError } from './send-message';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Direct Send (Meta Cloud API)', () => {
  it('includes category and direct_send_config in sendTextMessage body when provided', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ messages: [{ id: 'wamid.direct1' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    const result = await sendTextMessage({
      phoneNumberId: '123456',
      accessToken: 'token-abc',
      to: '919876543210',
      text: 'Your order #42 has shipped.',
      category: 'utility',
      directSendConfig: { template_name: 'order_shipped_v1' },
    });

    expect(result.messageId).toBe('wamid.direct1');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0];
    const body = JSON.parse(String(init?.body));
    expect(body).toMatchObject({
      messaging_product: 'whatsapp',
      to: '919876543210',
      type: 'text',
      text: { body: 'Your order #42 has shipped.' },
      category: 'utility',
      direct_send_config: { template_name: 'order_shipped_v1' },
    });
  });

  it('omits category and direct_send_config for standard free-form text messages', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ messages: [{ id: 'wamid.std1' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    await sendTextMessage({
      phoneNumberId: '123456',
      accessToken: 'token-abc',
      to: '919876543210',
      text: 'Hello!',
    });

    const [, init] = fetchMock.mock.calls[0];
    const body = JSON.parse(String(init?.body));
    expect(body.category).toBeUndefined();
    expect(body.direct_send_config).toBeUndefined();
  });
});

describe('validateSendMessageParams Direct Send validation', () => {
  it('accepts utility Direct Send for text messages with optional valid template name', () => {
    expect(() =>
      validateSendMessageParams({
        messageType: 'text',
        contentText: 'Order #42 confirmed.',
        directSendCategory: 'utility',
        directSendTemplateName: 'order_confirmed_2026',
      })
    ).not.toThrow();
  });

  it('rejects unsupported categories like marketing', () => {
    expect(() =>
      validateSendMessageParams({
        messageType: 'text',
        contentText: 'Big sale!',
        directSendCategory: 'marketing',
      })
    ).toThrow(SendMessageError);
  });

  it('rejects Direct Send on non-text message types', () => {
    expect(() =>
      validateSendMessageParams({
        messageType: 'image',
        mediaUrl: 'https://example.com/a.png',
        directSendCategory: 'utility',
      })
    ).toThrow(SendMessageError);
  });

  it('rejects invalid direct_send_template_name format', () => {
    expect(() =>
      validateSendMessageParams({
        messageType: 'text',
        contentText: 'Order #42 confirmed.',
        directSendCategory: 'utility',
        directSendTemplateName: 'Invalid Name!',
      })
    ).toThrow(SendMessageError);
  });
});
