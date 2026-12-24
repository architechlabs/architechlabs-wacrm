'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  Building2,
  ExternalLink,
  FileText,
  ImageIcon,
  Loader2,
  MessageSquare,
  RefreshCw,
} from 'lucide-react';
import { toast } from 'sonner';
import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/hooks/use-auth';
import { usePermission } from '@/hooks/use-permission';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { LinkedInPostList } from '@/components/linkedin/linkedin-post-list';
import { LinkedInCommentThread } from '@/components/linkedin/linkedin-comment-thread';
import { LinkedInComposer } from '@/components/linkedin/linkedin-composer';
import { LinkedInAnalytics } from '@/components/linkedin/linkedin-analytics';
import type {
  LinkedInComment,
  LinkedInConfigPublic,
  LinkedInMember,
  LinkedInPost,
  LinkedInPostNote,
} from '@/types/linkedin';

type LinkedInTab = 'comments' | 'publish' | 'analytics';

function contentLabel(contentType: LinkedInPost['content_type']): string {
  switch (contentType) {
    case 'image':
      return 'Image post';
    case 'video':
      return 'Video post';
    case 'document':
      return 'Document post';
    case 'article':
      return 'Article post';
    case 'multi_image':
      return 'Multi-image post';
    case 'poll':
      return 'Poll';
    default:
      return 'Text post';
  }
}

export default function LinkedInPage() {
  const { accountId, profileLoading, user } = useAuth();
  const canViewLinkedIn = usePermission('linkedin.view');
  const canReply = usePermission('linkedin.comments');
  const canPublish = usePermission('linkedin.publish');
  const canManage = usePermission('linkedin.manage');

  const [config, setConfig] = useState<LinkedInConfigPublic | null>(null);
  const [configLoading, setConfigLoading] = useState(true);
  const [tab, setTab] = useState<LinkedInTab>('comments');

  const [posts, setPosts] = useState<LinkedInPost[]>([]);
  const [postsLoading, setPostsLoading] = useState(true);
  const [activePost, setActivePost] = useState<LinkedInPost | null>(null);
  const [comments, setComments] = useState<LinkedInComment[]>([]);
  const [commentsLoading, setCommentsLoading] = useState(false);
  const [notes, setNotes] = useState<LinkedInPostNote[]>([]);
  const [members, setMembers] = useState<LinkedInMember[]>([]);
  const [selectedPostIds, setSelectedPostIds] = useState<Set<string>>(
    new Set()
  );
  const [bulkBusy, setBulkBusy] = useState(false);
  const [analyticsVersion, setAnalyticsVersion] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const autoSyncRef = useRef(false);

  const loadConfig = useCallback(async () => {
    setConfigLoading(true);
    try {
      const res = await fetch('/api/linkedin/config');
      if (res.ok) {
        const data = (await res.json()) as {
          config: LinkedInConfigPublic | null;
        };
        setConfig(data.config);
      }
    } finally {
      setConfigLoading(false);
    }
  }, []);

  const loadPosts = useCallback(async () => {
    if (!accountId) return;
    setPostsLoading(true);
    try {
      const supabase = createClient();
      const { data, error } = await supabase
        .from('linkedin_posts')
        .select('*')
        .eq('account_id', accountId)
        .is('deleted_at', null)
        .order('published_at', { ascending: false, nullsFirst: false })
        .limit(100);
      if (error) throw error;
      setPosts((data ?? []) as LinkedInPost[]);
    } catch (err) {
      console.warn('[linkedin] failed to load posts:', err);
      setPosts([]);
    } finally {
      setPostsLoading(false);
    }
  }, [accountId]);

  const loadComments = useCallback(
    async (postId: string) => {
      if (!accountId) return;
      setCommentsLoading(true);
      try {
        const supabase = createClient();
        const { data, error } = await supabase
          .from('linkedin_comments')
          .select('*')
          .eq('account_id', accountId)
          .eq('post_id', postId)
          .order('commented_at', { ascending: true })
          .limit(500);
        if (error) throw error;
        setComments((data ?? []) as LinkedInComment[]);
      } catch (err) {
        toast.error(
          err instanceof Error ? err.message : 'Failed to load comments'
        );
      } finally {
        setCommentsLoading(false);
      }
    },
    [accountId]
  );

  const loadNotes = useCallback(
    async (postId: string) => {
      if (!accountId) return;
      try {
        const supabase = createClient();
        const { data, error } = await supabase
          .from('linkedin_post_notes')
          .select('*')
          .eq('account_id', accountId)
          .eq('post_id', postId)
          .order('created_at', { ascending: true })
          .limit(200);
        if (error) throw error;
        setNotes((data ?? []) as LinkedInPostNote[]);
      } catch (err) {
        console.warn('[linkedin] failed to load notes:', err);
        setNotes([]);
      }
    },
    [accountId]
  );

  const loadMembers = useCallback(async () => {
    try {
      const supabase = createClient();
      const { data, error } = await supabase
        .from('profiles')
        .select('id, user_id, full_name, avatar_url')
        .order('full_name');
      if (error) throw error;
      setMembers((data ?? []) as LinkedInMember[]);
    } catch (err) {
      console.warn('[linkedin] failed to load members:', err);
    }
  }, []);

  const syncNow = useCallback(
    async (silent = false) => {
      setSyncing(true);
      try {
        const res = await fetch('/api/linkedin/sync', { method: 'POST' });
        const data = await res.json().catch(() => null);
        if (!res.ok) {
          throw new Error(data?.error || 'Failed to sync LinkedIn');
        }
        if (!silent) {
          toast.success(
            `Synced ${data?.syncedPosts ?? 0} posts and ${
              data?.syncedComments ?? 0
            } new comments`
          );
        }
        await Promise.all([loadConfig(), loadPosts()]);
        setAnalyticsVersion((v) => v + 1);
        if (activePost) {
          await loadComments(activePost.id);
        }
      } catch (err) {
        if (!silent) {
          toast.error(
            err instanceof Error ? err.message : 'Failed to sync LinkedIn'
          );
        }
      } finally {
        setSyncing(false);
      }
    },
    [activePost, loadComments, loadConfig, loadPosts]
  );

  useEffect(() => {
    if (!profileLoading && canViewLinkedIn) {
      void loadConfig();
    } else if (!profileLoading) {
      setConfigLoading(false);
    }
  }, [profileLoading, canViewLinkedIn, loadConfig]);

  useEffect(() => {
    if (!profileLoading && accountId && canViewLinkedIn) {
      void loadPosts();
      void loadMembers();
    }
  }, [profileLoading, accountId, canViewLinkedIn, loadPosts, loadMembers]);

  useEffect(() => {
    if (
      !profileLoading &&
      canViewLinkedIn &&
      config?.status === 'connected' &&
      !config.last_synced_at &&
      !autoSyncRef.current
    ) {
      autoSyncRef.current = true;
      void syncNow(true);
    }
  }, [profileLoading, canViewLinkedIn, config, syncNow]);

  useEffect(() => {
    if (!accountId) return;
    const supabase = createClient();
    const channel = supabase
      .channel(`linkedin-inbox:${accountId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'linkedin_posts',
          filter: `account_id=eq.${accountId}`,
        },
        () => {
          void loadPosts();
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'linkedin_comments',
          filter: `account_id=eq.${accountId}`,
        },
        (payload) => {
          const incoming = payload.new as LinkedInComment;
          if (activePost && incoming.post_id === activePost.id) {
            setComments((prev) =>
              prev.some((c) => c.id === incoming.id)
                ? prev
                : [...prev, incoming]
            );
          }
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'linkedin_post_notes',
          filter: `account_id=eq.${accountId}`,
        },
        (payload) => {
          const incoming = payload.new as LinkedInPostNote;
          if (activePost && incoming.post_id === activePost.id) {
            setNotes((prev) =>
              prev.some((n) => n.id === incoming.id)
                ? prev
                : [...prev, incoming]
            );
          }
        }
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [accountId, activePost, loadPosts]);

  const handleSelectPost = async (post: LinkedInPost) => {
    setActivePost(post);
    setNotes([]);
    void loadComments(post.id);
    void loadNotes(post.id);

    if (post.unread_count > 0 && accountId && (canReply || canPublish || canManage)) {
      const supabase = createClient();
      const { error } = await supabase
        .from('linkedin_posts')
        .update({ unread_count: 0 })
        .eq('id', post.id)
        .eq('account_id', accountId);
      if (!error) {
        setPosts((prev) =>
          prev.map((p) => (p.id === post.id ? { ...p, unread_count: 0 } : p))
        );
      }
    }
  };

  const handleAssignPost = async (userId: string | null) => {
    if (!accountId || !activePost) return;
    const now = new Date().toISOString();
    const patch = {
      assigned_to_user_id: userId,
      assigned_at: userId ? now : null,
      updated_at: now,
    };
    try {
      const supabase = createClient();
      const { error } = await supabase
        .from('linkedin_posts')
        .update(patch)
        .eq('id', activePost.id)
        .eq('account_id', accountId);
      if (error) throw new Error(error.message);
      setPosts((prev) =>
        prev.map((p) => (p.id === activePost.id ? { ...p, ...patch } : p))
      );
      setActivePost((prev) =>
        prev ? { ...prev, ...patch } : prev
      );
      toast.success(userId ? 'Post assigned' : 'Post unassigned');
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'Failed to update assignment'
      );
    }
  };

  const handleToggleSelect = (postId: string) => {
    setSelectedPostIds((prev) => {
      const next = new Set(prev);
      if (next.has(postId)) next.delete(postId);
      else next.add(postId);
      return next;
    });
  };

  const handleBulkMarkRead = async () => {
    if (!accountId || selectedPostIds.size === 0 || bulkBusy) return;
    setBulkBusy(true);
    try {
      const ids = [...selectedPostIds];
      const supabase = createClient();
      const { error } = await supabase
        .from('linkedin_posts')
        .update({ unread_count: 0, updated_at: new Date().toISOString() })
        .in('id', ids)
        .eq('account_id', accountId);
      if (error) throw new Error(error.message);
      setPosts((prev) =>
        prev.map((p) =>
          selectedPostIds.has(p.id) ? { ...p, unread_count: 0 } : p
        )
      );
      setActivePost((prev) =>
        prev && selectedPostIds.has(prev.id)
          ? { ...prev, unread_count: 0 }
          : prev
      );
      setSelectedPostIds(new Set());
      toast.success(`Marked ${ids.length} post(s) as read`);
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'Failed to mark posts as read'
      );
    } finally {
      setBulkBusy(false);
    }
  };

  const handleBulkAssign = async (userId: string | null) => {
    if (!accountId || selectedPostIds.size === 0 || bulkBusy) return;
    setBulkBusy(true);
    try {
      const ids = [...selectedPostIds];
      const now = new Date().toISOString();
      const patch = {
        assigned_to_user_id: userId,
        assigned_at: userId ? now : null,
        updated_at: now,
      };
      const supabase = createClient();
      const { error } = await supabase
        .from('linkedin_posts')
        .update(patch)
        .in('id', ids)
        .eq('account_id', accountId);
      if (error) throw new Error(error.message);
      setPosts((prev) =>
        prev.map((p) => (selectedPostIds.has(p.id) ? { ...p, ...patch } : p))
      );
      setActivePost((prev) =>
        prev && selectedPostIds.has(prev.id) ? { ...prev, ...patch } : prev
      );
      setSelectedPostIds(new Set());
      toast.success(userId ? 'Posts assigned' : 'Posts unassigned');
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'Failed to update assignment'
      );
    } finally {
      setBulkBusy(false);
    }
  };

  const handleNoteAdded = (note: LinkedInPostNote) => {
    setNotes((prev) =>
      prev.some((n) => n.id === note.id) ? prev : [...prev, note]
    );
  };

  const handleNoteDeleted = (noteId: string) => {
    setNotes((prev) => prev.filter((n) => n.id !== noteId));
  };

  const handleReplySent = (comment: LinkedInComment) => {
    setComments((prev) =>
      prev.some((c) => c.id === comment.id) ? prev : [...prev, comment]
    );
    void loadPosts();
  };

  const handlePostPublished = () => {
    void loadPosts();
  };

  const commentPosts = useMemo(() => {
    return [...posts].sort((a, b) => {
      const aTime = a.last_comment_at ? Date.parse(a.last_comment_at) : 0;
      const bTime = b.last_comment_at ? Date.parse(b.last_comment_at) : 0;
      if (bTime !== aTime) return bTime - aTime;
      const aPublished = a.published_at ? Date.parse(a.published_at) : 0;
      const bPublished = b.published_at ? Date.parse(b.published_at) : 0;
      return bPublished - aPublished;
    });
  }, [posts]);

  const crmPosts = useMemo(
    () => posts.filter((post) => post.source === 'crm'),
    [posts]
  );

  if (profileLoading || configLoading) {
    return (
      <div className="text-muted-foreground flex h-[calc(100vh-4rem)] items-center justify-center gap-2 text-sm">
        <Loader2 className="h-4 w-4 animate-spin" />
        Loading LinkedIn...
      </div>
    );
  }

  if (!canViewLinkedIn) {
    return (
      <div className="flex h-[calc(100vh-4rem)] flex-col items-center justify-center p-6 text-center">
        <div className="bg-muted mb-4 flex h-14 w-14 items-center justify-center rounded-full">
          <Building2 className="text-muted-foreground h-7 w-7" />
        </div>
        <h1 className="text-foreground text-lg font-semibold">
          Permission required
        </h1>
        <p className="text-muted-foreground mt-1 max-w-md text-sm">
          Ask an organization admin to grant you the View LinkedIn permission.
        </p>
      </div>
    );
  }

  const isConnected = config?.status === 'connected';

  if (!isConnected) {
    const isSelecting = config?.status === 'selecting';
    const isError = config?.status === 'error';
    return (
      <div className="flex h-[calc(100vh-4rem)] flex-col items-center justify-center p-6 text-center">
        <div className="bg-muted mb-4 flex h-14 w-14 items-center justify-center rounded-full">
          <Building2 className="h-7 w-7 text-blue-600" />
        </div>
        <h1 className="text-foreground text-lg font-semibold">
          {isSelecting
            ? 'Select your LinkedIn Company Page'
            : isError
              ? 'Reconnect LinkedIn'
              : 'Connect LinkedIn Company Page'}
        </h1>
        <p className="text-muted-foreground mt-1 max-w-md text-sm">
          {isSelecting
            ? 'Choose which LinkedIn Company Page this workspace should use in Settings to finish setup.'
            : isError
              ? config?.last_error ||
                'The LinkedIn connection expired or was revoked. Reconnect in Settings to continue.'
              : 'Connect a LinkedIn Company Page in Settings to sync posts and comments, reply publicly, and publish from the CRM.'}
        </p>
        {canManage ? (
          <Link href="/settings?tab=linkedin" className="mt-5">
            <Button type="button">
              {isSelecting || isError
                ? 'Go to LinkedIn Settings'
                : 'Connect LinkedIn in Settings'}
            </Button>
          </Link>
        ) : (
          <p className="text-muted-foreground mt-5 text-xs">
            Ask an organization admin to connect the LinkedIn Company Page.
          </p>
        )}
      </div>
    );
  }

  const hasActiveSelection = tab === 'comments' && activePost != null;

  return (
    <div className="flex h-[calc(100vh-4rem)] flex-col overflow-hidden">
      <div className="border-border bg-card flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3">
        <div className="flex min-w-0 items-center gap-3">
          <div className="bg-muted flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full">
            {config?.logo_url ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={config.logo_url}
                alt={config.page_name || 'LinkedIn page'}
                className="h-full w-full object-cover"
              />
            ) : (
              <Building2 className="text-muted-foreground h-5 w-5" />
            )}
          </div>
          <div className="min-w-0">
            <p className="text-foreground truncate text-sm font-semibold">
              {config?.page_name || config?.organization_id || 'LinkedIn Page'}
            </p>
            <p className="text-muted-foreground truncate text-xs">
              Connected as{' '}
              {config?.member_name ||
                config?.member_email ||
                config?.member_urn ||
                'LinkedIn member'}
              {config?.last_synced_at
                ? ` · Last synced ${new Date(
                    config.last_synced_at
                  ).toLocaleString()}`
                : ' · Not synced yet'}
            </p>
          </div>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void syncNow()}
          disabled={syncing}
        >
          {syncing ? (
            <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
          ) : (
            <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
          )}
          Sync now
        </Button>
      </div>

      <div className="border-border border-b p-2">
        <div className="bg-muted inline-flex rounded-md p-0.5 text-xs">
          {(['comments', 'publish', 'analytics'] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTab(t)}
              className={cn(
                'rounded px-4 py-1.5 capitalize transition-colors',
                tab === t
                  ? 'bg-background text-foreground font-medium shadow-xs'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              {t}
            </button>
          ))}
        </div>
      </div>

      {tab === 'comments' ? (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <div
            className={cn(
              'border-border bg-card flex h-full w-full flex-col border-r md:w-80 lg:w-96',
              hasActiveSelection ? 'hidden md:flex' : 'flex'
            )}
          >
            <LinkedInPostList
              posts={commentPosts}
              activeId={activePost?.id ?? null}
              onSelect={handleSelectPost}
              loading={postsLoading}
              members={members}
              currentUserId={user?.id ?? null}
              canManageInbox={canReply || canManage}
              selectedIds={selectedPostIds}
              onToggleSelect={handleToggleSelect}
              onClearSelection={() => setSelectedPostIds(new Set())}
              onBulkMarkRead={() => void handleBulkMarkRead()}
              onBulkAssign={(userId) => void handleBulkAssign(userId)}
              bulkBusy={bulkBusy}
            />
          </div>

          <div
            className={cn(
              'h-full flex-1',
              hasActiveSelection ? 'flex' : 'hidden md:flex'
            )}
          >
            {activePost ? (
              <LinkedInCommentThread
                post={activePost}
                comments={comments}
                canReply={canReply}
                canManageInbox={canReply || canManage}
                canManageConnection={canManage}
                isConnected={isConnected}
                loading={commentsLoading}
                onBack={() => setActivePost(null)}
                onReplySent={handleReplySent}
                members={members}
                currentUserId={user?.id ?? null}
                notes={notes}
                onAssignChange={(userId) => void handleAssignPost(userId)}
                onNoteAdded={handleNoteAdded}
                onNoteDeleted={handleNoteDeleted}
              />
            ) : (
              <div className="text-muted-foreground flex flex-1 flex-col items-center justify-center gap-2 text-sm">
                <MessageSquare className="h-8 w-8 opacity-40" />
                <p>Select a post to view its comments</p>
              </div>
            )}
          </div>
        </div>
      ) : tab === 'publish' ? (
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <div className="mx-auto max-w-3xl space-y-6">
            <LinkedInComposer
              canPublish={canPublish}
              isConnected={isConnected}
              onPublished={handlePostPublished}
            />

            <div>
              <h3 className="text-foreground text-sm font-medium">
                Published from this CRM
              </h3>
              {postsLoading ? (
                <div className="text-muted-foreground mt-3 flex items-center gap-2 text-xs">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Loading posts...
                </div>
              ) : crmPosts.length === 0 ? (
                <p className="text-muted-foreground mt-2 text-xs">
                  No posts published from the CRM yet. Your first published post
                  will appear here.
                </p>
              ) : (
                <ul className="mt-3 space-y-3">
                  {crmPosts.map((post) => (
                    <li
                      key={post.id}
                      className="bg-card border-border rounded-xl border p-4"
                    >
                      <div className="flex items-start gap-3">
                        <div className="bg-muted flex h-9 w-9 shrink-0 items-center justify-center rounded-md">
                          {post.content_type === 'image' ? (
                            <ImageIcon className="text-muted-foreground h-4 w-4" />
                          ) : (
                            <FileText className="text-muted-foreground h-4 w-4" />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="text-foreground line-clamp-4 text-sm whitespace-pre-wrap">
                            {post.commentary || 'LinkedIn post'}
                          </p>
                          <div className="text-muted-foreground mt-2 flex flex-wrap items-center gap-2 text-xs">
                            <span>{contentLabel(post.content_type)}</span>
                            {post.published_at && (
                              <>
                                <span>·</span>
                                <span>
                                  {new Date(post.published_at).toLocaleString()}
                                </span>
                              </>
                            )}
                            {post.permalink && (
                              <>
                                <span>·</span>
                                <a
                                  href={post.permalink}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="text-foreground hover:underline inline-flex items-center gap-1"
                                >
                                  Open on LinkedIn
                                  <ExternalLink className="h-3 w-3" />
                                </a>
                              </>
                            )}
                          </div>
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <LinkedInAnalytics refreshKey={analyticsVersion} />
        </div>
      )}
    </div>
  );
}
