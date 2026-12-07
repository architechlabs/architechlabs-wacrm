import { describe, expect, it } from 'vitest';

import {
  assignMediaFileNames,
  classifyMediaUrl,
  conversationFolderName,
  mediaIdFromProxyUrl,
} from './export-archive';
import type { ExportMessageRow } from './export-format';

function msg(overrides: Partial<ExportMessageRow> = {}): ExportMessageRow {
  return {
    id: 'm-1',
    sender_type: 'customer',
    content_type: 'image',
    content_text: null,
    status: 'delivered',
    created_at: '2026-12-01T06:30:00.000Z',
    ...overrides,
  };
}

describe('classifyMediaUrl', () => {
  it('classifies supabase storage urls as direct', () => {
    expect(
      classifyMediaUrl(
        'https://nthvtmzvmjiowvjgitmv.supabase.co/storage/v1/object/public/chat-media/account-x/1-photo.jpg'
      )
    ).toBe('direct');
  });

  it('classifies meta proxy paths', () => {
    expect(classifyMediaUrl('/api/whatsapp/media/123456789')).toBe('meta-proxy');
  });

  it('classifies other internal api paths as in-app', () => {
    expect(classifyMediaUrl('/api/document-deliveries/abc/pdf')).toBe('in-app');
  });

  it('treats other absolute urls as direct (defensive)', () => {
    expect(classifyMediaUrl('https://cdn.example.com/file.pdf')).toBe('direct');
  });

  it('returns none for missing or unusable values', () => {
    expect(classifyMediaUrl(null)).toBe('none');
    expect(classifyMediaUrl(undefined)).toBe('none');
    expect(classifyMediaUrl('')).toBe('none');
    expect(classifyMediaUrl('not a url')).toBe('none');
  });
});

describe('mediaIdFromProxyUrl', () => {
  it('extracts the media id', () => {
    expect(mediaIdFromProxyUrl('/api/whatsapp/media/9876543210')).toBe('9876543210');
  });

  it('tolerates a trailing query string', () => {
    expect(mediaIdFromProxyUrl('/api/whatsapp/media/123?x=1')).toBe('123');
  });

  it('returns null for non-proxy urls', () => {
    expect(mediaIdFromProxyUrl('https://x.supabase.co/storage/y')).toBeNull();
  });
});

describe('conversationFolderName', () => {
  const section = { contactName: 'Mahima Gaur', contactPhone: '918178354841' };

  it('numbers zero-padded and labels with name and phone', () => {
    const used = new Set<string>();
    expect(conversationFolderName(0, 43, section, 'conv-abc', used)).toBe(
      '01 - Mahima Gaur - 918178354841'
    );
    expect(conversationFolderName(42, 43, section, 'conv-def', used)).toBe(
      '43 - Mahima Gaur - 918178354841'
    );
  });

  it('widens padding when the total needs it', () => {
    const used = new Set<string>();
    expect(conversationFolderName(0, 1200, section, 'c', used)).toMatch(/^0001 - /);
  });

  it('does not duplicate the phone when the name already contains it', () => {
    const used = new Set<string>();
    expect(
      conversationFolderName(0, 5, { contactName: '918178354841', contactPhone: '918178354841' }, 'c', used)
    ).toBe('01 - 918178354841');
  });

  it('falls back for empty contacts', () => {
    const used = new Set<string>();
    expect(conversationFolderName(0, 5, { contactName: '', contactPhone: null }, 'c', used)).toBe(
      '01 - unknown'
    );
  });

  it('sanitizes windows-hostile characters', () => {
    const used = new Set<string>();
    const name = conversationFolderName(
      0,
      5,
      { contactName: 'ACME/Traders: "East" <*?>', contactPhone: '91' },
      'c',
      used
    );
    expect(name).not.toMatch(/[<>:"/\\|?*]/);
    expect(name).toContain('ACME');
  });

  it('dedupes collisions case-insensitively with the conversation id', () => {
    const used = new Set<string>();
    const first = conversationFolderName(0, 5, section, 'aaaaaaaa-1111', used);
    const dupe = conversationFolderName(1, 5, { contactName: 'mahima gaur', contactPhone: '918178354841' }, 'bbbbbbbb-2222', used);
    // Different index numbers → naturally distinct. Real collisions need the
    // same index prefix — simulate by reusing the same slot:
    const clash = conversationFolderName(0, 5, section, 'cccccccc-3333', used);
    expect(clash).toBe('01 - Mahima Gaur - 918178354841-cccccccc');
    expect(first).not.toBe(clash);
    expect(dupe).toBe('02 - mahima gaur - 918178354841');
  });

  it('caps very long labels', () => {
    const used = new Set<string>();
    const name = conversationFolderName(
      0,
      5,
      { contactName: 'A'.repeat(200), contactPhone: '91' },
      'c',
      used
    );
    expect(name.length).toBeLessThan(100);
  });
});

describe('assignMediaFileNames', () => {
  it('skips messages without media urls or ids', () => {
    const names = assignMediaFileNames([
      msg({ id: 'a', media_url: null }),
      msg({ id: undefined, media_url: 'https://x.supabase.co/storage/v1/object/public/chat-media/a.jpg' }),
      msg({ id: 'b', content_type: 'text' }),
    ]);
    expect(names.size).toBe(0);
  });

  it('derives names from the storage url basename', () => {
    const names = assignMediaFileNames([
      msg({
        id: 'a',
        content_type: 'image',
        media_url:
          'https://x.supabase.co/storage/v1/object/public/chat-media/account-1/1733000000000-site-photo.jpg',
      }),
    ]);
    expect(names.get('a')).toBe('site-photo.jpg');
  });

  it('prefers a document original filename from content text', () => {
    const names = assignMediaFileNames([
      msg({
        id: 'a',
        content_type: 'document',
        content_text: 'Quotation-Final.pdf',
        media_type: 'application/pdf',
        media_url: 'https://x.supabase.co/storage/v1/object/public/chat-media/account-1/1733-x.pdf',
      }),
    ]);
    expect(names.get('a')).toBe('Quotation-Final.pdf');
  });

  it('synthesizes names for meta-proxy media', () => {
    const names = assignMediaFileNames([
      msg({
        id: 'a',
        content_type: 'image',
        media_type: 'image/jpeg',
        media_url: '/api/whatsapp/media/123456',
      }),
    ]);
    expect(names.get('a')).toMatch(/^whatsapp-image-\d{8}-\d{6}\.jpg$/);
  });

  it('dedupes repeated names with a counter suffix', () => {
    const url =
      'https://x.supabase.co/storage/v1/object/public/chat-media/account-1/1733000000000-scan.pdf';
    const names = assignMediaFileNames([
      msg({ id: 'a', content_type: 'document', content_text: null, media_url: url }),
      msg({ id: 'b', content_type: 'document', content_text: null, media_url: url }),
      msg({ id: 'c', content_type: 'document', content_text: null, media_url: url }),
    ]);
    expect(names.get('a')).toBe('scan.pdf');
    expect(names.get('b')).toBe('scan (2).pdf');
    expect(names.get('c')).toBe('scan (3).pdf');
  });

  it('gives every media message a distinct name within the folder', () => {
    const messages = Array.from({ length: 10 }, (_, i) =>
      msg({
        id: `m${i}`,
        content_type: 'image',
        media_type: 'image/jpeg',
        media_url: '/api/whatsapp/media/123456',
        created_at: '2026-12-01T06:30:00.000Z',
      })
    );
    const names = assignMediaFileNames(messages);
    const values = [...names.values()];
    expect(new Set(values.map((v) => v.toLowerCase())).size).toBe(values.length);
  });
});
