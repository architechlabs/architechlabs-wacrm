// ============================================================
// Round-trip tests for the zip assembly: run the SAME orchestration
// the export route uses (writeExportZip over createStreamingZip) with
// injected fake media, consume the streamed bytes, unzip them, and
// assert on the archive's structure and contents. If this passes, the
// only untested surface left in production is the network plumbing.
// ============================================================

import { describe, expect, it } from 'vitest';
import { unzipSync } from 'fflate';

import { createStreamingZip, writeExportZip, type MediaFetcher } from './export-zip';
import type { ExportConversationSection, ExportMessageRow } from './export-format';

const decoder = new TextDecoder();

function msg(overrides: Partial<ExportMessageRow> = {}): ExportMessageRow {
  return {
    id: 'm-1',
    sender_type: 'customer',
    content_type: 'text',
    content_text: 'hello',
    status: 'delivered',
    created_at: '2026-12-01T06:30:00.000Z',
    ...overrides,
  };
}

function section(overrides: Partial<ExportConversationSection> = {}): ExportConversationSection {
  return {
    id: 'conv-1',
    status: 'open',
    contactName: 'Shikha',
    contactPhone: '917879716775',
    messages: [],
    ...overrides,
  };
}

/** Drain a readable stream into one buffer — what the browser does. */
async function consume(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const chunk of chunks) {
    out.set(chunk, off);
    off += chunk.byteLength;
  }
  return out;
}

async function buildAndUnzip(
  sections: ExportConversationSection[],
  fetchMedia: MediaFetcher
): Promise<Record<string, Uint8Array>> {
  const { stream, zip } = createStreamingZip();
  const consumed = consume(stream);
  await writeExportZip(zip, {
    sections,
    scopeLines: ['Line: +91 70422 29637 (Satya - Architech Labs)'],
    profileNames: new Map(),
    timeZone: 'UTC',
    fetchMedia,
  });
  return unzipSync(await consumed);
}

const SUPABASE_IMG =
  'https://x.supabase.co/storage/v1/object/public/chat-media/account-1/1733000000000-site-photo.jpg';

describe('writeExportZip round trip', () => {
  it('archives media bytes into per-conversation folders with transcripts', async () => {
    const pixel = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]); // fake jpeg magic + payload
    const sections = [
      section({
        id: 'conv-1',
        contactName: 'Shikha',
        messages: [
          msg({ id: 'm-1', content_text: 'hi', created_at: '2026-11-18T06:30:00.000Z' }),
          msg({
            id: 'm-2',
            sender_type: 'agent',
            content_type: 'image',
            media_type: 'image/jpeg',
            content_text: null,
            media_url: SUPABASE_IMG,
            created_at: '2026-11-18T06:31:00.000Z',
          }),
        ],
      }),
    ];

    const entries = await buildAndUnzip(sections, async () => ({ status: 'ok', bytes: pixel }));
    const paths = Object.keys(entries).sort();

    // Structure: index + one folder with chat.txt and the media file.
    expect(paths).toEqual(['01 - Shikha - 917879716775/chat.txt', '01 - Shikha - 917879716775/site-photo.jpg', 'index.txt']);

    // Media bytes are bit-identical.
    expect(Array.from(entries['01 - Shikha - 917879716775/site-photo.jpg'])).toEqual(Array.from(pixel));

    // Transcript references the archived file, not the URL.
    const transcript = decoder.decode(entries['01 - Shikha - 917879716775/chat.txt']);
    expect(transcript).toContain('attached: site-photo.jpg');
    expect(transcript).not.toContain(SUPABASE_IMG);
    expect(transcript).toContain('] Shikha: hi');

    // Index reflects reality.
    const index = decoder.decode(entries['index.txt']);
    expect(index).toContain('Conversations: 1 | Messages: 2 | Media files archived: 1');
    expect(index).toContain('01 - Shikha - 917879716775/');
  });

  it('annotates unavailable media without failing the archive', async () => {
    const sections = [
      section({
        messages: [
          msg({
            id: 'm-1',
            content_type: 'image',
            media_type: 'image/jpeg',
            media_url: '/api/whatsapp/media/expired-id',
          }),
        ],
      }),
    ];

    const entries = await buildAndUnzip(sections, async () => ({ status: 'unavailable' }));
    const paths = Object.keys(entries);

    // No media file, but the transcript exists and explains.
    expect(paths).toEqual(['01 - Shikha - 917879716775/chat.txt', 'index.txt']);
    const transcript = decoder.decode(entries['01 - Shikha - 917879716775/chat.txt']);
    expect(transcript).toContain('media unavailable (expired or unreachable)');

    const index = decoder.decode(entries['index.txt']);
    expect(index).toContain('Media files archived: 0');
  });

  it('handles oversized and in-app outcomes distinctly', async () => {
    const sections = [
      section({
        messages: [
          msg({
            id: 'm-1',
            content_type: 'video',
            media_type: 'video/mp4',
            media_url: SUPABASE_IMG,
          }),
          msg({
            id: 'm-2',
            content_type: 'document',
            media_type: 'application/pdf',
            media_url: '/api/document-deliveries/x/pdf',
          }),
        ],
      }),
    ];

    const outcomes: Record<string, 'tooLarge' | 'inApp'> = { 'm-1': 'tooLarge', 'm-2': 'inApp' };
    const entries = await buildAndUnzip(
      sections,
      async (message) => ({ status: outcomes[message.id as string] }) as never
    );

    const transcript = decoder.decode(entries['01 - Shikha - 917879716775/chat.txt']);
    expect(transcript).toContain('media skipped (too large)');
    expect(transcript).toContain('PDF available in app document deliveries');
  });

  it('exports a text-only conversation with no media entries', async () => {
    const sections = [
      section({
        messages: [
          msg({ id: 'm-1', content_text: 'plain chat', created_at: '2026-11-18T06:30:00.000Z' }),
        ],
      }),
    ];

    const fetcherCalled: string[] = [];
    const entries = await buildAndUnzip(sections, async (message) => {
      fetcherCalled.push(message.id as string);
      return { status: 'unavailable' };
    });

    expect(fetcherCalled).toHaveLength(0); // nothing media-bearing → no fetch attempts
    const transcript = decoder.decode(entries['01 - Shikha - 917879716775/chat.txt']);
    expect(transcript).toContain('] Shikha: plain chat');
  });

  it('lays out multiple conversations with zero-padded ordering', async () => {
    const sections = Array.from({ length: 12 }, (_, i) =>
      section({
        id: `conv-${i}`,
        contactName: `Contact ${i + 1}`,
        contactPhone: `9100000000${String(i).padStart(2, '0')}`,
        messages: [msg({ id: `m-${i}` })],
      })
    );

    const entries = await buildAndUnzip(sections, async () => ({ status: 'unavailable' }));
    const folders = Object.keys(entries)
      .filter((p) => p.endsWith('/chat.txt'))
      .map((p) => p.split('/')[0])
      .sort();

    expect(folders[0]).toMatch(/^01 - /);
    expect(folders[11]).toMatch(/^12 - /);
    // Alphabetical sort of extracted folders == chronological order.
    expect(folders).toEqual([...folders].sort());
  });

  it('produces a valid zip for an empty line', async () => {
    const entries = await buildAndUnzip([], async () => ({ status: 'unavailable' }));
    expect(Object.keys(entries)).toEqual(['index.txt']);
    expect(decoder.decode(entries['index.txt'])).toContain('Conversations: 0');
  });

  it('streams large media without corruption', async () => {
    // 3 MB of patterned bytes — exercises the sliced-push path.
    const big = new Uint8Array(3 * 1024 * 1024);
    for (let i = 0; i < big.length; i++) big[i] = i % 251;

    const sections = [
      section({
        messages: [
          msg({
            id: 'm-1',
            content_type: 'video',
            media_type: 'video/mp4',
            media_url: SUPABASE_IMG,
          }),
        ],
      }),
    ];

    const entries = await buildAndUnzip(sections, async () => ({ status: 'ok', bytes: big }));
    const stored = entries['01 - Shikha - 917879716775/site-photo.jpg'];
    expect(stored.byteLength).toBe(big.byteLength);
    // Spot-check both ends and the middle rather than comparing megabytes.
    expect(stored[0]).toBe(big[0]);
    expect(stored[1_500_000]).toBe(big[1_500_000]);
    expect(stored[stored.byteLength - 1]).toBe(big[big.length - 1]);
  });
});
