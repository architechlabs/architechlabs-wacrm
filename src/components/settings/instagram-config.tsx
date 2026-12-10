'use client';

import { useEffect, useState, useCallback } from 'react';
import { useSearchParams } from 'next/navigation';
import { toast } from 'sonner';
import {
  Camera,
  CheckCircle2,
  Copy,
  Loader2,
  LogOut,
  RefreshCw,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { usePermission } from '@/hooks/use-permission';
import type { InstagramConfigPublic } from '@/types/instagram';

export function InstagramConfig() {
  const searchParams = useSearchParams();
  const canManage = usePermission('instagram.manage');
  const [config, setConfig] = useState<InstagramConfigPublic | null>(null);
  const [loading, setLoading] = useState(true);
  const [disconnecting, setDisconnecting] = useState(false);

  const loadConfig = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/instagram/config');
      if (!res.ok) throw new Error('Failed to load Instagram configuration');
      const data = (await res.json()) as {
        config: InstagramConfigPublic | null;
      };
      setConfig(data.config);
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'Failed to load Instagram settings'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  useEffect(() => {
    const connected = searchParams.get('ig_connected');
    const igError = searchParams.get('ig_error');
    if (connected === '1') {
      toast.success('Instagram account connected');
      void loadConfig();
    } else if (igError) {
      toast.error(igError);
    }
  }, [searchParams, loadConfig]);

  const handleDisconnect = async () => {
    setDisconnecting(true);
    try {
      const res = await fetch('/api/instagram/config', { method: 'DELETE' });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error || 'Failed to disconnect Instagram');
      }
      toast.success('Instagram account disconnected');
      await loadConfig();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'Failed to disconnect Instagram'
      );
    } finally {
      setDisconnecting(false);
    }
  };

  const webhookUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/api/instagram/webhook`
      : '/api/instagram/webhook';

  const copyWebhookUrl = async () => {
    try {
      await navigator.clipboard.writeText(webhookUrl);
      toast.success('Webhook URL copied');
    } catch {
      toast.error('Failed to copy webhook URL');
    }
  };

  const isConnected = config?.status === 'connected';

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-foreground text-lg font-semibold">
          Instagram Messaging
        </h2>
        <p className="text-muted-foreground mt-1 text-sm">
          Connect your Instagram Business or Creator account via Instagram Login
          to receive and reply to Direct Messages in the Instagram Inbox.
        </p>
      </div>

      <div className="bg-card border-border rounded-xl border p-5">
        {loading ? (
          <div className="text-muted-foreground flex items-center gap-2 py-4 text-sm">
            <Loader2 className="h-4 w-4 animate-spin" />
            Loading Instagram connection...
          </div>
        ) : isConnected && config ? (
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-3">
              <Avatar className="h-12 w-12">
                {config.profile_picture_url && (
                  <AvatarImage
                    src={config.profile_picture_url}
                    alt={config.username || 'Instagram'}
                  />
                )}
                <AvatarFallback>
                  <Camera className="h-5 w-5" />
                </AvatarFallback>
              </Avatar>
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-foreground font-medium">
                    {config.username
                      ? `@${config.username}`
                      : config.name || config.ig_user_id}
                  </span>
                  <Badge variant="secondary" className="gap-1">
                    <CheckCircle2 className="h-3 w-3 text-emerald-500" />
                    Connected
                  </Badge>
                </div>
                <p className="text-muted-foreground mt-0.5 text-xs">
                  IG User ID: {config.ig_user_id}
                  {config.token_expires_at && (
                    <>
                      {' · '}Token expires{' '}
                      {new Date(config.token_expires_at).toLocaleDateString()}
                    </>
                  )}
                </p>
              </div>
            </div>

            {canManage && (
              <div className="flex items-center gap-2">
                <a href="/api/instagram/oauth/start">
                  <Button variant="outline" size="sm" type="button">
                    <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
                    Reconnect
                  </Button>
                </a>
                <Button
                  variant="destructive"
                  size="sm"
                  onClick={handleDisconnect}
                  disabled={disconnecting}
                >
                  {disconnecting ? (
                    <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <LogOut className="mr-1.5 h-3.5 w-3.5" />
                  )}
                  Disconnect
                </Button>
              </div>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-3">
              <div className="bg-muted flex h-11 w-11 items-center justify-center rounded-full">
                <Camera className="text-muted-foreground h-5 w-5" />
              </div>
              <div>
                <p className="text-foreground font-medium">
                  No Instagram account connected
                </p>
                <p className="text-muted-foreground text-xs">
                  Requires an Instagram Business or Creator account with
                  messaging access enabled.
                </p>
              </div>
            </div>
            {canManage && (
              <a href="/api/instagram/oauth/start">
                <Button type="button">
                  <Camera className="mr-2 h-4 w-4" />
                  Connect Instagram
                </Button>
              </a>
            )}
          </div>
        )}
      </div>

      <div className="bg-card border-border rounded-xl border p-5">
        <h3 className="text-foreground text-sm font-medium">
          Meta Webhook Endpoint
        </h3>
        <p className="text-muted-foreground mt-1 text-xs">
          Configure this callback URL in your Meta App under Instagram &rarr;
          API setup with Instagram login &rarr; Webhooks (subscribe to the{' '}
          <code className="text-foreground">messages</code> field).
        </p>
        <div className="mt-3 flex items-center gap-2">
          <code className="bg-muted text-foreground flex-1 truncate rounded-md px-3 py-2 text-xs">
            {webhookUrl}
          </code>
          <Button variant="outline" size="sm" onClick={copyWebhookUrl}>
            <Copy className="mr-1.5 h-3.5 w-3.5" />
            Copy
          </Button>
        </div>
      </div>
    </div>
  );
}
