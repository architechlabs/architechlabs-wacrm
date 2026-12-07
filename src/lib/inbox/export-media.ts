// ============================================================
// Media fetching for the zip chat export — the network half of the
// archive pipeline, kept out of export-zip.ts so the orchestration
// there stays injectable and testable. Given a message row, decide
// how (or whether) its media bytes can be reached and fetch them
// under a hard size cap.
//
// Three URL shapes exist in production (see classification in
// export-archive.ts):
//   direct     — public `chat-media` bucket objects, plain GET
//   meta-proxy — `/api/whatsapp/media/<id>`, bytes at Meta behind the
//                line's access token, subject to Meta's ~30-day retention
//   in-app     — internal routes (document deliveries), not archivable
//
// Every failure mode resolves to a typed outcome, never a throw —
// one broken attachment must not sink a whole line's export.
// ============================================================

import { getMediaUrl } from '@/lib/whatsapp/meta-api';
import { classifyMediaUrl, mediaIdFromProxyUrl } from './export-archive';
import { EXPORT_MEDIA_CAP_BYTES, type MediaFetchOutcome, type MediaFetcher } from './export-zip';
import type { ExportMessageRow } from './export-format';

/**
 * Read a response body into memory with a hard cap. Streams and counts
 * rather than trusting `content-length` alone — servers lie, and a
 * chunked response with no length header would otherwise read unbounded.
 * Returns null when the cap trips (caller reports `tooLarge`); the body
 * is cancelled so the connection doesn't keep draining pointlessly.
 */
export async function readCappedBody(
  body: ReadableStream<Uint8Array>,
  capBytes: number
): Promise<{ bytes: Uint8Array; tooLarge: boolean }> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > capBytes) {
        await reader.cancel().catch(() => undefined);
        return { bytes: new Uint8Array(0), tooLarge: true };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes, tooLarge: false };
}

/** Plain GET with cap enforcement. Every failure is `unavailable`. */
async function fetchDirectBytes(
  url: string,
  headers?: Record<string, string>
): Promise<MediaFetchOutcome> {
  try {
    const res = await fetch(url, headers ? { headers } : undefined);
    if (!res.ok || !res.body) return { status: 'unavailable' };

    // Cheap pre-reject when the server volunteers a length — saves
    // downloading 31 MB just to discover byte 32 MB+1.
    const declared = Number(res.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > EXPORT_MEDIA_CAP_BYTES) {
      await res.body.cancel().catch(() => undefined);
      return { status: 'tooLarge' };
    }

    const { bytes, tooLarge } = await readCappedBody(res.body, EXPORT_MEDIA_CAP_BYTES);
    if (tooLarge) return { status: 'tooLarge' };
    return { status: 'ok', bytes };
  } catch {
    return { status: 'unavailable' };
  }
}

/**
 * Build the media fetcher for one export run. `getAccessToken` is called
 * lazily — only when a meta-proxy media actually appears — and its result
 * is cached, so the (decrypting) token lookup happens at most once per
 * export and never at all for lines whose media is all in the bucket.
 */
export function makeExportMediaFetcher(getAccessToken: () => Promise<string | null>): MediaFetcher {
  let tokenCache: string | null | undefined;

  const accessToken = async (): Promise<string | null> => {
    if (tokenCache === undefined) tokenCache = await getAccessToken();
    return tokenCache;
  };

  return async (message: ExportMessageRow): Promise<MediaFetchOutcome> => {
    const url = message.media_url;
    switch (classifyMediaUrl(url)) {
      case 'none':
        return { status: 'unavailable' };
      case 'in-app':
        return { status: 'inApp' };
      case 'direct':
        return fetchDirectBytes(url as string);
      case 'meta-proxy': {
        const mediaId = mediaIdFromProxyUrl(url as string);
        if (!mediaId) return { status: 'unavailable' };
        let token: string | null;
        try {
          token = await accessToken();
        } catch {
          return { status: 'unavailable' };
        }
        if (!token) return { status: 'unavailable' };
        try {
          const info = await getMediaUrl({ mediaId, accessToken: token });
          // Meta tells us the size up-front — reject before downloading.
          if (info.fileSize && info.fileSize > EXPORT_MEDIA_CAP_BYTES) {
            return { status: 'tooLarge' };
          }
          return await fetchDirectBytes(info.url, { Authorization: `Bearer ${token}` });
        } catch {
          // Expired past Meta's retention, revoked token, network —
          // indistinguishable and irrelevant here.
          return { status: 'unavailable' };
        }
      }
    }
  };
}
