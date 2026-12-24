'use client';

import { useMemo, useState } from 'react';
import { FileText, ImageIcon, Search, UserCheck } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { LinkedInMember, LinkedInPost } from '@/types/linkedin';

type PostFilter = 'all' | 'unassigned' | 'mine' | 'unread';

interface LinkedInPostListProps {
  posts: LinkedInPost[];
  activeId: string | null;
  onSelect: (post: LinkedInPost) => void;
  loading?: boolean;
  members?: LinkedInMember[];
  currentUserId?: string | null;
  canManageInbox?: boolean;
  selectedIds?: Set<string>;
  onToggleSelect?: (postId: string) => void;
  onClearSelection?: () => void;
  onBulkMarkRead?: () => void;
  onBulkAssign?: (userId: string | null) => void;
  bulkBusy?: boolean;
}

function formatRelativeTime(iso: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  const diffMs = Date.now() - date.getTime();
  const diffMin = Math.floor(diffMs / 60_000);
  if (diffMin < 1) return 'now';
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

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

export function LinkedInPostList({
  posts,
  activeId,
  onSelect,
  loading = false,
  members = [],
  currentUserId = null,
  canManageInbox = false,
  selectedIds = new Set<string>(),
  onToggleSelect,
  onClearSelection,
  onBulkMarkRead,
  onBulkAssign,
  bulkBusy = false,
}: LinkedInPostListProps) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<PostFilter>('all');

  const memberById = useMemo(
    () => new Map(members.map((member) => [member.user_id, member])),
    [members]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return posts.filter((post) => {
      if (filter === 'unassigned' && post.assigned_to_user_id) return false;
      if (
        filter === 'mine' &&
        (!currentUserId || post.assigned_to_user_id !== currentUserId)
      ) {
        return false;
      }
      if (filter === 'unread' && post.unread_count <= 0) return false;
      if (!q) return true;
      const commentary = post.commentary?.toLowerCase() ?? '';
      const preview = post.last_comment_preview?.toLowerCase() ?? '';
      return commentary.includes(q) || preview.includes(q);
    });
  }, [posts, search, filter, currentUserId]);

  const selectedCount = selectedIds.size;

  return (
    <div className="flex h-full w-full flex-col">
      <div className="border-border space-y-2 border-b p-3">
        <div className="relative">
          <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search posts or comments..."
            className="h-8 pl-8 text-xs"
          />
        </div>
        <div className="flex flex-wrap gap-1">
          {(
            [
              ['all', 'All'],
              ['unassigned', 'Unassigned'],
              ['mine', 'Mine'],
              ['unread', 'Unread'],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              onClick={() => setFilter(value)}
              className={cn(
                'rounded-md px-2 py-1 text-[11px] font-medium transition-colors',
                filter === value
                  ? 'bg-primary/10 text-primary'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground'
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {canManageInbox && selectedCount > 0 && (
        <div className="border-border bg-muted/40 flex flex-wrap items-center gap-2 border-b px-3 py-2 text-xs">
          <span className="text-foreground font-medium">
            {selectedCount} selected
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 px-2 text-[11px]"
            disabled={bulkBusy}
            onClick={onBulkMarkRead}
          >
            Mark read
          </Button>
          <select
            aria-label="Assign selected posts"
            value=""
            disabled={bulkBusy}
            onChange={(e) => {
              const value = e.target.value;
              if (!value) return;
              onBulkAssign?.(value === '__unassigned__' ? null : value);
            }}
            className="border-input bg-background text-foreground h-7 max-w-[130px] rounded-md border px-2 text-[11px]"
          >
            <option value="">Assign to...</option>
            {members.map((member) => (
              <option key={member.user_id} value={member.user_id}>
                {member.full_name || 'Member'}
              </option>
            ))}
            <option value="__unassigned__">Unassign</option>
          </select>
          <button
            type="button"
            onClick={onClearSelection}
            className="text-muted-foreground hover:text-foreground ml-auto text-[11px]"
          >
            Clear
          </button>
        </div>
      )}

      <div className="flex-1 overflow-y-auto">
        {loading ? (
          <div className="text-muted-foreground p-6 text-center text-xs">
            Loading posts...
          </div>
        ) : filtered.length === 0 ? (
          <div className="text-muted-foreground p-6 text-center text-xs">
            {posts.length === 0
              ? 'No LinkedIn posts yet. Click Sync to load your page posts and comments.'
              : 'No posts match this filter.'}
          </div>
        ) : (
          <ul className="divide-border divide-y">
            {filtered.map((post) => {
              const isSelected = post.id === activeId;
              const isChecked = selectedIds.has(post.id);
              const commentaryPreview = post.commentary?.trim()
                ? post.commentary.trim().slice(0, 90)
                : contentLabel(post.content_type);
              const showThumb =
                post.content_type === 'image' && Boolean(post.media_url);
              const assignee = post.assigned_to_user_id
                ? memberById.get(post.assigned_to_user_id)
                : null;

              return (
                <li key={post.id}>
                  <div
                    className={cn(
                      'hover:bg-muted/60 flex items-start gap-2 px-3 py-3 transition-colors',
                      isSelected && 'bg-muted'
                    )}
                  >
                    {canManageInbox && (
                      <input
                        type="checkbox"
                        aria-label="Select post"
                        checked={isChecked}
                        onChange={() => onToggleSelect?.(post.id)}
                        className="mt-1 h-3.5 w-3.5 shrink-0 cursor-pointer"
                      />
                    )}
                    <button
                      type="button"
                      onClick={() => onSelect(post)}
                      className="flex min-w-0 flex-1 items-start gap-3 text-left"
                    >
                      {showThumb ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={post.media_url ?? ''}
                          alt="Post thumbnail"
                          className="h-10 w-10 shrink-0 rounded-md object-cover"
                        />
                      ) : (
                        <div className="bg-muted flex h-10 w-10 shrink-0 items-center justify-center rounded-md">
                          {post.content_type === 'image' ? (
                            <ImageIcon className="text-muted-foreground h-4 w-4" />
                          ) : (
                            <FileText className="text-muted-foreground h-4 w-4" />
                          )}
                        </div>
                      )}

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-foreground truncate text-sm font-medium">
                            {commentaryPreview}
                          </span>
                          <span className="text-muted-foreground shrink-0 text-[11px]">
                            {formatRelativeTime(
                              post.last_comment_at ?? post.published_at
                            )}
                          </span>
                        </div>
                        <p className="text-muted-foreground truncate text-[11px]">
                          {contentLabel(post.content_type)}
                        </p>
                        {assignee && (
                          <p className="text-primary mt-0.5 flex items-center gap-1 truncate text-[11px]">
                            <UserCheck className="h-3 w-3 shrink-0" />
                            {assignee.full_name || 'Assigned'}
                          </p>
                        )}
                        <div className="mt-0.5 flex items-center justify-between gap-2">
                          <p className="text-muted-foreground truncate text-xs">
                            {post.last_comment_preview || 'No comments yet'}
                          </p>
                          {post.unread_count > 0 && (
                            <span className="bg-primary text-primary-foreground flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1.5 text-[10px] font-semibold">
                              {post.unread_count}
                            </span>
                          )}
                        </div>
                      </div>
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
