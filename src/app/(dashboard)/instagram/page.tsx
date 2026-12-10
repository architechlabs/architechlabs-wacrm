'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Camera, Loader2, MessageSquare } from 'lucide-react';
import { toast } from 'sonner';
import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/hooks/use-auth';
import { usePermission } from '@/hooks/use-permission';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { InstagramConversationList } from '@/components/instagram/instagram-conversation-list';
import { InstagramMessageThread } from '@/components/instagram/instagram-message-thread';
import type {
  InstagramConfigPublic,
  InstagramConversation,
  InstagramMessage,
} from '@/types/instagram';

export default function InstagramInboxPage() {
  const { accountId, profileLoading } = useAuth();
  const canViewInstagram = usePermission('instagram.view');
  const canSend = usePermission('instagram.send');

  const [config, setConfig] = useState<InstagramConfigPublic | null>(null);
  const [configLoading, setConfigLoading] = useState(true);
  const [conversations, setConversations] = useState<InstagramConversation[]>(
    []
  );
  const [conversationsLoading, setConversationsLoading] = useState(true);
  const [activeConversation, setActiveConversation] =
    useState<InstagramConversation | null>(null);
  const [messages, setMessages] = useState<InstagramMessage[]>([]);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);

  const loadConfig = useCallback(async () => {
    setConfigLoading(true);
    try {
      const res = await fetch('/api/instagram/config');
      if (res.ok) {
        const data = (await res.json()) as {
          config: InstagramConfigPublic | null;
        };
        setConfig(data.config);
      }
    } finally {
      setConfigLoading(false);
    }
  }, []);

  const loadConversations = useCallback(async () => {
    if (!accountId) return;
    setConversationsLoading(true);
    try {
      const supabase = createClient();
      const { data, error } = await supabase
        .from('instagram_conversations')
        .select('*, contact:instagram_contacts(*)')
        .eq('account_id', accountId)
        .order('last_message_at', { ascending: false, nullsFirst: false })
        .limit(100);

      if (error) throw error;
      setConversations((data ?? []) as InstagramConversation[]);
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'Failed to load conversations'
      );
    } finally {
      setConversationsLoading(false);
    }
  }, [accountId]);

  const loadMessages = useCallback(
    async (conversationId: string) => {
      if (!accountId) return;
      setMessagesLoading(true);
      try {
        const supabase = createClient();
        const { data, error } = await supabase
          .from('instagram_messages')
          .select('*')
          .eq('account_id', accountId)
          .eq('conversation_id', conversationId)
          .order('created_at', { ascending: true })
          .limit(200);

        if (error) throw error;
        setMessages((data ?? []) as InstagramMessage[]);
      } catch (err) {
        toast.error(
          err instanceof Error ? err.message : 'Failed to load messages'
        );
      } finally {
        setMessagesLoading(false);
      }
    },
    [accountId]
  );

  useEffect(() => {
    if (!profileLoading && canViewInstagram) {
      void loadConfig();
    } else if (!profileLoading) {
      setConfigLoading(false);
    }
  }, [profileLoading, canViewInstagram, loadConfig]);

  useEffect(() => {
    if (!profileLoading && accountId && canViewInstagram) {
      void loadConversations();
    }
  }, [profileLoading, accountId, canViewInstagram, loadConversations]);

  // Realtime updates for conversations and messages
  useEffect(() => {
    if (!accountId) return;
    const supabase = createClient();
    const channel = supabase
      .channel(`instagram-inbox:${accountId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'instagram_conversations',
          filter: `account_id=eq.${accountId}`,
        },
        () => {
          void loadConversations();
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'instagram_messages',
          filter: `account_id=eq.${accountId}`,
        },
        (payload) => {
          const incoming = payload.new as InstagramMessage;
          if (activeConversation && incoming.conversation_id === activeConversation.id) {
            setMessages((prev) =>
              prev.some((m) => m.id === incoming.id) ? prev : [...prev, incoming]
            );
          }
        }
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [accountId, activeConversation, loadConversations]);

  const handleSelectConversation = async (conv: InstagramConversation) => {
    setActiveConversation(conv);
    void loadMessages(conv.id);

    if (conv.unread_count > 0) {
      const supabase = createClient();
      await supabase
        .from('instagram_conversations')
        .update({ unread_count: 0 })
        .eq('id', conv.id);
      setConversations((prev) =>
        prev.map((c) => (c.id === conv.id ? { ...c, unread_count: 0 } : c))
      );
    }
  };

  const handleToggleStatus = async (conv: InstagramConversation) => {
    const nextStatus = conv.status === 'open' ? 'closed' : 'open';
    const supabase = createClient();
    const { error } = await supabase
      .from('instagram_conversations')
      .update({ status: nextStatus, updated_at: new Date().toISOString() })
      .eq('id', conv.id);

    if (error) {
      toast.error('Failed to update conversation status');
      return;
    }

    setConversations((prev) =>
      prev.map((c) => (c.id === conv.id ? { ...c, status: nextStatus } : c))
    );
    setActiveConversation((prev) =>
      prev && prev.id === conv.id ? { ...prev, status: nextStatus } : prev
    );
  };

  const handleSync = async () => {
    setSyncing(true);
    try {
      const res = await fetch('/api/instagram/sync', { method: 'POST' });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.error || 'Failed to sync Instagram chats');
      }
      toast.success(
        `Synced ${data.syncedConversations ?? 0} conversations (${data.syncedMessages ?? 0} new messages)`
      );
      await loadConversations();
      if (activeConversation) {
        await loadMessages(activeConversation.id);
      }
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'Failed to sync Instagram chats'
      );
    } finally {
      setSyncing(false);
    }
  };

  const handleMessageSent = (msg: InstagramMessage) => {
    setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]));
    void loadConversations();
  };

  if (profileLoading || configLoading) {
    return (
      <div className="text-muted-foreground flex h-[calc(100vh-4rem)] items-center justify-center gap-2 text-sm">
        <Loader2 className="h-4 w-4 animate-spin" />
        Loading Instagram Inbox...
      </div>
    );
  }

  if (!canViewInstagram) {
    return (
      <div className="flex h-[calc(100vh-4rem)] flex-col items-center justify-center p-6 text-center">
        <div className="bg-muted mb-4 flex h-14 w-14 items-center justify-center rounded-full">
          <Camera className="text-muted-foreground h-7 w-7" />
        </div>
        <h1 className="text-foreground text-lg font-semibold">
          Permission required
        </h1>
        <p className="text-muted-foreground mt-1 max-w-md text-sm">
          Ask an organization admin to grant you the View Instagram Inbox
          permission.
        </p>
      </div>
    );
  }

  const isConnected = config?.status === 'connected';

  if (!config && conversations.length === 0) {
    return (
      <div className="flex h-[calc(100vh-4rem)] flex-col items-center justify-center p-6 text-center">
        <div className="bg-muted mb-4 flex h-14 w-14 items-center justify-center rounded-full">
          <Camera className="h-7 w-7 text-pink-500" />
        </div>
        <h1 className="text-foreground text-lg font-semibold">
          Connect Instagram Messaging
        </h1>
        <p className="text-muted-foreground mt-1 max-w-md text-sm">
          Link your Instagram Business or Creator account in Settings to receive
          and reply to Instagram DMs directly from your CRM.
        </p>
        <Link href="/settings?tab=instagram" className="mt-5">
          <Button type="button">Go to Instagram Settings</Button>
        </Link>
      </div>
    );
  }

  return (
    <div className="flex h-[calc(100vh-4rem)] overflow-hidden">
      <div
        className={cn(
          'h-full w-full md:w-auto',
          activeConversation ? 'hidden md:block' : 'block'
        )}
      >
        <InstagramConversationList
          conversations={conversations}
          activeId={activeConversation?.id ?? null}
          onSelect={handleSelectConversation}
          onSync={isConnected ? handleSync : undefined}
          syncing={syncing}
          loading={conversationsLoading}
        />
      </div>

      <div
        className={cn(
          'h-full flex-1',
          activeConversation ? 'flex' : 'hidden md:flex'
        )}
      >
        {activeConversation && accountId ? (
          <InstagramMessageThread
            conversation={activeConversation}
            messages={messages}
            accountId={accountId}
            canSend={canSend}
            isConnected={isConnected}
            loading={messagesLoading}
            onBack={() => setActiveConversation(null)}
            onToggleStatus={handleToggleStatus}
            onMessageSent={handleMessageSent}
          />
        ) : (
          <div className="text-muted-foreground flex flex-1 flex-col items-center justify-center gap-2 text-sm">
            <MessageSquare className="h-8 w-8 opacity-40" />
            <p>Select an Instagram conversation to view messages</p>
          </div>
        )}
      </div>
    </div>
  );
}
