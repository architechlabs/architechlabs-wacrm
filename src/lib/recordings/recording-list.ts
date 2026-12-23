export interface RecordingContact {
  name: string | null;
  phone: string | null;
}

export interface RecordingLine {
  display_phone_number: string | null;
}

export interface RecordingRow {
  id: string;
  direction: 'inbound' | 'outbound';
  from_number: string;
  to_number: string;
  /** Null for calls on a phone number. */
  whatsapp_config_id: string | null;
  contact_id: string | null;
  recorded_at: string | null;
  created_at: string;
  recording_path: string | null;
  recording_mime: string | null;
  recording_size_bytes: number | null;
  recording_duration_seconds: number | null;
  recorded_by_user_id?: string | null;
  answered_by_user_id?: string | null;
  initiated_by_user_id?: string | null;
  export_status?: string | null;
  export_provider?: string | null;
  export_url?: string | null;
  contacts?: RecordingContact | RecordingContact[] | null;
  whatsapp_config?: RecordingLine | RecordingLine[] | null;
}

/** The other party's number for a call row. */
export function partyNumber(
  row: Pick<RecordingRow, 'direction' | 'from_number' | 'to_number'>
): string {
  return row.direction === 'inbound' ? row.from_number : row.to_number;
}

function single<T>(value: T | T[] | null | undefined): T | null {
  if (!value) return null;
  return Array.isArray(value) ? (value[0] ?? null) : value;
}

export function contactName(row: RecordingRow): string | null {
  const name = single(row.contacts)?.name?.trim();
  return name || null;
}

export function lineNumber(row: RecordingRow): string | null {
  if (row.whatsapp_config_id === null)
    return row.direction === 'inbound' ? row.to_number : row.from_number;
  return single(row.whatsapp_config)?.display_phone_number ?? null;
}

/** The agent who recorded (or else answered / placed) the call. */
export function agentUserId(row: RecordingRow): string | null {
  return (
    row.recorded_by_user_id ??
    row.answered_by_user_id ??
    row.initiated_by_user_id ??
    null
  );
}

/** Timestamp used for display. */
export function recordedAt(row: RecordingRow): string {
  return row.recorded_at ?? row.created_at;
}

export function formatBytes(bytes?: number | null): string | null {
  if (!bytes || bytes <= 0) return null;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Filter the loaded recordings by line (server-filtered when selected)
 * and a free-text query over the contact name, both numbers and the line.
 */
export function filterRecordings<T extends RecordingRow>(
  rows: T[],
  filters: { lineId?: string | null; query?: string }
): T[] {
  const lineId = filters.lineId ?? null;
  const query = (filters.query ?? '').trim().toLowerCase();
  const digits = query.replace(/\D/g, '');
  return rows.filter((row) => {
    if (lineId && row.whatsapp_config_id !== lineId) return false;
    if (!query) return true;
    const haystack = [
      contactName(row),
      row.from_number,
      row.to_number,
      lineNumber(row),
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    if (haystack.includes(query)) return true;
    if (digits && haystack.replace(/\D/g, '').includes(digits)) return true;
    return false;
  });
}
