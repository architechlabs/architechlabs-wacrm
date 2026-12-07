// ============================================================
// Archive layout for the zip chat export — pure naming and
// classification logic. No I/O, no zip library: everything here
// is unit-testable in isolation, and the route/orchestration layer
// consumes the decisions these functions make.
//
// Layout produced:
//
//   index.txt
//   001 - Mahima Gaur - 918178354841/
//     chat.txt
//     invoice-oct.pdf
//   002 - Ivy Chen - 8613800138000/
//     ...
// ============================================================

import { mediaFilename, sanitizeFilename } from '@/lib/media/filename';
import type { ContentType } from '@/types';
import type { ExportConversationSection, ExportMessageRow } from './export-format';

/**
 * How the bytes behind a `media_url` can be reached:
 *
 *   direct     — a plain unauthenticated GET. Covers the public
 *                `chat-media` bucket (the common case) and, defensively,
 *                any other absolute http(s) URL.
 *   meta-proxy — `/api/whatsapp/media/<id>`: bytes live at Meta behind
 *                the line's access token, and only within Meta's ~30-day
 *                retention. Fetched via getMediaUrl + downloadMedia.
 *   in-app     — another application route (`/api/document-deliveries/…`).
 *                Not fetchable without the caller's cookies; annotated
 *                instead of archived.
 *   none       — no usable URL at all.
 */
export type MediaUrlKind = 'direct' | 'meta-proxy' | 'in-app' | 'none';

const META_PROXY_RE = /^\/api\/whatsapp\/media\/([^/?\s]+)/;

export function classifyMediaUrl(url?: string | null): MediaUrlKind {
  if (!url) return 'none';
  if (META_PROXY_RE.test(url)) return 'meta-proxy';
  if (url.startsWith('/api/')) return 'in-app';
  if (/^https?:\/\//i.test(url)) return 'direct';
  return 'none';
}

/** Extract Meta's media id from a proxy URL, null when unrecognizable. */
export function mediaIdFromProxyUrl(url: string): string | null {
  const match = url.match(META_PROXY_RE);
  return match?.[1] ?? null;
}

/**
 * Zip entries use forward slashes and — because exports get extracted on
 * Windows machines — folder names obey Windows file rules. Cap the label
 * so full paths stay well under the 260-char legacy MAX_PATH even with
 * media filenames inside.
 */
const MAX_FOLDER_LABEL = 60;

/**
 * Folder name for one conversation: `<NNN> - <label>` where the number is
 * zero-padded to the width of the total count (so extracted folders sort
 * in conversation order) and the label is the contact name plus phone —
 * unless the name already embeds the phone number digits, which is common
 * for unnamed contacts (`917042229637` as both name and phone).
 *
 * `used` tracks lower-cased names because Windows extraction is
 * case-insensitive; collisions get the conversation id's first 8 chars
 * appended, which is both unique and greppable back to the database.
 */
export function conversationFolderName(
  index: number,
  total: number,
  section: Pick<ExportConversationSection, 'contactName' | 'contactPhone'>,
  conversationId: string,
  used: Set<string>
): string {
  const width = Math.max(2, String(total).length);
  const num = String(index + 1).padStart(width, '0');

  // sanitizeFilename is file-oriented: it treats / and \ as path
  // separators and keeps only the last segment. In a contact's NAME a
  // slash is just a character ("ACME/Traders"), so neutralize it first —
  // otherwise half the contact's name silently vanishes from the folder.
  const name = sanitizeFilename((section.contactName ?? '').replace(/[\\/]+/g, '_')).trim();
  const phone = (section.contactPhone ?? '').replace(/\D/g, '');

  let label = name;
  if (phone && !name.includes(phone)) {
    label = label ? `${label} - ${phone}` : phone;
  }
  if (!label) label = 'unknown';
  if (label.length > MAX_FOLDER_LABEL) label = label.slice(0, MAX_FOLDER_LABEL).trimEnd();

  let folder = `${num} - ${label}`;
  if (used.has(folder.toLowerCase())) {
    folder = `${folder}-${conversationId.slice(0, 8)}`;
  }
  used.add(folder.toLowerCase());
  return folder;
}

/**
 * Insert a ` (2)`, ` (3)…` counter ahead of the extension, preserving
 * openability of the file. Case-insensitive like the target filesystems.
 */
function dedupeName(name: string, used: Set<string>): string {
  if (!used.has(name.toLowerCase())) {
    used.add(name.toLowerCase());
    return name;
  }
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let n = 2; ; n++) {
    const candidate = `${stem} (${n})${ext}`;
    if (!used.has(candidate.toLowerCase())) {
      used.add(candidate.toLowerCase());
      return candidate;
    }
  }
}

/**
 * Assign every media-bearing message in a conversation its archive file
 * name — the same names the transcript's `attached:` annotations print,
 * so a reader can match line to file. Messages without a usable media
 * URL get no entry (nothing to archive); the URL's reachability class
 * is NOT a factor here — even expired Meta media gets a name assigned,
 * because the transcript needs one consistent vocabulary and the failure
 * annotation replaces the attach note anyway.
 *
 * Naming reuses `mediaFilename` from `@/lib/media/filename`, the same
 * logic the inbox UI uses when a user saves an attachment — exports and
 * manual saves therefore produce identical names for identical messages.
 */
export function assignMediaFileNames(messages: ExportMessageRow[]): Map<string, string> {
  const used = new Set<string>();
  const out = new Map<string, string>();
  for (const message of messages) {
    if (!message.id || !message.media_url) continue;
    const base = mediaFilename(
      {
        content_type: message.content_type as ContentType,
        content_text: message.content_text ?? undefined,
        media_url: message.media_url ?? undefined,
        media_type: message.media_type,
        created_at: message.created_at,
      },
      message.media_type
    );
    out.set(message.id, dedupeName(base || 'file.bin', used));
  }
  return out;
}
