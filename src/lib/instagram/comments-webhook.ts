/**
 * Pure parsing/normalization helpers for Instagram `comments` webhook
 * payloads. Kept in lib (not the route file) so they are unit-testable
 * without mocking the network or database.
 */

export interface InstagramCommentValue {
  id?: string;
  comment_id?: string;
  parent_id?: string;
  text?: string;
  from?: {
    id?: string;
    username?: string;
    self_ig_scoped_id?: string;
  };
  media?: {
    id?: string;
    media_product_type?: string;
  };
}

export interface InstagramWebhookChange {
  field?: string;
  value?: InstagramCommentValue;
}

export interface InstagramEntryWithComments {
  id: string;
  time?: number;
  changes?: InstagramWebhookChange[];
  // Flat shape: some deliveries put field/value directly on the entry
  field?: string;
  value?: InstagramCommentValue;
}

export interface ExtractedCommentEvent {
  igUserId: string;
  notifiedAtMs: number | null;
  commentId: string;
  parentCommentId: string | null;
  text: string | null;
  fromIgsid: string | null;
  fromUsername: string | null;
  isSelfComment: boolean;
  mediaId: string | null;
  mediaProductType: string | null;
}

/**
 * Normalize both comment webhook delivery shapes (entry.changes[] and the
 * flat entry.field/entry.value variant) into a single event list.
 */
export function extractCommentEvents(
  entries: InstagramEntryWithComments[]
): ExtractedCommentEvent[] {
  const events: ExtractedCommentEvent[] = [];

  for (const entry of entries) {
    const igUserId = entry.id;
    if (!igUserId) continue;

    const notifiedAtMs =
      typeof entry.time === 'number'
        ? entry.time > 1e12
          ? entry.time
          : entry.time * 1000
        : null;

    const candidates: InstagramCommentValue[] = [];
    if (Array.isArray(entry.changes)) {
      for (const change of entry.changes) {
        if (change?.field === 'comments' && change.value) {
          candidates.push(change.value);
        }
      }
    }
    if (entry.field === 'comments' && entry.value) {
      candidates.push(entry.value);
    }

    for (const value of candidates) {
      const commentId = value.id ?? value.comment_id;
      const mediaId = value.media?.id ?? null;
      if (!commentId || !mediaId) continue;

      events.push({
        igUserId,
        notifiedAtMs,
        commentId: String(commentId),
        parentCommentId: value.parent_id ? String(value.parent_id) : null,
        text: value.text ?? null,
        fromIgsid: value.from?.id ?? null,
        fromUsername: value.from?.username ?? null,
        isSelfComment:
          Boolean(value.from?.self_ig_scoped_id) ||
          (value.from?.id != null && value.from.id === igUserId),
        mediaId,
        mediaProductType: value.media?.media_product_type ?? null,
      });
    }
  }

  return events;
}

/**
 * Own-account detection: self-flagged, from.id matching the professional
 * account id, or username match as a fallback (from.id is sometimes
 * omitted from deliveries).
 */
export function isOwnComment(
  event: Pick<ExtractedCommentEvent, 'isSelfComment' | 'fromUsername'>,
  configUsername: string | null
): boolean {
  if (event.isSelfComment) return true;
  if (event.fromUsername != null && configUsername != null) {
    return event.fromUsername.toLowerCase() === configUsername.toLowerCase();
  }
  return false;
}
