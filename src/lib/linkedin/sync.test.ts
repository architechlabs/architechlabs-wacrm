import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { LinkedInApiError } from './api';

vi.mock('./api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./api')>();
  return {
    ...actual,
    listOrganizationPosts: vi.fn(),
    listPostComments: vi.fn(),
    listCommentReplies: vi.fn(),
  };
});

import {
  listCommentReplies,
  listOrganizationPosts,
  listPostComments,
  type LinkedInApiComment,
  type LinkedInApiPost,
} from './api';
import {
  buildCommentRow,
  buildPostRow,
  commentPreview,
  countNewInboundComments,
  dedupeComments,
  isOwnActor,
  latestComment,
  reconcileDeletedPostIds,
  replyThreadCandidates,
  runLinkedInSync,
} from './sync';
import type { LinkedInStoredConfig } from './tokens';

const ORG_URN = 'urn:li:organization:111';

function apiPost(overrides: Partial<LinkedInApiPost> = {}): LinkedInApiPost {
  return {
    urn: 'urn:li:share:1',
    authorUrn: ORG_URN,
    commentary: 'Hello LinkedIn',
    contentType: 'text',
    visibility: 'PUBLIC',
    lifecycleState: 'PUBLISHED',
    mediaUrn: null,
    publishedAt: '2026-12-01T10:00:00.000Z',
    permalink: 'https://www.linkedin.com/feed/update/urn:li:share:1/',
    ...overrides,
  };
}

function apiComment(
  overrides: Partial<LinkedInApiComment> = {}
): LinkedInApiComment {
  return {
    commentUrn: 'urn:li:comment:(urn:li:share:1,1)',
    parentCommentUrn: null,
    actorUrn: 'urn:li:person:abc',
    actorName: null,
    text: 'Nice post',
    commentedAt: '2026-12-01T11:00:00.000Z',
    hasReplies: false,
    selectedReplyUrns: [],
    ...overrides,
  };
}

interface FakeState {
  existingComments: Record<string, string[]>;
  unreadByPostId: Record<string, number>;
  postUpserts: Array<Record<string, unknown>>;
  postUpdates: Array<{ id: string; update: Record<string, unknown> }>;
  commentUpserts: Array<Record<string, unknown>>;
  configUpdates: Array<Record<string, unknown>>;
  activePosts?: Array<{ id: string; post_urn: string; published_at: string | null }>;
  postDeleteUpdates?: Array<{ ids: string[]; update: Record<string, unknown> }>;
}

function fakeAdmin(state: FakeState): SupabaseClient {
  const from = (table: string) => ({
    upsert: (payload: unknown) => {
      if (table === 'linkedin_posts') {
        const row = payload as Record<string, unknown>;
        state.postUpserts.push(row);
        const urn = String(row.post_urn);
        const id = `post-${urn.split(':').pop()}`;
        const data = {
          id,
          unread_count: state.unreadByPostId[id] ?? 0,
        };
        return {
          select: () => ({
            single: async () => ({ data, error: null }),
          }),
          then: (
            resolve: (value: { error: null }) => unknown
          ) => Promise.resolve({ error: null }).then(resolve),
        };
      }
      if (table === 'linkedin_comments') {
        const rows = Array.isArray(payload) ? payload : [payload];
        state.commentUpserts.push(...(rows as Array<Record<string, unknown>>));
        return Promise.resolve({ error: null });
      }
      return Promise.resolve({ error: null });
    },
    select: () => ({
      eq: (column: string, value: string) => {
        const direct =
          table === 'linkedin_comments' && column === 'post_id'
            ? {
                data: (state.existingComments[value] ?? []).map(
                  (comment_urn) => ({ comment_urn })
                ),
                error: null,
              }
            : { data: [], error: null };
        return {
          is: async () => ({
            data:
              table === 'linkedin_posts' ? (state.activePosts ?? []) : [],
            error: null,
          }),
          then: (resolve: (value: typeof direct) => unknown) =>
            Promise.resolve(direct).then(resolve),
        };
      },
    }),
    update: (update: Record<string, unknown>) => ({
      eq: async (_column: string, value: string) => {
        if (table === 'linkedin_posts') {
          state.postUpdates.push({ id: value, update });
        }
        if (table === 'linkedin_config') {
          state.configUpdates.push(update);
        }
        return { error: null };
      },
      in: async (_column: string, values: unknown[]) => {
        if (table === 'linkedin_posts') {
          state.postDeleteUpdates = state.postDeleteUpdates ?? [];
          state.postDeleteUpdates.push({
            ids: values.map((value) => String(value)),
            update,
          });
        }
        return { error: null };
      },
    }),
  });
  return { from } as unknown as SupabaseClient;
}

function config(overrides: Partial<LinkedInStoredConfig> = {}): LinkedInStoredConfig {
  return {
    id: 'config-1',
    account_id: 'account-1',
    organization_urn: ORG_URN,
    access_token: 'token',
    refresh_token: null,
    token_expires_at: null,
    refresh_token_expires_at: null,
    status: 'connected',
    last_synced_at: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('LinkedIn sync pure helpers', () => {
  it('identifies own comments and previews text', () => {
    expect(isOwnActor(ORG_URN, ORG_URN)).toBe(true);
    expect(isOwnActor('urn:li:person:abc', ORG_URN)).toBe(false);
    expect(isOwnActor(null, ORG_URN)).toBe(false);
    expect(commentPreview('  hello\n\n world  ')).toBe('hello world');
    expect(commentPreview('')).toBe('Comment');
    expect(commentPreview('x'.repeat(200))).toHaveLength(140);
  });

  it('selects the latest comment and reply thread candidates', () => {
    const older = apiComment({
      commentUrn: 'c1',
      commentedAt: '2026-12-01T11:00:00.000Z',
    });
    const newer = apiComment({
      commentUrn: 'c2',
      commentedAt: '2026-12-01T12:00:00.000Z',
    });
    expect(latestComment([older, newer])?.commentUrn).toBe('c2');

    const withReplies = apiComment({ commentUrn: 'c3', hasReplies: true });
    const reply = apiComment({
      commentUrn: 'c4',
      hasReplies: true,
      parentCommentUrn: 'c3',
    });
    expect(
      replyThreadCandidates([withReplies, reply], 5).map((c) => c.commentUrn)
    ).toEqual(['c3']);
    expect(replyThreadCandidates([withReplies], 0)).toEqual([]);
  });

  it('dedupes comments and counts only new inbound comments after the first sync', () => {
    const existing = new Set(['c1']);
    const own = apiComment({ commentUrn: 'c2', actorUrn: ORG_URN });
    const inbound = apiComment({ commentUrn: 'c3' });
    const comments = dedupeComments([
      apiComment({ commentUrn: 'c1' }),
      apiComment({ commentUrn: 'c1' }),
      own,
      inbound,
    ]);
    expect(comments).toHaveLength(3);
    expect(countNewInboundComments(existing, comments, ORG_URN, true)).toBe(0);
    expect(countNewInboundComments(existing, comments, ORG_URN, false)).toBe(1);
  });

  it('builds post and comment rows', () => {
    const postRow = buildPostRow('account-1', 'config-1', apiPost());
    expect(postRow).toMatchObject({
      account_id: 'account-1',
      linkedin_config_id: 'config-1',
      post_urn: 'urn:li:share:1',
      content_type: 'text',
    });
    expect(postRow).not.toHaveProperty('source');

    const commentRow = buildCommentRow(
      'account-1',
      'config-1',
      'post-1',
      apiComment({ actorUrn: ORG_URN }),
      ORG_URN
    );
    expect(commentRow).toMatchObject({
      account_id: 'account-1',
      linkedin_config_id: 'config-1',
      post_id: 'post-1',
      comment_urn: 'urn:li:comment:(urn:li:share:1,1)',
      is_own: true,
      commented_at: '2026-12-01T11:00:00.000Z',
    });
  });
});

describe('runLinkedInSync', () => {
  it('does not mark unread on the first sync and counts new comments', async () => {
    const state: FakeState = {
      existingComments: { 'post-1': ['c1'] },
      unreadByPostId: { 'post-1': 0 },
      postUpserts: [],
      postUpdates: [],
      commentUpserts: [],
      configUpdates: [],
    };
    const admin = fakeAdmin(state);

    vi.mocked(listOrganizationPosts).mockResolvedValue([apiPost()]);
    vi.mocked(listPostComments).mockResolvedValue([
      apiComment({
        commentUrn: 'c1',
        commentedAt: '2026-12-01T11:00:00.000Z',
      }),
      apiComment({
        commentUrn: 'c2',
        text: 'New comment',
        commentedAt: '2026-12-01T12:00:00.000Z',
      }),
    ]);

    const result = await runLinkedInSync(admin, config(), 'token');

    expect(result).toEqual({
      success: true,
      syncedPosts: 1,
      syncedComments: 1,
    });
    expect(state.postUpdates).toHaveLength(1);
    expect(state.postUpdates[0].update).toMatchObject({
      unread_count: 0,
      comment_count: 2,
      last_comment_at: '2026-12-01T12:00:00.000Z',
      last_comment_preview: 'New comment',
    });
    expect(state.configUpdates[0]).toMatchObject({ last_error: null });
    expect(typeof state.configUpdates[0].last_synced_at).toBe('string');
  });

  it('increments unread for new inbound comments on later syncs and expands replies', async () => {
    const state: FakeState = {
      existingComments: { 'post-1': ['c1'] },
      unreadByPostId: { 'post-1': 2 },
      postUpserts: [],
      postUpdates: [],
      commentUpserts: [],
      configUpdates: [],
    };
    const admin = fakeAdmin(state);

    vi.mocked(listOrganizationPosts).mockResolvedValue([apiPost()]);
    vi.mocked(listPostComments).mockResolvedValue([
      apiComment({
        commentUrn: 'c1',
        hasReplies: true,
        text: 'Question',
        commentedAt: '2026-12-01T11:00:00.000Z',
      }),
      apiComment({
        commentUrn: 'c2',
        text: 'New inbound',
        commentedAt: '2026-12-01T12:00:00.000Z',
      }),
      apiComment({
        commentUrn: 'c3',
        actorUrn: ORG_URN,
        text: 'Our reply',
        commentedAt: '2026-12-01T13:00:00.000Z',
      }),
    ]);
    vi.mocked(listCommentReplies).mockResolvedValue([
      apiComment({
        commentUrn: 'c4',
        parentCommentUrn: 'c1',
        actorUrn: ORG_URN,
        text: 'Reply to c1',
        commentedAt: '2026-12-01T14:00:00.000Z',
      }),
    ]);

    const result = await runLinkedInSync(
      admin,
      config({ last_synced_at: '2026-12-01T10:00:00.000Z' }),
      'token'
    );

    expect(listCommentReplies).toHaveBeenCalledTimes(1);
    expect(result.syncedComments).toBe(3);
    expect(state.postUpdates[0].update).toMatchObject({
      unread_count: 3,
      comment_count: 4,
      last_comment_at: '2026-12-01T14:00:00.000Z',
      last_comment_preview: 'Reply to c1',
    });
    expect(
      state.commentUpserts.find((row) => row.comment_urn === 'c4')
    ).toMatchObject({ parent_comment_urn: 'c1', is_own: true });
  });

  it('stops on a 403 comment fetch error', async () => {
    const state: FakeState = {
      existingComments: {},
      unreadByPostId: {},
      postUpserts: [],
      postUpdates: [],
      commentUpserts: [],
      configUpdates: [],
    };
    const admin = fakeAdmin(state);
    vi.mocked(listOrganizationPosts).mockResolvedValue([apiPost()]);
    vi.mocked(listPostComments).mockRejectedValue(
      new LinkedInApiError('Missing scope', 403)
    );

    await expect(
      runLinkedInSync(admin, config(), 'token')
    ).rejects.toMatchObject({ status: 403 });
    expect(state.configUpdates).toHaveLength(0);
  });
});

describe('reconcileDeletedPostIds', () => {
  const nowMs = Date.parse('2026-12-24T12:00:00.000Z');
  const row = (
    id: string,
    postUrn: string,
    publishedAt: string | null
  ): { id: string; post_urn: string; published_at: string | null } => ({
    id,
    post_urn: postUrn,
    published_at: publishedAt,
  });

  it('marks every missing post when results are exhaustive', () => {
    const fetched = [apiPost({ urn: 'urn:li:share:1' })];
    const ids = reconcileDeletedPostIds({
      fetchedPosts: fetched,
      existingRows: [
        row('a', 'urn:li:share:1', '2026-12-01T10:00:00.000Z'),
        row('b', 'urn:li:share:2', '2026-12-02T10:00:00.000Z'),
      ],
      maxPosts: 10,
      nowMs,
    });
    expect(ids).toEqual(['b']);
  });

  it('treats an empty result as exhaustive and marks all missing posts', () => {
    const ids = reconcileDeletedPostIds({
      fetchedPosts: [],
      existingRows: [
        row('a', 'urn:li:share:1', '2026-12-01T10:00:00.000Z'),
        row('b', 'urn:li:share:2', null),
      ],
      maxPosts: 10,
      nowMs,
    });
    expect(ids).toEqual(['a', 'b']);
  });

  it('only reconciles inside the window when the page is full', () => {
    const fetched = Array.from({ length: 10 }, (_, index) =>
      apiPost({
        urn: `urn:li:share:${index + 1}`,
        publishedAt: `2026-12-${String(20 - index).padStart(2, '0')}T10:00:00.000Z`,
      })
    );
    const ids = reconcileDeletedPostIds({
      fetchedPosts: fetched,
      existingRows: [
        row('in-window-missing', 'urn:li:share:99', '2026-12-15T10:00:00.000Z'),
        row('before-window', 'urn:li:share:98', '2026-11-01T10:00:00.000Z'),
        row('in-window-present', 'urn:li:share:1', '2026-12-20T10:00:00.000Z'),
      ],
      maxPosts: 10,
      nowMs,
    });
    expect(ids).toEqual(['in-window-missing']);
  });

  it('exempts freshly published posts inside the grace period', () => {
    const ids = reconcileDeletedPostIds({
      fetchedPosts: [],
      existingRows: [
        row('fresh', 'urn:li:share:1', '2026-12-24T11:50:00.000Z'),
        row('old', 'urn:li:share:2', '2026-12-01T10:00:00.000Z'),
      ],
      maxPosts: 10,
      nowMs,
    });
    expect(ids).toEqual(['old']);
  });
});

describe('runLinkedInSync deletion reconciliation', () => {
  it('marks posts missing from the page as deleted', async () => {
    const state: FakeState = {
      existingComments: {},
      unreadByPostId: {},
      postUpserts: [],
      postUpdates: [],
      commentUpserts: [],
      configUpdates: [],
      activePosts: [
        {
          id: 'row-1',
          post_urn: 'urn:li:share:1',
          published_at: '2026-12-01T10:00:00.000Z',
        },
        {
          id: 'row-2',
          post_urn: 'urn:li:share:2',
          published_at: '2026-12-02T10:00:00.000Z',
        },
      ],
    };
    const admin = fakeAdmin(state);

    vi.mocked(listOrganizationPosts).mockResolvedValue([apiPost()]);
    vi.mocked(listPostComments).mockResolvedValue([]);

    await runLinkedInSync(admin, config(), 'token');

    expect(state.postDeleteUpdates).toHaveLength(1);
    expect(state.postDeleteUpdates?.[0].ids).toEqual(['row-2']);
    expect(state.postDeleteUpdates?.[0].update.deleted_at).toEqual(
      expect.any(String)
    );
  });

  it('does not mark posts that are still on the page', async () => {
    const state: FakeState = {
      existingComments: {},
      unreadByPostId: {},
      postUpserts: [],
      postUpdates: [],
      commentUpserts: [],
      configUpdates: [],
      activePosts: [
        {
          id: 'row-1',
          post_urn: 'urn:li:share:1',
          published_at: '2026-12-01T10:00:00.000Z',
        },
      ],
    };
    const admin = fakeAdmin(state);

    vi.mocked(listOrganizationPosts).mockResolvedValue([apiPost()]);
    vi.mocked(listPostComments).mockResolvedValue([]);

    await runLinkedInSync(admin, config(), 'token');

    expect(state.postDeleteUpdates ?? []).toHaveLength(0);
  });
});
