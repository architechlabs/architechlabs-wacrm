'use client';

import { useMemo, useState } from 'react';
import { FileText, ImageIcon, Search } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import type { LinkedInPost } from '@/types/linkedin';

interface LinkedInPostListProps {
  posts: LinkedInPost[];
  activeId: string | null;
  onSelect: (post: LinkedInPost) => void;
  loading?: boolean;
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
}: LinkedInPostListProps) {
  const [search, setSearch] = useState('');

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return posts;
    return posts.filter((post) => {
      const commentary = post.commentary?.toLowerCase() ?? '';
      const preview = post.last_comment_preview?.toLowerCase() ?? '';
      return commentary.includes(q) || preview.includes(q);
    });
  }, [posts, search]);

  return (
    <div className="flex h-full w-full flex-col">
      <div className="border-border border-b p-3">
        <div className="relative">
          <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search posts or comments..."
            className="h-8 pl-8 text-xs"
          />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto">
        {loading ? (
          <div className="text-muted-foreground p-6 text-center text-xs">
            Loading posts...
          </div>
        ) : filtered.length === 0 ? (
          <div className="text-muted-foreground p-6 text-center text-xs">
            No LinkedIn posts yet. Click Sync to load your page posts and
            comments.
          </div>
        ) : (
          <ul className="divide-border divide-y">
            {filtered.map((post) => {
              const isSelected = post.id === activeId;
              const commentaryPreview = post.commentary?.trim()
                ? post.commentary.trim().slice(0, 90)
                : contentLabel(post.content_type);
              const showThumb =
                post.content_type === 'image' && Boolean(post.media_url);

              return (
                <li key={post.id}>
                  <button
                    type="button"
                    onClick={() => onSelect(post)}
                    className={cn(
                      'hover:bg-muted/60 flex w-full items-start gap-3 px-3 py-3 text-left transition-colors',
                      isSelected && 'bg-muted'
                    )}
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
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
