'use client';

import { useMemo, useState } from 'react';
import { ImageIcon, Search } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import type { InstagramMediaThread } from '@/types/instagram';

interface InstagramPostListProps {
  posts: InstagramMediaThread[];
  activeId: string | null;
  onSelect: (post: InstagramMediaThread) => void;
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

function mediaTypeLabel(productType: string | null): string {
  switch ((productType ?? '').toUpperCase()) {
    case 'REELS':
      return 'Reel';
    case 'STORY':
      return 'Story';
    case 'AD':
      return 'Ad';
    default:
      return 'Post';
  }
}

export function InstagramPostList({
  posts,
  activeId,
  onSelect,
  loading = false,
}: InstagramPostListProps) {
  const [search, setSearch] = useState('');

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return posts;
    return posts.filter((post) => {
      const caption = post.caption?.toLowerCase() ?? '';
      const preview = post.last_comment_preview?.toLowerCase() ?? '';
      return caption.includes(q) || preview.includes(q);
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
            Loading comments...
          </div>
        ) : filtered.length === 0 ? (
          <div className="text-muted-foreground p-6 text-center text-xs">
            No post comments yet. Comments on your posts will appear here.
          </div>
        ) : (
          <ul className="divide-border divide-y">
            {filtered.map((post) => {
              const thumb = post.thumbnail_url ?? post.media_url;
              const isSelected = post.id === activeId;
              const captionPreview = post.caption?.trim()
                ? post.caption.trim().slice(0, 80)
                : mediaTypeLabel(post.media_product_type);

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
                    {thumb ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={thumb}
                        alt="Post thumbnail"
                        className="h-10 w-10 shrink-0 rounded-md object-cover"
                      />
                    ) : (
                      <div className="bg-muted flex h-10 w-10 shrink-0 items-center justify-center rounded-md">
                        <ImageIcon className="text-muted-foreground h-4 w-4" />
                      </div>
                    )}

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-foreground truncate text-sm font-medium">
                          {captionPreview}
                        </span>
                        <span className="text-muted-foreground shrink-0 text-[11px]">
                          {formatRelativeTime(post.last_comment_at)}
                        </span>
                      </div>
                      <p className="text-muted-foreground truncate text-[11px]">
                        {mediaTypeLabel(post.media_product_type)}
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
