import { describe, expect, it } from 'vitest';
import {
  agentUserId,
  contactName,
  filterRecordings,
  formatBytes,
  lineNumber,
  partyNumber,
  recordedAt,
  type RecordingRow,
} from './recording-list';

function row(overrides: Partial<RecordingRow> = {}): RecordingRow {
  return {
    id: 'call-1',
    direction: 'outbound',
    from_number: '+917428996006',
    to_number: '+919876543210',
    whatsapp_config_id: 'line-a',
    contact_id: 'ct-1',
    recorded_at: '2026-12-21T10:00:00Z',
    created_at: '2026-12-21T09:59:00Z',
    recording_path: 'account-a/call-1.webm',
    recording_mime: 'audio/webm',
    recording_size_bytes: 2048,
    recording_duration_seconds: 42,
    contacts: { name: 'Ada', phone: '+919876543210' },
    whatsapp_config: { display_phone_number: '+91 74289 96006' },
    ...overrides,
  };
}

describe('recording list helpers', () => {
  it('picks the other party number by direction', () => {
    expect(partyNumber(row())).toBe('+919876543210');
    expect(partyNumber(row({ direction: 'inbound' }))).toBe('+917428996006');
  });

  it('reads the contact name from object or array embeds', () => {
    expect(contactName(row())).toBe('Ada');
    expect(contactName(row({ contacts: [{ name: 'Vik', phone: null }] }))).toBe(
      'Vik'
    );
    expect(contactName(row({ contacts: null }))).toBeNull();
    expect(contactName(row({ contacts: { name: '  ', phone: null } }))).toBeNull();
  });

  it('reads the line display number', () => {
    expect(lineNumber(row())).toBe('+91 74289 96006');
    expect(lineNumber(row({ whatsapp_config: null }))).toBeNull();
  });

  it('falls back through recorded -> answered -> initiated for the agent', () => {
    expect(
      agentUserId(row({ recorded_by_user_id: 'u-1', answered_by_user_id: 'u-2' }))
    ).toBe('u-1');
    expect(
      agentUserId(row({ answered_by_user_id: 'u-2', initiated_by_user_id: 'u-3' }))
    ).toBe('u-2');
    expect(agentUserId(row({ initiated_by_user_id: 'u-3' }))).toBe('u-3');
    expect(agentUserId(row())).toBeNull();
  });

  it('falls back to created_at when recorded_at is missing', () => {
    expect(recordedAt(row())).toBe('2026-12-21T10:00:00Z');
    expect(recordedAt(row({ recorded_at: null }))).toBe('2026-12-21T09:59:00Z');
  });

  it('formats byte sizes', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2 KB');
    expect(formatBytes(2.5 * 1024 * 1024)).toBe('2.5 MB');
    expect(formatBytes(null)).toBeNull();
    expect(formatBytes(0)).toBeNull();
  });

  it('filters by line and free-text query', () => {
    const rows = [
      row(),
      row({
        id: 'call-2',
        whatsapp_config_id: 'line-b',
        to_number: '+919999999999',
        contacts: { name: 'Vik', phone: null },
      }),
      row({
        id: 'call-3',
        direction: 'inbound',
        from_number: '+918888888888',
        contacts: null,
      }),
    ];
    expect(filterRecordings(rows, {})).toHaveLength(3);
    expect(filterRecordings(rows, { lineId: 'line-b' }).map((r) => r.id)).toEqual([
      'call-2',
    ]);
    expect(filterRecordings(rows, { query: 'vik' }).map((r) => r.id)).toEqual([
      'call-2',
    ]);
    expect(filterRecordings(rows, { query: '8888' }).map((r) => r.id)).toEqual([
      'call-3',
    ]);
    expect(filterRecordings(rows, { query: '74289' }).map((r) => r.id)).toEqual([
      'call-1',
      'call-2',
      'call-3',
    ]);
    expect(filterRecordings(rows, { query: 'nobody' })).toEqual([]);
  });
});
