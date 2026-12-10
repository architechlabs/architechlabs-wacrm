'use client';

import { useMemo, useState } from 'react';
import { Camera, RefreshCw, Search } from 'lucide-react';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import type {
  InstagramConversation,
  InstagramConversationStatus,
} from '@/types/instagram';

interface InstagramConversationListProps {
  conversations: InstagramConversation[];
  activeId: string | null;
  onSelect: (conversation: InstagramConversation) => void;
  onSync?: () => void;
  syncing?: boolean;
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

export function InstagramConversationList({
  conversations,
  activeId,
  onSelect,
  onSync,
  syncing = false,
  loading = false,
}: InstagramConversationListProps) {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<
    'all' | InstagramConversationStatus
  >('open');

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return conversations.filter((conv) => {
      if (statusFilter !== 'all' && conv.status !== statusFilter) return false;
      if (!q) return true;
      const name = conv.contact?.name?.toLowerCase() ?? '';
      const username = conv.contact?.username?.toLowerCase() ?? '';
      const preview = conv.last_message_preview?.toLowerCase() ?? '';
      return name.includes(q) || username.includes(q) || preview.includes(q);
    });
  }, [conversations, search, statusFilter]);

  return (
    <div className="border-border bg-card flex h-full w-full flex-col border-r md:w-80 lg:w-96">
      <div className="border-border space-y-3 border-b p-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Camera className="h-4 w-4 text-pink-500" />
            <h2 className="text-foreground text-sm font-semibold">
              Instagram Inbox
            </h2>
            {onSync && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-7 w-7"
                onClick={onSync}
                disabled={syncing}
                title="Sync existing Instagram chats"
              >
                <RefreshCw
                  className={cn('h-3.5 w-3.5', syncing && 'animate-spin')}
                />
              </Button>
            )}
          </div>
          <div className="bg-muted flex rounded-md p-0.5 text-xs">
            {(['open', 'closed', 'all'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setStatusFilter(tab)}
                className={cn(
                  'rounded px-2 py-1 capitalize transition-colors',
                  statusFilter === tab
                    ? 'bg-background text-foreground font-medium shadow-xs'
                    : 'text-muted-foreground hover:text-foreground'
                )}
              >
                {tab}
              </button>
            ))}
          </div>
        </div>

        <div className="relative">
          <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search @username or message..."
            className="h-8 pl-8 text-xs"
          />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto">
        {loading ? (
          <div className="text-muted-foreground p-6 text-center text-xs">
            Loading conversations...
          </div>
        ) : filtered.length === 0 ? (
          <div className="text-muted-foreground p-6 text-center text-xs">
            No Instagram conversations found.
          </div>
        ) : (
          <ul className="divide-border divide-y">
            {filtered.map((conv) => {
              const displayName =
                conv.contact?.name ||
                (conv.contact?.username
                  ? `@${conv.contact.username}`
                  : conv.contact?.igsid || 'Instagram User');
              const handle = conv.contact?.username
                ? `@${conv.contact.username}`
                : null;
              const isSelected = conv.id === activeId;

              return (
                <li key={conv.id}>
                  <button
                    type="button"
                    onClick={() => onSelect(conv)}
                    className={cn(
                      'hover:bg-muted/60 flex w-full items-start gap-3 px-3 py-3 text-left transition-colors',
                      isSelected && 'bg-muted'
                    )}
                  >
                    <Avatar className="h-10 w-10 shrink-0">
                      {conv.contact?.profile_picture_url && (
                        <AvatarImage
                          src={conv.contact.profile_picture_url}
                          alt={displayName}
                        />
                      )}
                      <AvatarFallback className="text-xs">
                        {displayName.slice(0, 2).toUpperCase()}
                      </AvatarFallback>
                    </Avatar>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-foreground truncate text-sm font-medium">
                          {displayName}
                        </span>
                        <span className="text-muted-foreground shrink-0 text-[11px]">
                          {formatRelativeTime(conv.last_message_at)}
                        </span>
                      </div>
                      {handle && conv.contact?.name && (
                        <p className="text-muted-foreground truncate text-[11px]">
                          {handle}
                        </p>
                      )}
                      <div className="mt-0.5 flex items-center justify-between gap-2">
                        <p className="text-muted-foreground truncate text-xs">
                          {conv.last_message_preview || 'No messages yet'}
                        </p>
                        {conv.unread_count > 0 && (
                          <span className="bg-primary text-primary-foreground flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1.5 text-[10px] font-semibold">
                            {conv.unread_count}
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
