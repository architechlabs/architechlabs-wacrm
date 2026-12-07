import { describe, expect, it } from 'vitest';

import {
  formatConversationTranscript,
  formatIndexDocument,
  describeMessageContent,
  formatChatExport,
  formatMessageLine,
  resolveSenderName,
  safeTimeZone,
  sanitizeFileName,
  type ExportMessageRow,
} from './export-format';

const PROFILES = new Map([
  ['user-1', 'Satya Dash'],
  ['user-2', 'Archit Gupta'],
]);

function msg(overrides: Partial<ExportMessageRow> = {}): ExportMessageRow {
  return {
    sender_type: 'customer',
    content_type: 'text',
    content_text: 'hello',
    status: 'delivered',
    created_at: '2026-12-01T06:30:00.000Z',
    ...overrides,
  };
}

describe('safeTimeZone', () => {
  it('passes through a valid IANA timezone', () => {
    expect(safeTimeZone('Asia/Kolkata')).toBe('Asia/Kolkata');
  });

  it('falls back to UTC for invalid or empty values', () => {
    expect(safeTimeZone('Not/AZone')).toBe('UTC');
    expect(safeTimeZone('')).toBe('UTC');
    expect(safeTimeZone(null)).toBe('UTC');
    expect(safeTimeZone(undefined)).toBe('UTC');
    expect(safeTimeZone('"; DROP TABLE users; --')).toBe('UTC');
  });
});

describe('resolveSenderName', () => {
  it('uses the contact name for customer messages', () => {
    expect(resolveSenderName(msg(), 'Shikha', PROFILES)).toBe('Shikha');
  });

  it('uses "AI Bot" for bot messages', () => {
    expect(resolveSenderName(msg({ sender_type: 'bot' }), 'Shikha', PROFILES)).toBe('AI Bot');
  });

  it('resolves agent names via sent_by_user_id first', () => {
    expect(
      resolveSenderName(
        msg({ sender_type: 'agent', sent_by_user_id: 'user-1', sender_id: 'user-2' }),
        'Shikha',
        PROFILES
      )
    ).toBe('Satya Dash');
  });

  it('falls back to sender_id when sent_by_user_id is null', () => {
    expect(
      resolveSenderName(msg({ sender_type: 'agent', sender_id: 'user-2' }), 'Shikha', PROFILES)
    ).toBe('Archit Gupta');
  });

  it('falls back to "Agent" when no identity exists (phone echo)', () => {
    expect(resolveSenderName(msg({ sender_type: 'agent' }), 'Shikha', PROFILES)).toBe('Agent');
  });

  it('tags AI-drafted agent messages', () => {
    expect(
      resolveSenderName(msg({ sender_type: 'agent', ai_generated: true }), 'Shikha', PROFILES)
    ).toBe('Agent (AI draft)');
  });
});

describe('describeMessageContent', () => {
  it('renders plain text as-is', () => {
    expect(describeMessageContent(msg({ content_text: 'hi there' }))).toBe('hi there');
  });

  it('renders templates with the template name', () => {
    expect(
      describeMessageContent(
        msg({ content_type: 'template', template_name: 'welcome_v2', content_text: 'Hi!' })
      )
    ).toBe('[Template: welcome_v2] Hi!');
  });

  it('renders media with mime type, caption and url', () => {
    expect(
      describeMessageContent(
        msg({
          content_type: 'document',
          media_type: 'application/pdf',
          content_text: 'resume.pdf',
          media_url: 'https://example.com/x.pdf',
        })
      )
    ).toBe('[document/application/pdf] caption: resume.pdf — https://example.com/x.pdf');
  });

  it('renders media without optional fields cleanly', () => {
    expect(describeMessageContent(msg({ content_type: 'image', content_text: null }))).toBe(
      '[image]'
    );
  });

  it('renders interactive replies', () => {
    expect(
      describeMessageContent(msg({ content_type: 'interactive', content_text: 'Yes, interested' }))
    ).toBe('[interactive reply: Yes, interested]');
  });

  it('renders reactions and locations', () => {
    expect(describeMessageContent(msg({ content_type: 'reaction', content_text: '👍' }))).toBe(
      '[reaction] 👍'
    );
    expect(describeMessageContent(msg({ content_type: 'location', content_text: '28.4,77.1' }))).toBe(
      '[location] 28.4,77.1'
    );
  });

  it('renders unsupported types with a bracketed fallback', () => {
    expect(describeMessageContent(msg({ content_type: 'unsupported', content_text: null }))).toBe(
      '[unsupported]'
    );
  });
});

describe('formatMessageLine', () => {
  const fmt = new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
    timeZone: 'UTC',
  });

  it('includes timestamp, sender and body', () => {
    const line = formatMessageLine(msg(), 'Shikha', PROFILES, fmt);
    expect(line).toMatch(/^\[01 Dec 2026, 06:30 am\] Shikha: hello$/);
  });

  it('appends status for outbound messages only', () => {
    const out = formatMessageLine(msg({ sender_type: 'agent', status: 'read' }), 'Shikha', PROFILES, fmt);
    expect(out).toContain('(read)');
    const inbound = formatMessageLine(msg({ sender_type: 'customer', status: 'delivered' }), 'Shikha', PROFILES, fmt);
    expect(inbound).not.toContain('(delivered)');
  });

  it('marks failed messages with the failure reason', () => {
    const line = formatMessageLine(
      msg({ sender_type: 'agent', status: 'failed', failure_reason: 'Recipient not on WhatsApp' }),
      'Shikha',
      PROFILES,
      fmt
    );
    expect(line).toContain('FAILED: Recipient not on WhatsApp');
  });

  it('marks broadcast messages', () => {
    const line = formatMessageLine(
      msg({ sender_type: 'agent', broadcast_id: 'bcast-1', status: 'delivered' }),
      'Shikha',
      PROFILES,
      fmt
    );
    expect(line).toContain('broadcast');
    expect(line).toContain('delivered');
  });
});

describe('formatChatExport', () => {
  it('builds the full document with header, sections and footer', () => {
    const doc = formatChatExport({
      scopeLines: ['Line: +91 70422 29637 (Satya - Architech Labs)'],
      conversations: [
        {
          id: 'conv-1',
          status: 'open',
          contactName: 'Shikha',
          contactPhone: '917879716775',
          contactEmail: 'shikha@example.com',
          messages: [
            msg({ sender_type: 'agent', content_text: 'Hi', status: 'read', created_at: '2026-11-18T06:26:00.000Z' }),
            msg({ content_text: 'Ok', created_at: '2026-11-18T06:30:00.000Z' }),
            msg({ content_text: 'one more', created_at: '2026-11-19T10:00:00.000Z' }),
          ],
        },
        {
          id: 'conv-2',
          status: 'closed',
          contactName: 'Empty Thread',
          contactPhone: '910000000000',
          messages: [],
        },
      ],
      profileNames: PROFILES,
      timeZone: 'UTC',
      exportedAt: new Date('2026-12-07T06:36:00.000Z'),
    });

    // Header
    expect(doc).toContain('WhatsApp chat history export');
    expect(doc).toContain('Line: +91 70422 29637 (Satya - Architech Labs)');
    expect(doc).toContain('Exported at: 07 Dec 2026, 06:36 am');
    expect(doc).toContain('Conversations: 2');

    // Contact sections
    expect(doc).toContain('CONTACT: Shikha');
    expect(doc).toContain('Phone: 917879716775 | Email: shikha@example.com');
    expect(doc).toContain('Conversation status: open | Messages: 3');

    // Day separators — one per distinct day
    expect(doc.match(/--- 18 Nov 2026 ---/g)).toHaveLength(1);
    expect(doc.match(/--- 19 Nov 2026 ---/g)).toHaveLength(1);

    // Message lines
    expect(doc).toContain('] Agent: Hi  (read)');
    expect(doc).toContain('] Shikha: Ok');

    // Empty conversation
    expect(doc).toContain('CONTACT: Empty Thread');
    expect(doc).toContain('(no messages)');

    // Footer
    expect(doc).toContain('End of export. Total messages: 3');
  });

  it('omits email/company bits when absent', () => {
    const doc = formatChatExport({
      scopeLines: [],
      conversations: [
        { id: 'c', status: 'open', contactName: 'X', contactPhone: '1', messages: [] },
      ],
      profileNames: new Map(),
      timeZone: 'UTC',
    });
    expect(doc).toContain('Phone: 1\n');
    expect(doc).not.toContain('Email:');
    expect(doc).not.toContain('Company:');
  });

  it('respects the requested timezone for timestamps', () => {
    const doc = formatChatExport({
      scopeLines: [],
      conversations: [
        {
          id: 'c',
          status: 'open',
          contactName: 'X',
          contactPhone: '1',
          messages: [msg({ created_at: '2026-12-01T00:30:00.000Z' })],
        },
      ],
      profileNames: new Map(),
      timeZone: 'Asia/Kolkata',
    });
    // 00:30 UTC = 06:00 IST same day; in a US timezone it would be the prior day.
    expect(doc).toContain('06:00 am');
    expect(doc).toContain('--- 01 Dec 2026 ---');
  });

  it('falls back to UTC on an invalid timezone without throwing', () => {
    expect(() =>
      formatChatExport({
        scopeLines: [],
        conversations: [{ id: 'c', status: 'open', contactName: 'X', messages: [] }],
        profileNames: new Map(),
        timeZone: 'Bogus/Zone',
      })
    ).not.toThrow();
  });
});

describe('sanitizeFileName', () => {
  it('sanitizes unsafe characters and joins parts', () => {
    const name = sanitizeFileName(['chat-export', '+91 70422 29637'], new Date('2026-12-07T00:00:00Z'));
    expect(name).toBe('chat-export-91_70422_29637-2026-12-07.txt');
  });

  it('skips null/empty parts', () => {
    const name = sanitizeFileName(['chat', null, '', '91x'], new Date('2026-12-07T00:00:00Z'));
    expect(name).toBe('chat-91x-2026-12-07.txt');
  });

  it('produces ascii-safe output for unicode input', () => {
    const name = sanitizeFileName(['chat', '🌸Yolanda'], new Date('2026-12-07T00:00:00Z'));
    expect(name).toMatch(/^chat-[\w.-]+-2026-12-07\.txt$/);
    expect(name).not.toContain('🌸');
  });
});

describe('media reference annotations', () => {
  const mediaMsg = (id: string) =>
    msg({
      id,
      content_type: 'image',
      media_type: 'image/jpeg',
      content_text: 'look at this',
      media_url: 'https://example.supabase.co/storage/v1/object/public/chat-media/x.jpg',
    });

  it('renders the archived file name when present in the zip', () => {
    const line = describeMessageContent(mediaMsg('m1'), { kind: 'archived', fileName: 'x.jpg' });
    expect(line).toBe('[image/image/jpeg] caption: look at this — attached: x.jpg');
    expect(line).not.toContain('https://');
  });

  it('explains expired or unreachable media', () => {
    expect(describeMessageContent(mediaMsg('m1'), { kind: 'unavailable' })).toContain(
      'media unavailable (expired or unreachable)'
    );
  });

  it('explains oversized media', () => {
    expect(describeMessageContent(mediaMsg('m1'), { kind: 'tooLarge' })).toContain(
      'media skipped (too large)'
    );
  });

  it('points document-delivery PDFs at the app', () => {
    expect(describeMessageContent(mediaMsg('m1'), { kind: 'inApp' })).toContain(
      'PDF available in app document deliveries'
    );
  });

  it('keeps the raw url when no ref is passed (legacy behavior)', () => {
    expect(describeMessageContent(mediaMsg('m1'))).toContain('https://example.supabase.co');
  });

  it('formatMessageLine resolves refs through the message id map', () => {
    const fmt = new Intl.DateTimeFormat('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
      timeZone: 'UTC',
    });
    const refs = new Map([['m1', { kind: 'archived', fileName: 'photo.jpg' } as const]]);
    const line = formatMessageLine(mediaMsg('m1'), 'Shikha', PROFILES, fmt, refs);
    expect(line).toContain('attached: photo.jpg');
    expect(line).not.toContain('https://');
  });
});

describe('formatConversationTranscript', () => {
  it('builds a standalone document with contact header and footer', () => {
    const doc = formatConversationTranscript(
      {
        id: 'conv-1',
        status: 'open',
        contactName: 'Shikha',
        contactPhone: '917879716775',
        messages: [
          msg({ content_text: 'hi', created_at: '2026-11-18T06:30:00.000Z' }),
        ],
      },
      {
        scopeLines: ['Line: +91 70422 29637 (Satya - Architech Labs)'],
        profileNames: PROFILES,
        timeZone: 'UTC',
        exportedAt: new Date('2026-12-07T06:36:00.000Z'),
      }
    );

    expect(doc).toContain('WhatsApp chat export');
    expect(doc).toContain('Contact: Shikha');
    expect(doc).toContain('Phone: 917879716775');
    expect(doc).toContain('Line: +91 70422 29637 (Satya - Architech Labs)');
    expect(doc).toContain('Exported at: 07 Dec 2026, 06:36 am');
    expect(doc).toContain('Conversation status: open | Messages: 1');
    expect(doc).toContain('--- 18 Nov 2026 ---');
    expect(doc).toContain('] Shikha: hi');
    expect(doc).toContain('End of chat.');
  });

  it('handles an empty conversation', () => {
    const doc = formatConversationTranscript(
      { id: 'c', status: 'open', contactName: 'X', messages: [] },
      { profileNames: new Map(), timeZone: 'UTC' }
    );
    expect(doc).toContain('(no messages)');
  });
});

describe('formatIndexDocument', () => {
  it('lists folders with counts and totals', () => {
    const doc = formatIndexDocument({
      scopeLines: ['Line: +91 70422 29637 (Satya - Architech Labs)'],
      entries: [
        { folder: '001 - Shikha - 917879716775', contactName: 'Shikha', messageCount: 18, mediaCount: 5 },
        { folder: '002 - Mahima Gaur - 918178354841', contactName: 'Mahima Gaur', messageCount: 28, mediaCount: 0 },
      ],
      timeZone: 'UTC',
      exportedAt: new Date('2026-12-07T06:36:00.000Z'),
    });

    expect(doc).toContain('WhatsApp chat history export');
    expect(doc).toContain('Conversations: 2 | Messages: 46 | Media files archived: 5');
    expect(doc).toContain('01  001 - Shikha - 917879716775/  —  18 messages, 5 media files');
    expect(doc).toContain('02  002 - Mahima Gaur - 918178354841/  —  28 messages, 0 media files');
  });
});

describe('sanitizeFileName zip extension', () => {
  it('produces .zip when requested', () => {
    const name = sanitizeFileName(['chat-export', '91x'], new Date('2026-12-07T00:00:00Z'), 'zip');
    expect(name).toBe('chat-export-91x-2026-12-07.zip');
  });
});
