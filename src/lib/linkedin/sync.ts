import type { SupabaseClient } from '@supabase/supabase-js';
import {
  LinkedInApiError,
  listCommentReplies,
  listOrganizationPosts,
  listPostComments,
  type LinkedInApiComment,
  type LinkedInApiPost,
} from './api';
import {
  LinkedInReauthRequiredError,
  withValidLinkedInToken,
  type LinkedInStoredConfig,
} from './tokens';
import { analyticsIsDue, runLinkedInAnalyticsSync } from './analytics';

/**
 * Conservative per-sync caps for the LinkedIn Development tier
 * (100 calls / member / 24h, 500 calls / app / 24h). Raise these after
 * Standard tier approval and/or once webhook ingestion exists.
 */
export const LINKEDIN_SYNC_MAX_POSTS = 10;
export const LINKEDIN_SYNC_MAX_COMMENTS_PER_POST = 50;
export const LINKEDIN_SYNC_MAX_REPLY_THREADS = 5;
export const LINKEDIN_DELETION_GRACE_MS = 15 * 60 * 1000;

export function reconcileDeletedPostIds(params: {
  fetchedPosts: LinkedInApiPost[];
  existingRows: Array<{
    id: string;
    post_urn: string;
    published_at: string | null;
  }>;
  maxPosts: number;
  nowMs?: number;
}): string[] {
  const nowMs = params.nowMs ?? Date.now();
  const fetchedUrns = new Set(params.fetchedPosts.map((post) => post.urn));
  const exhaustive = params.fetchedPosts.length < params.maxPosts;
  let windowStart: number | null = null;
  if (!exhaustive) {
    const times = params.fetchedPosts
      .map((post) =>
        post.publishedAt ? Date.parse(post.publishedAt) : null
      )
      .filter(
        (value): value is number =>
          typeof value === 'number' && Number.isFinite(value)
      );
    windowStart = times.length > 0 ? Math.min(...times) : null;
  }

  return params.existingRows
    .filter((row) => {
      if (fetchedUrns.has(row.post_urn)) return false;
      if (row.published_at) {
        const publishedMs = Date.parse(row.published_at);
        if (
          Number.isFinite(publishedMs) &&
          nowMs - publishedMs < LINKEDIN_DELETION_GRACE_MS
        ) {
          return false;
        }
      }
      if (exhaustive) return true;
      if (windowStart === null || !row.published_at) return false;
      return Date.parse(row.published_at) >= windowStart;
    })
    .map((row) => row.id);
}

export interface LinkedInSyncResult {
  success: true;
  syncedPosts: number;
  syncedComments: number;
}

export function isOwnActor(
  actorUrn: string | null,
  organizationUrn: string | null
): boolean {
  return !!actorUrn && !!organizationUrn && actorUrn === organizationUrn;
}

export function commentPreview(text: string | null): string {
  const trimmed = (text ?? '').trim().replace(/\s+/g, ' ');
  return trimmed ? trimmed.slice(0, 140) : 'Comment';
}

export function latestComment(
  comments: LinkedInApiComment[]
): LinkedInApiComment | null {
  let latest: LinkedInApiComment | null = null;
  for (const comment of comments) {
    if (!comment.commentedAt) continue;
    if (
      !latest?.commentedAt ||
      Date.parse(comment.commentedAt) > Date.parse(latest.commentedAt)
    ) {
      latest = comment;
    }
  }
  return latest;
}

export function replyThreadCandidates(
  comments: LinkedInApiComment[],
  limit: number
): LinkedInApiComment[] {
  if (limit <= 0) return [];
  return comments
    .filter((comment) => comment.hasReplies && !comment.parentCommentUrn)
    .slice(0, limit);
}

export function dedupeComments(
  comments: LinkedInApiComment[]
): LinkedInApiComment[] {
  const byUrn = new Map<string, LinkedInApiComment>();
  for (const comment of comments) {
    if (!byUrn.has(comment.commentUrn)) byUrn.set(comment.commentUrn, comment);
  }
  return [...byUrn.values()];
}

export function countNewInboundComments(
  existingUrns: ReadonlySet<string>,
  comments: LinkedInApiComment[],
  organizationUrn: string | null,
  isInitialSync: boolean
): number {
  if (isInitialSync) return 0;
  let count = 0;
  for (const comment of comments) {
    if (existingUrns.has(comment.commentUrn)) continue;
    if (isOwnActor(comment.actorUrn, organizationUrn)) continue;
    count += 1;
  }
  return count;
}

export function buildPostRow(
  accountId: string,
  configId: string,
  post: LinkedInApiPost
) {
  return {
    account_id: accountId,
    linkedin_config_id: configId,
    post_urn: post.urn,
    author_urn: post.authorUrn,
    commentary: post.commentary,
    content_type: post.contentType,
    visibility: post.visibility,
    permalink: post.permalink,
    media_urn: post.mediaUrn,
    lifecycle_state: post.lifecycleState,
    published_at: post.publishedAt,
    deleted_at: null,
    updated_at: new Date().toISOString(),
  };
}

export function buildCommentRow(
  accountId: string,
  configId: string,
  postId: string,
  comment: LinkedInApiComment,
  organizationUrn: string | null
) {
  return {
    account_id: accountId,
    linkedin_config_id: configId,
    post_id: postId,
    comment_urn: comment.commentUrn,
    parent_comment_urn: comment.parentCommentUrn,
    actor_urn: comment.actorUrn,
    actor_name: comment.actorName,
    text: comment.text,
    commented_at: comment.commentedAt ?? new Date().toISOString(),
    is_own: isOwnActor(comment.actorUrn, organizationUrn),
  };
}

export async function syncLinkedInAccount(
  admin: SupabaseClient,
  config: LinkedInStoredConfig
): Promise<LinkedInSyncResult> {
  if (!config.organization_urn) {
    throw new LinkedInReauthRequiredError(
      'No LinkedIn Company Page is selected. Please reconnect in Settings → LinkedIn.'
    );
  }
  return withValidLinkedInToken(admin, config, (accessToken) =>
    runLinkedInSync(admin, config, accessToken)
  );
}

export async function runLinkedInSync(
  admin: SupabaseClient,
  config: LinkedInStoredConfig,
  accessToken: string
): Promise<LinkedInSyncResult> {
  const organizationUrn = config.organization_urn;
  if (!organizationUrn) {
    throw new LinkedInReauthRequiredError(
      'No LinkedIn Company Page is selected. Please reconnect in Settings → LinkedIn.'
    );
  }

  const isInitialSync = !config.last_synced_at;
  const posts = await listOrganizationPosts({
    organizationUrn,
    accessToken,
    count: LINKEDIN_SYNC_MAX_POSTS,
  });

  let syncedPosts = 0;
  let syncedComments = 0;
  let replyBudget = LINKEDIN_SYNC_MAX_REPLY_THREADS;

  for (const post of posts) {
    const postPayload = buildPostRow(config.account_id, config.id, post);
    const { data: postData, error: postError } = await admin
      .from('linkedin_posts')
      .upsert(postPayload, { onConflict: 'linkedin_config_id,post_urn' })
      .select('id, unread_count')
      .single();
    if (postError || !postData) {
      throw new Error(
        `Could not store LinkedIn post: ${postError?.message ?? 'unknown error'}`
      );
    }
    const postRow = postData as { id: string; unread_count: number | null };
    syncedPosts += 1;

    let comments: LinkedInApiComment[] = [];
    try {
      const topLevel = await listPostComments({
        postUrn: post.urn,
        accessToken,
        count: LINKEDIN_SYNC_MAX_COMMENTS_PER_POST,
      });
      comments = [...topLevel];

      const candidates = replyThreadCandidates(topLevel, replyBudget);
      for (const candidate of candidates) {
        if (replyBudget <= 0) break;
        replyBudget -= 1;
        try {
          const replies = await listCommentReplies({
            commentUrn: candidate.commentUrn,
            accessToken,
            count: LINKEDIN_SYNC_MAX_COMMENTS_PER_POST,
          });
          comments.push(...replies);
        } catch (err) {
          if (
            err instanceof LinkedInApiError &&
            (err.status === 401 || err.status === 403 || err.status === 429)
          ) {
            throw err;
          }
          console.warn(
            '[linkedin-sync] reply fetch failed:',
            err instanceof LinkedInApiError ? err.status : 'unknown'
          );
        }
      }
    } catch (err) {
      if (
        err instanceof LinkedInApiError &&
        (err.status === 401 || err.status === 403 || err.status === 429)
      ) {
        throw err;
      }
      console.warn(
        '[linkedin-sync] comment fetch failed:',
        err instanceof LinkedInApiError ? err.status : 'unknown'
      );
      continue;
    }

    comments = dedupeComments(comments);

    const { data: existingRows, error: existingError } = await admin
      .from('linkedin_comments')
      .select('comment_urn')
      .eq('post_id', postRow.id);
    if (existingError) {
      throw new Error(
        `Could not read existing LinkedIn comments: ${existingError.message}`
      );
    }
    const existingUrns = new Set<string>(
      (existingRows ?? []).map(
        (row) => (row as { comment_urn: string }).comment_urn
      )
    );

    const newComments = comments.filter(
      (comment) => !existingUrns.has(comment.commentUrn)
    );

    if (comments.length > 0) {
      const rows = comments.map((comment) =>
        buildCommentRow(
          config.account_id,
          config.id,
          postRow.id,
          comment,
          organizationUrn
        )
      );
      const { error: upsertError } = await admin
        .from('linkedin_comments')
        .upsert(rows, { onConflict: 'linkedin_config_id,comment_urn' });
      if (upsertError) {
        throw new Error(
          `Could not store LinkedIn comments: ${upsertError.message}`
        );
      }
      syncedComments += newComments.length;
    }

    const newInbound = countNewInboundComments(
      existingUrns,
      comments,
      organizationUrn,
      isInitialSync
    );
    const latest = latestComment(comments);
    const update: Record<string, unknown> = {
      comment_count: existingUrns.size + newComments.length,
      unread_count: (postRow.unread_count ?? 0) + newInbound,
      updated_at: new Date().toISOString(),
    };
    if (latest) {
      update.last_comment_at = latest.commentedAt;
      update.last_comment_preview = commentPreview(latest.text);
    }
    const { error: updateError } = await admin
      .from('linkedin_posts')
      .update(update)
      .eq('id', postRow.id);
    if (updateError) {
      throw new Error(
        `Could not update LinkedIn post: ${updateError.message}`
      );
    }
  }

  const { data: existingPostRows, error: existingPostsError } = await admin
    .from('linkedin_posts')
    .select('id, post_urn, published_at')
    .eq('linkedin_config_id', config.id)
    .is('deleted_at', null);
  if (existingPostsError) {
    console.warn(
      '[linkedin-sync] could not read posts for deletion reconcile:',
      existingPostsError.message
    );
  } else {
    const idsToDelete = reconcileDeletedPostIds({
      fetchedPosts: posts,
      existingRows: (existingPostRows ?? []) as Array<{
        id: string;
        post_urn: string;
        published_at: string | null;
      }>,
      maxPosts: LINKEDIN_SYNC_MAX_POSTS,
    });
    if (idsToDelete.length > 0) {
      const deleteNow = new Date().toISOString();
      const { error: deleteError } = await admin
        .from('linkedin_posts')
        .update({ deleted_at: deleteNow, updated_at: deleteNow })
        .in('id', idsToDelete);
      if (deleteError) {
        console.warn(
          '[linkedin-sync] failed to mark deleted posts:',
          deleteError.message
        );
      }
    }
  }

  const now = new Date().toISOString();
  const { error: configError } = await admin
    .from('linkedin_config')
    .update({ last_synced_at: now, last_error: null, updated_at: now })
    .eq('id', config.id);
  if (configError) {
    throw new Error(`Could not update LinkedIn sync state: ${configError.message}`);
  }

  if (analyticsIsDue(config)) {
    try {
      await runLinkedInAnalyticsSync(admin, config, accessToken);
    } catch (err) {
      console.warn(
        '[linkedin-sync] analytics refresh failed:',
        err instanceof Error ? err.message : 'unknown'
      );
    }
  }

  return { success: true, syncedPosts, syncedComments };
}
