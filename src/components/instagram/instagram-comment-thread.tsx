'use client';

import { useMemo, useState } from 'react';
import { ArrowLeft, ExternalLink, Loader2, Send } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { InstagramComment, InstagramMediaThread } from '@/types/instagram';

interface InstagramCommentThreadProps {
  post: InstagramMediaThread;
  comments: InstagramComment[];
  canSend: boolean;
  isConnected: boolean;
  loading?: boolean;
  onBack?: () => void;
  onReplySent: (comment: InstagramComment) => void;
}

interface ThreadedComment {
  comment: InstagramComment;
  replies: InstagramComment[];
}

/**
 * Group flat comment rows into one-level threads keyed off the Instagram
 * comment ids. Orphaned replies (parent never ingested) surface as
 * top-level so nothing is hidden.
 */
export function buildCommentThreads(
  comments: InstagramComment[]
): ThreadedComment[] {
  const byParent = new Map<string, InstagramComment[]>();
  const topLevel: InstagramComment[] = [];
  const knownIds = new Set(comments.map((c) => c.ig_comment_id));

  for (const comment of comments) {
    if (
      comment.parent_ig_comment_id &&
      knownIds.has(comment.parent_ig_comment_id)
    ) {
      const list = byParent.get(comment.parent_ig_comment_id) ?? [];
      list.push(comment);
      byParent.set(comment.parent_ig_comment_id, list);
    } else {
      topLevel.push(comment);
    }
  }

  const sortAsc = (a: InstagramComment, b: InstagramComment) =>
    new Date(a.commented_at).getTime() - new Date(b.commented_at).getTime();

  topLevel.sort(sortAsc);
  return topLevel.map((comment) => ({
    comment,
    replies: (byParent.get(comment.ig_comment_id) ?? []).sort(sortAsc),
  }));
}

function formatCommentTime(iso: string): string {
  const date = new Date(iso);
  const diffMs = Date.now() - date.getTime();
  const diffMin = Math.floor(diffMs / 60_000);
  if (diffMin < 1) return 'now';
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  return date.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
  });
}

export function InstagramCommentThread({
  post,
  comments,
  canSend,
  isConnected,
  loading = false,
  onBack,
  onReplySent,
}: InstagramCommentThreadProps) {
  const [replyTargetId, setReplyTargetId] = useState<string | null>(null);
  const [replyText, setReplyText] = useState('');
  const [sending, setSending] = useState(false);

  const threads = useMemo(() => buildCommentThreads(comments), [comments]);

  const thumb = post.thumbnail_url ?? post.media_url;
  const replyDisabled = !canSend || !isConnected;

  const sendReply = async (parent: InstagramComment) => {
    const trimmed = replyText.trim();
    if (!trimmed || sending || replyDisabled) return;

    setSending(true);
    try {
      const res = await fetch('/api/instagram/comments/reply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          comment_id: parent.id,
          message: trimmed,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.error || 'Failed to post reply');
      }
      setReplyText('');
      setReplyTargetId(null);
      if (data?.comment) {
        onReplySent(data.comment as InstagramComment);
      }
      toast.success('Reply posted on Instagram');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to post reply');
    } finally {
      setSending(false);
    }
  };

  const renderComment = (
    comment: InstagramComment,
    opts: { isReply: boolean }
  ) => {
    const displayName = comment.is_own
      ? 'You'
      : comment.from_username
        ? `@${comment.from_username}`
        : 'Instagram user';

    return (
      <div
        key={comment.id}
        className={cn('flex', opts.isReply && 'ml-8')}
      >
        <div
          className={cn(
            'max-w-[85%] rounded-2xl px-3.5 py-2 text-sm shadow-xs',
            comment.is_own
              ? 'bg-primary/10 text-foreground border-primary/20 border'
              : 'bg-muted text-foreground'
          )}
        >
          <div className="flex items-baseline gap-2">
            <span className="text-xs font-semibold">{displayName}</span>
            <span className="text-muted-foreground text-[10px]">
              {formatCommentTime(comment.commented_at)}
            </span>
          </div>
          <p className="mt-0.5 break-words whitespace-pre-wrap">
            {comment.text || ''}
          </p>
          {!replyDisabled && !opts.isReply && (
            <button
              type="button"
              onClick={() => {
                setReplyTargetId(
                  replyTargetId === comment.id ? null : comment.id
                );
                setReplyText('');
              }}
              className="text-muted-foreground hover:text-foreground mt-1 text-[11px] font-medium"
            >
              Reply
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="bg-background flex h-full flex-1 flex-col">
      {/* Post context header */}
      <div className="border-border bg-card flex items-center gap-3 border-b px-4 py-3">
        {onBack && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="md:hidden"
            onClick={onBack}
          >
            <ArrowLeft className="h-4 w-4" />
          </Button>
        )}
        {thumb ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={thumb}
            alt="Post"
            className="h-12 w-12 shrink-0 rounded-md object-cover"
          />
        ) : null}
        <div className="min-w-0 flex-1">
          <p className="text-foreground line-clamp-2 text-sm font-medium">
            {post.caption?.trim() || 'Instagram post'}
          </p>
          {post.permalink && (
            <a
              href={post.permalink}
              target="_blank"
              rel="noreferrer"
              className="text-muted-foreground hover:text-foreground mt-0.5 inline-flex items-center gap-1 text-xs"
            >
              View on Instagram
              <ExternalLink className="h-3 w-3" />
            </a>
          )}
        </div>
      </div>

      {!isConnected && (
        <div className="border-border bg-muted/60 text-muted-foreground border-b px-4 py-2 text-xs">
          Instagram account is disconnected. Reconnect in Settings to reply.
        </div>
      )}

      {/* Comments */}
      <div className="flex-1 space-y-3 overflow-y-auto p-4">
        {loading ? (
          <div className="text-muted-foreground py-8 text-center text-xs">
            Loading comments...
          </div>
        ) : threads.length === 0 ? (
          <div className="text-muted-foreground py-8 text-center text-xs">
            No comments on this post yet.
          </div>
        ) : (
          threads.map(({ comment, replies }) => (
            <div key={comment.id} className="space-y-2">
              {renderComment(comment, { isReply: false })}

              {replies.map((reply) => renderComment(reply, { isReply: true }))}

              {replyTargetId === comment.id && (
                <div className="ml-8 flex items-end gap-2">
                  <textarea
                    value={replyText}
                    onChange={(e) => setReplyText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        void sendReply(comment);
                      }
                      if (e.key === 'Escape') {
                        setReplyTargetId(null);
                        setReplyText('');
                      }
                    }}
                    rows={1}
                    autoFocus
                    placeholder="Write a public reply... (Enter to send)"
                    className="border-input bg-background text-foreground placeholder:text-muted-foreground focus-visible:ring-ring flex-1 resize-none rounded-md border px-3 py-2 text-sm focus-visible:ring-1 focus-visible:outline-none"
                  />
                  <Button
                    type="button"
                    size="icon"
                    disabled={sending || !replyText.trim()}
                    onClick={() => void sendReply(comment)}
                  >
                    {sending ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Send className="h-4 w-4" />
                    )}
                  </Button>
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
