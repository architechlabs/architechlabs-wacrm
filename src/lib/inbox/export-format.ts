// ============================================================
// Chat export formatting — pure functions that turn conversation
// and message rows into the plain-text documents inside the export
// archive downloaded from the inbox. No I/O, no Supabase — fully
// unit-testable.
//
// Three document shapes:
//
//   formatConversationTranscript — one per-conversation `chat.txt`
//   formatIndexDocument          — the archive-root `index.txt`
//   formatChatExport             — legacy combined multi-conversation
//                                  transcript (no longer served by the
//                                  export route, kept for reuse)
//
// Message lines mirror the proven standalone script
// (`scripts/export-line-chat-history.mjs`):
//
//   --- 18 Nov 2026 ---
//   [18 Nov 2026, 11:56 am] Agent: Hi....Satya this side  (read)
//   [18 Nov 2026, 12:00 pm] ~Shikha: Ok
// ============================================================

/** Message row shape the export needs — a subset of the messages table. */
export interface ExportMessageRow {
  /** Present on real rows (`select('*')`); optional only so bare test
   *  fixtures don't need to invent ids. Media references key on it. */
  id?: string;
  sender_type: string;
  sender_id?: string | null;
  sent_by_user_id?: string | null;
  content_type: string;
  content_text?: string | null;
  media_url?: string | null;
  media_type?: string | null;
  template_name?: string | null;
  status?: string | null;
  created_at: string;
  ai_generated?: boolean | null;
  failure_reason?: string | null;
  broadcast_id?: string | null;
}

/**
 * How one message's media ended up in the archive. Keyed by message id
 * and passed into the formatters so transcript lines can point at the
 * archived file — or say honestly why there isn't one.
 */
export type MediaRef =
  | { kind: 'archived'; fileName: string }
  | { kind: 'unavailable' }
  | { kind: 'tooLarge' }
  | { kind: 'inApp' };

export type MediaRefMap = ReadonlyMap<string, MediaRef>;

/** One conversation section of the export, messages pre-sorted ascending. */
export interface ExportConversationSection {
  id: string;
  status: string;
  contactName: string;
  contactPhone?: string | null;
  contactEmail?: string | null;
  contactCompany?: string | null;
  messages: ExportMessageRow[];
}

export interface FormatChatExportOptions {
  /** Extra header lines scoping the export, e.g. `Line: +91 …` or `Contact: X`. */
  scopeLines: string[];
  conversations: ExportConversationSection[];
  /** user-id → display name for resolving agent senders. */
  profileNames: ReadonlyMap<string, string>;
  /** IANA timezone — validated; invalid values fall back to UTC. */
  timeZone?: string | null;
  /** "Exported at" timestamp — injectable for tests. Defaults to now. */
  exportedAt?: Date;
  /** Archive outcomes per message id — drives media annotations. */
  mediaRefs?: MediaRefMap;
}

export interface FormatTranscriptOptions {
  /** Extra header lines scoping the transcript, e.g. `Line: +91 …`. */
  scopeLines?: string[];
  profileNames: ReadonlyMap<string, string>;
  timeZone?: string | null;
  exportedAt?: Date;
  mediaRefs?: MediaRefMap;
}

/** One row of the archive-root index. */
export interface ExportIndexEntry {
  /** Folder name within the zip, without a trailing slash. */
  folder: string;
  contactName: string;
  messageCount: number;
  /** Media files actually archived into the folder. */
  mediaCount: number;
}

export interface FormatIndexOptions {
  scopeLines: string[];
  entries: ExportIndexEntry[];
  timeZone?: string | null;
  exportedAt?: Date;
}

const RULE = '='.repeat(72);
const SECTION_RULE = '-'.repeat(72);

/** Validate an IANA timezone string; anything unusable falls back to UTC. */
export function safeTimeZone(tz?: string | null): string {
  if (!tz) return 'UTC';
  try {
    // Throws RangeError on an unknown/invalid time zone identifier.
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return tz;
  } catch {
    return 'UTC';
  }
}

function timeFormatter(timeZone: string) {
  return new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
    timeZone,
  });
}

function dayFormatter(timeZone: string) {
  return new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone,
  });
}

/**
 * Resolve the display sender for one message:
 *   customer → the contact's name
 *   bot      → "AI Bot"
 *   agent    → profile name via sent_by_user_id / sender_id, falling back
 *              to "Agent" — echo-mirrored phone messages (coexistence) never
 *              carry a user identity. AI-drafted agent messages are tagged.
 */
export function resolveSenderName(
  message: ExportMessageRow,
  contactName: string,
  profileNames: ReadonlyMap<string, string>
): string {
  if (message.sender_type === 'customer') return contactName;
  if (message.sender_type === 'bot') return 'AI Bot';
  const userId = message.sent_by_user_id ?? message.sender_id ?? null;
  let name = (userId && profileNames.get(userId)) || 'Agent';
  if (message.ai_generated) name += ' (AI draft)';
  return name;
}

/** Render the body of one message line according to its content type. */
export function describeMessageContent(
  message: ExportMessageRow,
  mediaRef?: MediaRef
): string {
  const text = message.content_text ?? '';
  switch (message.content_type) {
    case 'text':
      return text;
    case 'template':
      return `[Template: ${message.template_name ?? 'unknown'}]${text ? ' ' + text : ''}`;
    case 'image':
    case 'video':
    case 'audio':
    case 'document':
    case 'sticker':
      return (
        `[${message.content_type}${message.media_type ? '/' + message.media_type : ''}]` +
        `${text ? ' caption: ' + text : ''}` +
        describeMediaRef(message, mediaRef)
      );
    case 'interactive':
      return `[interactive reply${text ? ': ' + text : ''}]`;
    case 'reaction':
      return `[reaction] ${text}`.trim();
    case 'location':
      return `[location] ${text}`.trim();
    default:
      return `[${message.content_type}] ${text}`.trim();
  }
}

/**
 * The media tail of a media message line. With no ref information the
 * legacy behavior stands: print the stored URL verbatim. Once the export
 * archives files into the zip the URL is dead weight — what matters is
 * which local file holds the bytes, or why none does.
 */
function describeMediaRef(message: ExportMessageRow, mediaRef?: MediaRef): string {
  if (!mediaRef) {
    return message.media_url ? ' — ' + message.media_url : '';
  }
  switch (mediaRef.kind) {
    case 'archived':
      return ` — attached: ${mediaRef.fileName}`;
    case 'unavailable':
      return ' — media unavailable (expired or unreachable)';
    case 'tooLarge':
      return ' — media skipped (too large)';
    case 'inApp':
      return ' — PDF available in app document deliveries';
  }
}

/** Render one full message line: `[time] Sender: body  (meta)`. */
export function formatMessageLine(
  message: ExportMessageRow,
  contactName: string,
  profileNames: ReadonlyMap<string, string>,
  fmt: Intl.DateTimeFormat,
  mediaRefs?: MediaRefMap
): string {
  const time = fmt.format(new Date(message.created_at));
  const who = resolveSenderName(message, contactName, profileNames);
  const ref = message.id ? mediaRefs?.get(message.id) : undefined;
  const body = describeMessageContent(message, ref);

  const meta: string[] = [];
  if (message.broadcast_id) meta.push('broadcast');
  if (message.status === 'failed') {
    meta.push(`FAILED${message.failure_reason ? ': ' + message.failure_reason : ''}`);
  } else if (message.sender_type !== 'customer' && message.status) {
    meta.push(message.status);
  }

  return `[${time}] ${who}: ${body}${meta.length ? '  (' + meta.join(', ') + ')' : ''}`;
}

/**
 * The day-separated message lines of one conversation. Shared by the
 * standalone transcript and the combined multi-conversation document.
 */
function renderConversationLines(
  conv: ExportConversationSection,
  profileNames: ReadonlyMap<string, string>,
  fmtTime: Intl.DateTimeFormat,
  fmtDay: Intl.DateTimeFormat,
  mediaRefs?: MediaRefMap
): string[] {
  const out: string[] = [];
  if (conv.messages.length === 0) {
    out.push('(no messages)');
    return out;
  }

  let lastDay = '';
  for (const message of conv.messages) {
    const day = fmtDay.format(new Date(message.created_at));
    if (day !== lastDay) {
      out.push('');
      out.push(`--- ${day} ---`);
      lastDay = day;
    }
    out.push(formatMessageLine(message, conv.contactName, profileNames, fmtTime, mediaRefs));
  }
  return out;
}

function contactLineOf(conv: ExportConversationSection): string {
  const bits = [`Phone: ${conv.contactPhone ?? 'n/a'}`];
  if (conv.contactEmail) bits.push(`Email: ${conv.contactEmail}`);
  if (conv.contactCompany) bits.push(`Company: ${conv.contactCompany}`);
  return bits.join(' | ');
}

/**
 * One conversation as a standalone `chat.txt` — the document that sits
 * inside the conversation's archive folder, next to its media files.
 */
export function formatConversationTranscript(
  conv: ExportConversationSection,
  options: FormatTranscriptOptions
): string {
  const tz = safeTimeZone(options.timeZone);
  const fmtTime = timeFormatter(tz);
  const fmtDay = dayFormatter(tz);
  const exportedAt = options.exportedAt ?? new Date();

  const out: string[] = [];
  out.push(RULE);
  out.push('WhatsApp chat export');
  out.push(`Contact: ${conv.contactName}`);
  out.push(contactLineOf(conv));
  for (const line of options.scopeLines ?? []) out.push(line);
  out.push(`Exported at: ${fmtTime.format(exportedAt)}`);
  out.push(`Conversation status: ${conv.status} | Messages: ${conv.messages.length}`);
  out.push(RULE);

  out.push(...renderConversationLines(conv, options.profileNames, fmtTime, fmtDay, options.mediaRefs));

  out.push('');
  out.push(RULE);
  out.push('End of chat.');
  out.push(RULE);

  return out.join('\n');
}

/**
 * The archive-root `index.txt` — what the export is, plus the folder
 * listing so a reader can find a conversation without extracting first.
 */
export function formatIndexDocument(options: FormatIndexOptions): string {
  const tz = safeTimeZone(options.timeZone);
  const fmtTime = timeFormatter(tz);
  const exportedAt = options.exportedAt ?? new Date();

  const totalMessages = options.entries.reduce((n, e) => n + e.messageCount, 0);
  const totalMedia = options.entries.reduce((n, e) => n + e.mediaCount, 0);

  const out: string[] = [];
  out.push(RULE);
  out.push('WhatsApp chat history export');
  for (const line of options.scopeLines) out.push(line);
  out.push(`Exported at: ${fmtTime.format(exportedAt)}`);
  out.push(
    `Conversations: ${options.entries.length} | Messages: ${totalMessages} | Media files archived: ${totalMedia}`
  );
  out.push(RULE);
  out.push('');
  out.push('Each conversation is in its own folder: chat.txt plus the media');
  out.push('files that could be archived. Transcript lines reference media by');
  out.push('the file name in the same folder.');
  out.push('');

  const width = Math.max(2, String(options.entries.length).length);
  options.entries.forEach((entry, i) => {
    const num = String(i + 1).padStart(width, '0');
    out.push(
      `${num}  ${entry.folder}/  —  ${entry.messageCount} messages, ${entry.mediaCount} media files`
    );
  });

  return out.join('\n');
}

/** Build the combined multi-conversation export document. */
export function formatChatExport(options: FormatChatExportOptions): string {
  const tz = safeTimeZone(options.timeZone);
  const fmtTime = timeFormatter(tz);
  const fmtDay = dayFormatter(tz);
  const exportedAt = options.exportedAt ?? new Date();

  const out: string[] = [];
  out.push(RULE);
  out.push('WhatsApp chat history export');
  for (const line of options.scopeLines) out.push(line);
  out.push(`Exported at: ${fmtTime.format(exportedAt)}`);
  out.push(`Conversations: ${options.conversations.length}`);
  out.push(RULE);

  let totalMessages = 0;

  for (const conv of options.conversations) {
    const messages = conv.messages;
    totalMessages += messages.length;

    out.push('');
    out.push(SECTION_RULE);
    out.push(`CONTACT: ${conv.contactName}`);
    out.push(contactLineOf(conv));
    out.push(`Conversation status: ${conv.status} | Messages: ${messages.length}`);
    out.push(SECTION_RULE);

    out.push(...renderConversationLines(conv, options.profileNames, fmtTime, fmtDay, options.mediaRefs));
  }

  out.push('');
  out.push(RULE);
  out.push(`End of export. Total messages: ${totalMessages}`);
  out.push(RULE);

  return out.join('\n');
}

/**
 * Build an ASCII-safe download filename from parts, e.g.
 *   sanitizeFileName(['chat-export', '+91 70422 29637'], date)
 *   → "chat-export-91_70422_29637-2026-12-07.txt"
 */
export function sanitizeFileName(
  parts: Array<string | number | null | undefined>,
  date: Date = new Date(),
  extension: string = 'txt'
): string {
  const cleaned = parts
    .filter((p): p is string | number => p !== null && p !== undefined && p !== '')
    .map((p) =>
      String(p)
        .replace(/[^\w.-]+/g, '_')
        .replace(/_+/g, '_')
        .replace(/^[_\-.]+|[_\-.]+$/g, '')
    )
    .filter(Boolean);
  const stamp = date.toISOString().slice(0, 10);
  return `${cleaned.join('-')}-${stamp}.${extension}`;
}
