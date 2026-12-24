'use client';

import { useMemo, useState } from 'react';
import {
  ArrowLeft,
  ExternalLink,
  Loader2,
  Send,
  StickyNote,
  Trash2,
  UserCheck,
  Zap,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { createClient } from '@/lib/supabase/client';
import { cn } from '@/lib/utils';
import { LinkedInQuickReplyPicker } from './linkedin-quick-reply-picker';
import type {
  LinkedInComment,
  LinkedInMember,
  LinkedInPost,
  LinkedInPostNote,
} from '@/types/linkedin';

const MAX_REPLY_CHARS = 1250;

interface LinkedInCommentThreadProps {
  post: LinkedInPost;
  comments: LinkedInComment[];
  canReply: boolean;
  canManageInbox: boolean;
  canManageConnection: boolean;
  isConnected: boolean;
  loading?: boolean;
  onBack?: () => void;
  onReplySent: (comment: LinkedInComment) => void;
  members: LinkedInMember[];
  currentUserId: string | null;
  notes: LinkedInPostNote[];
  onAssignChange: (userId: string | null) => void;
  onNoteAdded: (note: LinkedInPostNote) => void;
  onNoteDeleted: (noteId: string) => void;
}

interface ThreadedComment {
  comment: LinkedInComment;
  replies: LinkedInComment[];
}

/**
 * Group flat comment rows into one-level threads keyed off comment URNs.
 * Replies to replies are folded under their top-level ancestor; orphaned
 * replies surface as top-level so nothing is hidden.
 */
export function buildCommentThreads(
  comments: LinkedInComment[]
): ThreadedComment[] {
  const byUrn = new Map(comments.map((c) => [c.comment_urn, c]));

  const rootOf = (comment: LinkedInComment): LinkedInComment => {
    let current = comment;
    const seen = new Set<string>();
    while (
      current.parent_comment_urn &&
      byUrn.has(current.parent_comment_urn) &&
      !seen.has(current.comment_urn)
    ) {
      seen.add(current.comment_urn);
      const parent = byUrn.get(current.parent_comment_urn);
      if (!parent || parent.comment_urn === current.comment_urn) break;
      current = parent;
    }
    return current;
  };

  const topLevel: LinkedInComment[] = [];
  const repliesByRoot = new Map<string, LinkedInComment[]>();

  for (const comment of comments) {
    const root = rootOf(comment);
    if (root.comment_urn === comment.comment_urn) {
      topLevel.push(comment);
    } else {
      const list = repliesByRoot.get(root.comment_urn) ?? [];
      list.push(comment);
      repliesByRoot.set(root.comment_urn, list);
    }
  }

  const sortAsc = (a: LinkedInComment, b: LinkedInComment) =>
    Date.parse(a.commented_at) - Date.parse(b.commented_at);

  topLevel.sort(sortAsc);
  return topLevel.map((comment) => ({
    comment,
    replies: (repliesByRoot.get(comment.comment_urn) ?? []).sort(sortAsc),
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

export function LinkedInCommentThread({
  post,
  comments,
  canReply,
  canManageInbox,
  canManageConnection,
  isConnected,
  loading = false,
  onBack,
  onReplySent,
  members,
  currentUserId,
  notes,
  onAssignChange,
  onNoteAdded,
  onNoteDeleted,
}: LinkedInCommentThreadProps) {
  const [replyTargetId, setReplyTargetId] = useState<string | null>(null);
  const [replyText, setReplyText] = useState('');
  const [sending, setSending] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [noteText, setNoteText] = useState('');
  const [savingNote, setSavingNote] = useState(false);

  const threads = useMemo(() => buildCommentThreads(comments), [comments]);
  const replyDisabled = !canReply || !isConnected;
  const memberById = useMemo(
    () => new Map(members.map((member) => [member.user_id, member])),
    [members]
  );

  const sendReply = async (parent: LinkedInComment) => {
    const trimmed = replyText.trim();
    if (!trimmed || sending || replyDisabled) return;
    if (trimmed.length > MAX_REPLY_CHARS) {
      toast.error(
        `LinkedIn comment replies are limited to ${MAX_REPLY_CHARS} characters`
      );
      return;
    }

    setSending(true);
    try {
      const res = await fetch('/api/linkedin/comments/reply', {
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
        onReplySent(data.comment as LinkedInComment);
      }
      toast.success('Reply posted on LinkedIn');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to post reply');
    } finally {
      setSending(false);
    }
  };

  const handleAddNote = async () => {
    const body = noteText.trim();
    if (!body || !canManageInbox || !currentUserId || savingNote) return;
    setSavingNote(true);
    try {
      const supabase = createClient();
      const { data, error } = await supabase
        .from('linkedin_post_notes')
        .insert({
          account_id: post.account_id,
          post_id: post.id,
          author_user_id: currentUserId,
          body,
        })
        .select('*')
        .single();
      if (error || !data) {
        throw new Error(error?.message || 'Failed to add note');
      }
      onNoteAdded(data as LinkedInPostNote);
      setNoteText('');
      toast.success('Internal note added');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to add note');
    } finally {
      setSavingNote(false);
    }
  };

  const handleDeleteNote = async (noteId: string) => {
    try {
      const supabase = createClient();
      const { error } = await supabase
        .from('linkedin_post_notes')
        .delete()
        .eq('id', noteId);
      if (error) throw new Error(error.message);
      onNoteDeleted(noteId);
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'Failed to delete note'
      );
    }
  };

  const renderComment = (
    comment: LinkedInComment,
    opts: { isReply: boolean }
  ) => {
    const displayName = comment.is_own
      ? 'Your page'
      : comment.actor_name || 'LinkedIn member';

    return (
      <div key={comment.id} className={cn('flex', opts.isReply && 'ml-8')}>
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

  const assignedName = post.assigned_to_user_id
    ? memberById.get(post.assigned_to_user_id)?.full_name || 'Assigned'
    : null;

  return (
    <div className="bg-background flex h-full flex-1 flex-col">
      <div className="border-border bg-card flex flex-wrap items-center gap-3 border-b px-4 py-3">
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
        <div className="min-w-0 flex-1">
          <p className="text-foreground line-clamp-2 text-sm font-medium">
            {post.commentary?.trim() || 'LinkedIn post'}
          </p>
          {post.permalink && (
            <a
              href={post.permalink}
              target="_blank"
              rel="noreferrer"
              className="text-muted-foreground hover:text-foreground mt-0.5 inline-flex items-center gap-1 text-xs"
            >
              View on LinkedIn
              <ExternalLink className="h-3 w-3" />
            </a>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setNotesOpen((open) => !open)}
          >
            <StickyNote className="mr-1.5 h-3.5 w-3.5" />
            Notes ({notes.length})
          </Button>
          {canManageInbox ? (
            <div className="flex items-center gap-1.5">
              <UserCheck className="text-muted-foreground h-3.5 w-3.5" />
              <select
                aria-label="Assign post"
                value={post.assigned_to_user_id ?? ''}
                onChange={(e) => onAssignChange(e.target.value || null)}
                className="border-input bg-background text-foreground h-8 max-w-[150px] rounded-md border px-2 text-xs"
              >
                <option value="">Unassigned</option>
                {members.map((member) => (
                  <option key={member.user_id} value={member.user_id}>
                    {member.full_name || 'Member'}
                  </option>
                ))}
              </select>
            </div>
          ) : assignedName ? (
            <span className="text-muted-foreground inline-flex items-center gap-1 text-xs">
              <UserCheck className="h-3.5 w-3.5" />
              {assignedName}
            </span>
          ) : null}
        </div>
      </div>

      {notesOpen && (
        <div className="border-border bg-muted/30 space-y-3 border-b px-4 py-3">
          <p className="text-foreground text-xs font-semibold">
            Internal notes{' '}
            <span className="text-muted-foreground font-normal">
              (team-only, never posted to LinkedIn)
            </span>
          </p>
          {notes.length === 0 ? (
            <p className="text-muted-foreground text-xs">
              No internal notes yet.
            </p>
          ) : (
            <ul className="space-y-2">
              {notes.map((note) => {
                const author = note.author_user_id
                  ? memberById.get(note.author_user_id)?.full_name ||
                    'Teammate'
                  : 'Teammate';
                const canDelete =
                  canManageInbox &&
                  (canManageConnection ||
                    note.author_user_id === currentUserId);
                return (
                  <li
                    key={note.id}
                    className="bg-background border-border rounded-md border px-3 py-2 text-xs"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-foreground font-medium">
                          {author}{' '}
                          <span className="text-muted-foreground font-normal">
                            · {new Date(note.created_at).toLocaleString()}
                          </span>
                        </p>
                        <p className="text-foreground mt-1 break-words whitespace-pre-wrap">
                          {note.body}
                        </p>
                      </div>
                      {canDelete && (
                        <button
                          type="button"
                          aria-label="Delete note"
                          onClick={() => void handleDeleteNote(note.id)}
                          className="text-muted-foreground hover:text-destructive shrink-0"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          {canManageInbox && (
            <div className="flex items-end gap-2">
              <textarea
                value={noteText}
                onChange={(e) => setNoteText(e.target.value)}
                rows={2}
                placeholder="Add an internal note for your team..."
                className="border-input bg-background text-foreground placeholder:text-muted-foreground focus-visible:ring-ring flex-1 resize-none rounded-md border px-3 py-2 text-xs focus-visible:ring-1 focus-visible:outline-none"
              />
              <Button
                type="button"
                size="sm"
                disabled={savingNote || !noteText.trim()}
                onClick={() => void handleAddNote()}
              >
                {savingNote ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  'Add note'
                )}
              </Button>
            </div>
          )}
        </div>
      )}

      {!isConnected && (
        <div className="border-border bg-muted/60 text-muted-foreground border-b px-4 py-2 text-xs">
          LinkedIn page is disconnected. Reconnect in Settings to reply.
        </div>
      )}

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
                <div className="ml-8 space-y-1">
                  <div className="flex items-end gap-2">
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
                      variant="outline"
                      size="icon"
                      title="Quick replies"
                      onClick={() => setQuickOpen(true)}
                    >
                      <Zap className="h-4 w-4" />
                    </Button>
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
                  {replyText.length > MAX_REPLY_CHARS && (
                    <p className="text-destructive text-[11px]">
                      {replyText.length}/{MAX_REPLY_CHARS} characters — replies
                      are limited to {MAX_REPLY_CHARS}.
                    </p>
                  )}
                </div>
              )}
            </div>
          ))
        )}
      </div>

      <LinkedInQuickReplyPicker
        open={quickOpen}
        onOpenChange={setQuickOpen}
        onPick={(qr) => setReplyText(qr.content_text ?? '')}
      />
    </div>
  );
}
