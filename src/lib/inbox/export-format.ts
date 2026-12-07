// ============================================================
// Chat export formatting — pure functions that turn conversation
// and message rows into the plain-text export document downloaded
// from the inbox. No I/O, no Supabase — fully unit-testable.
//
// The output format mirrors the proven standalone script
// (`scripts/export-line-chat-history.mjs`):
//
//   ========================================================================
//   WhatsApp chat history export
//   Line: +91 70422 29637 (Satya - Architech Labs)
//   Exported at: 07 Dec 2026, 12:06 pm
//   Conversations: 43
//   ========================================================================
//
//   ------------------------------------------------------------------------
//   CONTACT: ~Shikha
//   Phone: 917879716775 | Email: .. | Company: ..
//   Conversation status: open | Messages: 18
//   ------------------------------------------------------------------------
//
//   --- 18 Nov 2026 ---
//   [18 Nov 2026, 11:56 am] Agent: Hi....Satya this side  (read)
//   [18 Nov 2026, 12:00 pm] ~Shikha: Ok
// ============================================================

/** Message row shape the export needs — a subset of the messages table. */
export interface ExportMessageRow {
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
export function describeMessageContent(message: ExportMessageRow): string {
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
        `${message.media_url ? ' — ' + message.media_url : ''}`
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

/** Render one full message line: `[time] Sender: body  (meta)`. */
export function formatMessageLine(
  message: ExportMessageRow,
  contactName: string,
  profileNames: ReadonlyMap<string, string>,
  fmt: Intl.DateTimeFormat
): string {
  const time = fmt.format(new Date(message.created_at));
  const who = resolveSenderName(message, contactName, profileNames);
  const body = describeMessageContent(message);

  const meta: string[] = [];
  if (message.broadcast_id) meta.push('broadcast');
  if (message.status === 'failed') {
    meta.push(`FAILED${message.failure_reason ? ': ' + message.failure_reason : ''}`);
  } else if (message.sender_type !== 'customer' && message.status) {
    meta.push(message.status);
  }

  return `[${time}] ${who}: ${body}${meta.length ? '  (' + meta.join(', ') + ')' : ''}`;
}

/** Build the complete export document. */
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
    const contactBits = [`Phone: ${conv.contactPhone ?? 'n/a'}`];
    if (conv.contactEmail) contactBits.push(`Email: ${conv.contactEmail}`);
    if (conv.contactCompany) contactBits.push(`Company: ${conv.contactCompany}`);
    out.push(contactBits.join(' | '));
    out.push(`Conversation status: ${conv.status} | Messages: ${messages.length}`);
    out.push(SECTION_RULE);

    if (messages.length === 0) {
      out.push('(no messages)');
      continue;
    }

    let lastDay = '';
    for (const message of messages) {
      const day = fmtDay.format(new Date(message.created_at));
      if (day !== lastDay) {
        out.push('');
        out.push(`--- ${day} ---`);
        lastDay = day;
      }
      out.push(formatMessageLine(message, conv.contactName, options.profileNames, fmtTime));
    }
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
  date: Date = new Date()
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
  return `${cleaned.join('-')}-${stamp}.txt`;
}
