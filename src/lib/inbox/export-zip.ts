// ============================================================
// Zip assembly for the chat export — streaming archive creation
// plus the per-conversation orchestration that decides what goes
// where. Network access is INJECTED (MediaFetcher) so the whole
// assembly path is exercisable in tests with fake media bytes.
//
// Memory shape: fflate's streaming Zip emits output chunks as entries
// are written, and this module never holds more than one media file
// at a time — the export route can therefore archive a whole line
// inside a Cloudflare Worker without blowing the memory ceiling.
// Backpressure: production pauses whenever the response stream's
// queue is full, so a slow client can't pile up undelivered bytes.
// ============================================================

import { Zip, ZipDeflate, ZipPassThrough } from 'fflate';

import {
  formatConversationTranscript,
  formatIndexDocument,
  type ExportConversationSection,
  type ExportIndexEntry,
  type ExportMessageRow,
  type MediaRef,
} from './export-format';
import { assignMediaFileNames, conversationFolderName } from './export-archive';

/** Hard per-file cap — a skipped file is annotated in the transcript. */
export const EXPORT_MEDIA_CAP_BYTES = 32 * 1024 * 1024;

/** Media bytes are pushed into zip entries in slices this size, so
 *  backpressure is checked several times per file instead of once. */
const PUSH_SLICE_BYTES = 512 * 1024;

/** What the injected fetcher managed to do for one media message. */
export type MediaFetchOutcome =
  | { status: 'ok'; bytes: Uint8Array }
  | { status: 'unavailable' }
  | { status: 'tooLarge' }
  | { status: 'inApp' };

export type MediaFetcher = (message: ExportMessageRow) => Promise<MediaFetchOutcome>;

/** The write side of a streaming zip, as the orchestration sees it. */
export interface StreamingZipWriter {
  writeText(path: string, text: string): Promise<void>;
  writeBinary(path: string, bytes: Uint8Array): Promise<void>;
  /** True once the client is gone or the stream errored — stop producing. */
  readonly aborted: boolean;
  /** Signal a catastrophic failure; the download errors out client-side. */
  abort(error: unknown): void;
  /** Finalize the archive (central directory) and close the stream. */
  end(): void;
}

/**
 * Couple an fflate streaming Zip to a web ReadableStream. The returned
 * stream is the HTTP response body; the writer is handed to
 * `writeExportZip`. All push operations are guarded — once the stream
 * is closed or errored (client disconnected) writes become no-ops and
 * `aborted` flips, so the producer stops instead of crashing on a
 * closed controller.
 */
export function createStreamingZip(): {
  stream: ReadableStream<Uint8Array>;
  zip: StreamingZipWriter;
} {
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  let drainNotify: (() => void) | null = null;
  let aborted = false;

  const encoder = new TextEncoder();

  const ffzip = new Zip((err, chunk, final) => {
    if (!controller) return;
    if (err) {
      aborted = true;
      try {
        controller.error(err);
      } catch {
        // already errored/closed — nothing left to signal
      }
      return;
    }
    try {
      controller.enqueue(chunk);
      if (final) controller.close();
    } catch {
      aborted = true;
    }
  });

  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
    pull() {
      // The consumer drained some of the queue — wake a waiting producer.
      const notify = drainNotify;
      drainNotify = null;
      notify?.();
    },
    cancel() {
      aborted = true;
      const notify = drainNotify;
      drainNotify = null;
      notify?.();
    },
  });

  /** Wait while the stream's internal queue is full. Resolves early on abort. */
  async function drain() {
    while (!aborted && controller && controller.desiredSize !== null && controller.desiredSize <= 0) {
      await new Promise<void>((resolve) => {
        drainNotify = resolve;
        // desiredSize can recover without a pull() in some engines —
        // re-check on a short timer so the producer never parks forever.
        setTimeout(resolve, 250);
      });
      drainNotify = null;
    }
  }

  function safePush(entry: ZipPassThrough | ZipDeflate, chunk: Uint8Array, final: boolean): boolean {
    if (aborted) return false;
    try {
      entry.push(chunk, final);
      return true;
    } catch {
      aborted = true;
      return false;
    }
  }

  const zip: StreamingZipWriter = {
    get aborted() {
      return aborted;
    },

    abort(error: unknown) {
      aborted = true;
      try {
        controller?.error(error instanceof Error ? error : new Error(String(error)));
      } catch {
        // already closed/errored
      }
      const notify = drainNotify;
      drainNotify = null;
      notify?.();
    },

    async writeText(path: string, text: string) {
      if (aborted) return;
      const entry = new ZipDeflate(path, { level: 6 });
      try {
        ffzip.add(entry);
      } catch {
        aborted = true;
        return;
      }
      safePush(entry, encoder.encode(text), true);
      await drain();
    },

    async writeBinary(path: string, bytes: Uint8Array) {
      if (aborted) return;
      // Stored, not deflated: media is already compressed (jpeg/mp4/pdf),
      // so re-deflating would burn worker CPU for zero size win.
      const entry = new ZipPassThrough(path);
      try {
        ffzip.add(entry);
      } catch {
        aborted = true;
        return;
      }
      if (bytes.length === 0) {
        safePush(entry, new Uint8Array(0), true);
        return;
      }
      for (let off = 0; off < bytes.length; off += PUSH_SLICE_BYTES) {
        const end = Math.min(off + PUSH_SLICE_BYTES, bytes.length);
        if (!safePush(entry, bytes.subarray(off, end), end === bytes.length)) return;
        await drain();
        if (aborted) return;
      }
    },

    end() {
      if (aborted) return;
      try {
        ffzip.end();
      } catch {
        aborted = true;
      }
    },
  };

  return { stream, zip };
}

export interface WriteExportZipOptions {
  sections: ExportConversationSection[];
  /** Header lines repeated in every transcript and the index, e.g. `Line: …`. */
  scopeLines: string[];
  profileNames: ReadonlyMap<string, string>;
  timeZone?: string | null;
  fetchMedia: MediaFetcher;
}

/**
 * Write the complete archive: per conversation, media files first (their
 * outcomes shape the transcript annotations), then `chat.txt`; finally
 * the root `index.txt` once exact media counts are known. Physical entry
 * order is irrelevant to extraction — zip readers use the central
 * directory — so `index.txt` being written last is cosmetically fine.
 */
export async function writeExportZip(
  zip: StreamingZipWriter,
  options: WriteExportZipOptions
): Promise<void> {
  const usedFolders = new Set<string>();
  const indexEntries: ExportIndexEntry[] = [];
  const total = options.sections.length;

  for (const [index, section] of options.sections.entries()) {
    if (zip.aborted) return;
    const folder = conversationFolderName(index, total, section, section.id, usedFolders);
    const mediaNames = assignMediaFileNames(section.messages);
    const mediaRefs = new Map<string, MediaRef>();
    let archivedCount = 0;

    for (const message of section.messages) {
      if (!message.id) continue;
      const fileName = mediaNames.get(message.id);
      if (!fileName) continue;
      if (zip.aborted) return;

      const outcome = await options.fetchMedia(message);
      switch (outcome.status) {
        case 'ok':
          await zip.writeBinary(`${folder}/${fileName}`, outcome.bytes);
          mediaRefs.set(message.id, { kind: 'archived', fileName });
          archivedCount++;
          break;
        case 'tooLarge':
          mediaRefs.set(message.id, { kind: 'tooLarge' });
          break;
        case 'inApp':
          mediaRefs.set(message.id, { kind: 'inApp' });
          break;
        default:
          mediaRefs.set(message.id, { kind: 'unavailable' });
          break;
      }
    }

    const transcript = formatConversationTranscript(section, {
      scopeLines: options.scopeLines,
      profileNames: options.profileNames,
      timeZone: options.timeZone,
      mediaRefs,
    });
    await zip.writeText(`${folder}/chat.txt`, transcript);

    indexEntries.push({
      folder,
      contactName: section.contactName,
      messageCount: section.messages.length,
      mediaCount: archivedCount,
    });
  }

  const indexDocument = formatIndexDocument({
    scopeLines: options.scopeLines,
    entries: indexEntries,
    timeZone: options.timeZone,
  });
  await zip.writeText('index.txt', indexDocument);
  zip.end();
}
