'use client';

import { useEffect, useRef } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  Clock,
  RotateCcw,
} from 'lucide-react';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { isWithin24HourWindow } from '@/lib/instagram/api';
import { InstagramMessageComposer } from './instagram-message-composer';
import type {
  InstagramConversation,
  InstagramMessage,
} from '@/types/instagram';

interface InstagramMessageThreadProps {
  conversation: InstagramConversation;
  messages: InstagramMessage[];
  accountId: string;
  canSend: boolean;
  isConnected: boolean;
  loading?: boolean;
  onBack?: () => void;
  onToggleStatus: (conversation: InstagramConversation) => void;
  onMessageSent: (message: InstagramMessage) => void;
}

export function InstagramMessageThread({
  conversation,
  messages,
  accountId,
  canSend,
  isConnected,
  loading = false,
  onBack,
  onToggleStatus,
  onMessageSent,
}: InstagramMessageThreadProps) {
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, conversation.id]);

  const displayName =
    conversation.contact?.name ||
    (conversation.contact?.username
      ? `@${conversation.contact.username}`
      : conversation.contact?.igsid || 'Instagram User');
  const handle = conversation.contact?.username
    ? `@${conversation.contact.username}`
    : null;

  const windowOpen = isWithin24HourWindow(conversation.last_inbound_at);
  const composerDisabled = !canSend || !isConnected || !windowOpen;
  const disabledReason = !isConnected
    ? 'Instagram account is disconnected. Reconnect in Settings to reply.'
    : !canSend
      ? 'You do not have permission to send messages.'
      : !windowOpen
        ? 'The 24-hour Instagram reply window has expired. Waiting for the customer to message again.'
        : undefined;

  return (
    <div className="bg-background flex h-full flex-1 flex-col">
      {/* Header */}
      <div className="border-border bg-card flex items-center justify-between border-b px-4 py-3">
        <div className="flex min-w-0 items-center gap-3">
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
          <Avatar className="h-9 w-9 shrink-0">
            {conversation.contact?.profile_picture_url && (
              <AvatarImage
                src={conversation.contact.profile_picture_url}
                alt={displayName}
              />
            )}
            <AvatarFallback className="text-xs">
              {displayName.slice(0, 2).toUpperCase()}
            </AvatarFallback>
          </Avatar>
          <div className="min-w-0">
            <p className="text-foreground truncate text-sm font-semibold">
              {displayName}
            </p>
            {handle && (
              <p className="text-muted-foreground truncate text-xs">{handle}</p>
            )}
          </div>
        </div>

        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => onToggleStatus(conversation)}
        >
          {conversation.status === 'open' ? (
            <>
              <CheckCircle2 className="mr-1.5 h-3.5 w-3.5" />
              Close
            </>
          ) : (
            <>
              <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
              Reopen
            </>
          )}
        </Button>
      </div>

      {/* 24h window indicator */}
      {!windowOpen && (
        <div className="border-border bg-muted/60 text-muted-foreground flex items-center gap-2 border-b px-4 py-2 text-xs">
          <Clock className="h-3.5 w-3.5 shrink-0" />
          <span>
            24-hour messaging window expired. You can reply once this user sends
            another DM.
          </span>
        </div>
      )}

      {/* Messages */}
      <div className="flex-1 space-y-3 overflow-y-auto p-4">
        {loading ? (
          <div className="text-muted-foreground py-8 text-center text-xs">
            Loading messages...
          </div>
        ) : messages.length === 0 ? (
          <div className="text-muted-foreground py-8 text-center text-xs">
            No messages in this conversation yet.
          </div>
        ) : (
          messages.map((msg) => {
            const isOutbound = msg.direction === 'outbound';
            return (
              <div
                key={msg.id}
                className={cn(
                  'flex',
                  isOutbound ? 'justify-end' : 'justify-start'
                )}
              >
                <div
                  className={cn(
                    'max-w-[75%] rounded-2xl px-3.5 py-2 text-sm shadow-xs',
                    isOutbound
                      ? 'bg-primary text-primary-foreground rounded-br-sm'
                      : 'bg-muted text-foreground rounded-bl-sm'
                  )}
                >
                  {msg.content_type === 'image' && msg.media_url && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={msg.media_url}
                      alt="Instagram attachment"
                      className="mb-1.5 max-h-64 rounded-lg object-cover"
                    />
                  )}
                  {msg.content_type === 'video' && msg.media_url && (
                    <video
                      src={msg.media_url}
                      controls
                      className="mb-1.5 max-h-64 rounded-lg"
                    />
                  )}
                  {msg.content_type === 'audio' && msg.media_url && (
                    <audio src={msg.media_url} controls className="mb-1.5" />
                  )}
                  {msg.content_type === 'file' && msg.media_url && (
                    <a
                      href={msg.media_url}
                      target="_blank"
                      rel="noreferrer"
                      className="underline"
                    >
                      View attachment
                    </a>
                  )}
                  {msg.content_text && (
                    <p className="break-words whitespace-pre-wrap">
                      {msg.content_text}
                    </p>
                  )}
                  {msg.content_type === 'unsupported' && !msg.content_text && (
                    <p className="italic opacity-80">Unsupported message</p>
                  )}
                  <p
                    className={cn(
                      'mt-1 text-right text-[10px]',
                      isOutbound
                        ? 'text-primary-foreground/70'
                        : 'text-muted-foreground'
                    )}
                  >
                    {new Date(msg.created_at).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </p>
                </div>
              </div>
            );
          })
        )}
        <div ref={bottomRef} />
      </div>

      <InstagramMessageComposer
        conversationId={conversation.id}
        accountId={accountId}
        disabled={composerDisabled}
        disabledReason={disabledReason}
        onMessageSent={onMessageSent}
      />
    </div>
  );
}
