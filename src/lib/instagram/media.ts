import { extensionForMime } from '@/lib/media/filename';
import { MEDIA_MAX_BYTES } from '@/lib/storage/upload-media';
import {
  MIRROR_BUCKET,
  normalizeMimeType,
  type MirrorStorage,
} from '@/lib/whatsapp/mirror-inbound-media';

/**
 * Best-effort mirror of an inbound Instagram CDN media URL into Supabase
 * `chat-media` storage so attachments remain viewable after Meta CDN URLs
 * expire. Never throws — returns `null` on failure so the caller can fall
 * back to the original URL.
 */
export async function mirrorInstagramInboundMedia(params: {
  storage: MirrorStorage;
  accountId: string;
  messageId: string;
  mediaUrl: string;
  contentTypeHint?: string;
}): Promise<{ publicUrl: string; mimeType: string } | null> {
  try {
    const res = await fetch(params.mediaUrl);
    if (!res.ok) return null;

    const contentLength = Number(res.headers.get('content-length') || 0);
    if (contentLength > MEDIA_MAX_BYTES) return null;

    const arrayBuffer = await res.arrayBuffer();
    if (arrayBuffer.byteLength === 0 || arrayBuffer.byteLength > MEDIA_MAX_BYTES) {
      return null;
    }

    const headerMime = normalizeMimeType(res.headers.get('content-type'));
    const fallbackMime =
      params.contentTypeHint === 'image'
        ? 'image/jpeg'
        : params.contentTypeHint === 'video'
          ? 'video/mp4'
          : params.contentTypeHint === 'audio'
            ? 'audio/mp4'
            : 'application/octet-stream';
    const mimeType = headerMime || fallbackMime;
    const ext = extensionForMime(mimeType) || 'bin';
    const safeId = params.messageId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
    const objectPath = `account-${params.accountId}/instagram-inbound/${safeId}.${ext}`;

    const { error } = await params.storage
      .from(MIRROR_BUCKET)
      .upload(objectPath, new Uint8Array(arrayBuffer), {
        contentType: mimeType,
        cacheControl: '31536000',
        upsert: true,
      });

    if (error) {
      console.warn('[instagram-media] mirror upload failed:', error.message);
      return null;
    }

    const { data } = params.storage.from(MIRROR_BUCKET).getPublicUrl(objectPath);
    return { publicUrl: data.publicUrl, mimeType };
  } catch (err) {
    console.warn('[instagram-media] mirror failed:', err);
    return null;
  }
}
