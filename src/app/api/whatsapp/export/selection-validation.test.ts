import { describe, expect, it } from 'vitest';

import { EXPORT_SELECTION_MAX, parseExportSelectionBody } from './selection-validation';

const UUID_A = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const UUID_B = '11111111-2222-3333-4444-555555555555';

describe('parseExportSelectionBody', () => {
  it('accepts a valid selection', () => {
    const result = parseExportSelectionBody({ conversation_ids: [UUID_A, UUID_B], tz: 'Asia/Kolkata' });
    expect(result).toEqual({ ok: true, conversationIds: [UUID_A, UUID_B], tz: 'Asia/Kolkata' });
  });

  it('defaults tz to null when absent', () => {
    const result = parseExportSelectionBody({ conversation_ids: [UUID_A] });
    expect(result).toMatchObject({ ok: true, tz: null });
  });

  it('collapses duplicate ids', () => {
    const result = parseExportSelectionBody({ conversation_ids: [UUID_A, UUID_A, UUID_B] });
    expect(result).toMatchObject({ ok: true, conversationIds: [UUID_A, UUID_B] });
  });

  it('rejects non-object bodies', () => {
    for (const body of [null, undefined, 'x', 42, []]) {
      expect(parseExportSelectionBody(body).ok).toBe(false);
    }
  });

  it('rejects missing or empty conversation_ids', () => {
    expect(parseExportSelectionBody({}).ok).toBe(false);
    expect(parseExportSelectionBody({ conversation_ids: [] }).ok).toBe(false);
    expect(parseExportSelectionBody({ conversation_ids: 'not-an-array' }).ok).toBe(false);
  });

  it('rejects entries that are not uuid-shaped', () => {
    for (const bad of [123, null, 'hello', 'z'.repeat(36), UUID_A.slice(1), `${UUID_A}x`]) {
      const result = parseExportSelectionBody({ conversation_ids: [UUID_A, bad] });
      expect(result.ok).toBe(false);
    }
  });

  it('accepts uppercase hex uuids', () => {
    const upper = UUID_A.toUpperCase();
    expect(parseExportSelectionBody({ conversation_ids: [upper] }).ok).toBe(true);
  });

  it('rejects selections over the cap with a helpful message', () => {
    const ids = Array.from({ length: EXPORT_SELECTION_MAX + 1 }, (_, i) =>
      UUID_A.slice(0, -1) + (i % 10)
    );
    // ids must be distinct-shaped but that's irrelevant — cap fires first.
    const result = parseExportSelectionBody({ conversation_ids: ids });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain(String(EXPORT_SELECTION_MAX));
  });

  it('accepts exactly the cap', () => {
    const ids = Array.from({ length: EXPORT_SELECTION_MAX }, (_, i) =>
      `${String(i).padStart(8, '0')}-0000-0000-0000-000000000000`
    );
    expect(parseExportSelectionBody({ conversation_ids: ids }).ok).toBe(true);
  });

  it('rejects a non-string tz', () => {
    expect(parseExportSelectionBody({ conversation_ids: [UUID_A], tz: 5 }).ok).toBe(false);
    expect(parseExportSelectionBody({ conversation_ids: [UUID_A], tz: null }).ok).toBe(true);
  });
});
