'use client';

import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { toast } from 'sonner';
import {
  AlertCircle,
  Building2,
  CheckCircle2,
  Loader2,
  LogOut,
  RefreshCw,
} from 'lucide-react';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { usePermission } from '@/hooks/use-permission';
import type { LinkedInConfigPublic } from '@/types/linkedin';

export function LinkedInConfig() {
  const searchParams = useSearchParams();
  const canManage = usePermission('linkedin.manage');
  const [config, setConfig] = useState<LinkedInConfigPublic | null>(null);
  const [loading, setLoading] = useState(true);
  const [oauthError, setOauthError] = useState<string | null>(null);
  const [disconnecting, setDisconnecting] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [selectingUrn, setSelectingUrn] = useState<string | null>(null);

  const loadConfig = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/linkedin/config');
      if (!res.ok) throw new Error('Failed to load LinkedIn configuration');
      const data = (await res.json()) as {
        config: LinkedInConfigPublic | null;
      };
      setConfig(data.config);
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'Failed to load LinkedIn settings'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  useEffect(() => {
    const connected = searchParams.get('li_connected');
    const selecting = searchParams.get('li_select');
    const liError = searchParams.get('li_error');
    if (connected === '1') {
      setOauthError(null);
      toast.success('LinkedIn Company Page connected');
      void loadConfig();
    } else if (selecting === '1') {
      setOauthError(null);
      toast.info('Choose which LinkedIn Company Page to connect');
      void loadConfig();
    } else if (liError) {
      setOauthError(liError);
      toast.error(liError);
    }
  }, [searchParams, loadConfig]);

  const handleDisconnect = async () => {
    setDisconnecting(true);
    try {
      const res = await fetch('/api/linkedin/config', { method: 'DELETE' });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error || 'Failed to disconnect LinkedIn');
      }
      toast.success('LinkedIn disconnected');
      await loadConfig();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'Failed to disconnect LinkedIn'
      );
    } finally {
      setDisconnecting(false);
    }
  };

  const handleSync = async () => {
    setSyncing(true);
    try {
      const res = await fetch('/api/linkedin/sync', { method: 'POST' });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.error || 'Failed to sync LinkedIn');
      }
      toast.success(
        `Synced ${data?.syncedPosts ?? 0} posts and ${
          data?.syncedComments ?? 0
        } new comments`
      );
      await loadConfig();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to sync LinkedIn');
    } finally {
      setSyncing(false);
    }
  };

  const handleSelectPage = async (organizationUrn: string) => {
    setSelectingUrn(organizationUrn);
    try {
      const res = await fetch('/api/linkedin/config/select-page', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ organization_urn: organizationUrn }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.error || 'Failed to select LinkedIn page');
      }
      toast.success('LinkedIn Company Page connected');
      await loadConfig();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'Failed to select LinkedIn page'
      );
    } finally {
      setSelectingUrn(null);
    }
  };

  const isConnected = config?.status === 'connected';
  const isSelecting =
    config?.status === 'selecting' &&
    Array.isArray(config.available_pages) &&
    config.available_pages.length > 0;
  const isError = config?.status === 'error';

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-foreground text-lg font-semibold">LinkedIn</h2>
        <p className="text-muted-foreground mt-1 text-sm">
          Connect one LinkedIn Company Page to sync page posts and comments,
          reply publicly, and publish text or image posts from the CRM.
        </p>
      </div>

      {oauthError && (
        <div className="border-destructive/40 bg-destructive/10 text-destructive rounded-xl border p-4 text-sm">
          <div className="flex items-start gap-2">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="min-w-0">
              <p className="font-medium">LinkedIn connection failed</p>
              <p className="mt-0.5 text-xs break-words">{oauthError}</p>
            </div>
          </div>
        </div>
      )}

      <div className="bg-card border-border rounded-xl border p-5">
        {loading ? (
          <div className="text-muted-foreground flex items-center gap-2 py-4 text-sm">
            <Loader2 className="h-4 w-4 animate-spin" />
            Loading LinkedIn connection...
          </div>
        ) : isSelecting && config ? (
          <div>
            <p className="text-foreground font-medium">
              Choose your LinkedIn Company Page
            </p>
            <p className="text-muted-foreground mt-1 text-xs">
              Your LinkedIn account manages multiple Company Pages. Select the
              one this workspace should use.
            </p>
            <ul className="mt-4 space-y-2">
              {config.available_pages.map((page) => (
                <li
                  key={page.urn}
                  className="border-border flex items-center justify-between gap-3 rounded-lg border p-3"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <Avatar className="h-10 w-10">
                      {page.logoUrl && (
                        <AvatarImage src={page.logoUrl} alt={page.name || 'LinkedIn page'} />
                      )}
                      <AvatarFallback>
                        <Building2 className="h-4 w-4" />
                      </AvatarFallback>
                    </Avatar>
                    <div className="min-w-0">
                      <p className="text-foreground truncate text-sm font-medium">
                        {page.name || page.id}
                      </p>
                      <p className="text-muted-foreground truncate text-xs">
                        {page.vanityName ? `/${page.vanityName}` : page.urn}
                      </p>
                    </div>
                  </div>
                  {canManage && (
                    <Button
                      type="button"
                      size="sm"
                      disabled={selectingUrn !== null}
                      onClick={() => void handleSelectPage(page.urn)}
                    >
                      {selectingUrn === page.urn ? (
                        <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                      ) : null}
                      Connect
                    </Button>
                  )}
                </li>
              ))}
            </ul>
            {canManage && (
              <div className="mt-4">
                <Button
                  variant="ghost"
                  size="sm"
                  type="button"
                  onClick={handleDisconnect}
                  disabled={disconnecting}
                >
                  Cancel connection
                </Button>
              </div>
            )}
          </div>
        ) : isConnected && config ? (
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-3">
              <Avatar className="h-12 w-12">
                {config.logo_url && (
                  <AvatarImage src={config.logo_url} alt={config.page_name || 'LinkedIn page'} />
                )}
                <AvatarFallback>
                  <Building2 className="h-5 w-5" />
                </AvatarFallback>
              </Avatar>
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-foreground font-medium">
                    {config.page_name || config.organization_id || config.organization_urn}
                  </span>
                  <Badge variant="secondary" className="gap-1">
                    <CheckCircle2 className="h-3 w-3 text-emerald-500" />
                    Connected
                  </Badge>
                </div>
                <p className="text-muted-foreground mt-0.5 text-xs">
                  {config.vanity_name ? `/${config.vanity_name} · ` : ''}
                  Connected as{' '}
                  {config.member_name ||
                    config.member_email ||
                    config.member_urn ||
                    'LinkedIn member'}
                  {config.token_expires_at && (
                    <>
                      {' · '}Token expires{' '}
                      {new Date(config.token_expires_at).toLocaleDateString()}
                    </>
                  )}
                </p>
                <p className="text-muted-foreground mt-0.5 text-xs">
                  {config.last_synced_at
                    ? `Last synced ${new Date(config.last_synced_at).toLocaleString()}`
                    : 'Not synced yet'}
                </p>
              </div>
            </div>

            {canManage && (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  type="button"
                  onClick={handleSync}
                  disabled={syncing}
                >
                  {syncing ? (
                    <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
                  )}
                  Sync now
                </Button>
                <a href="/api/linkedin/oauth/start">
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
        ) : isError && config ? (
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-3">
              <div className="bg-destructive/10 text-destructive flex h-11 w-11 shrink-0 items-center justify-center rounded-full">
                <AlertCircle className="h-5 w-5" />
              </div>
              <div>
                <p className="text-foreground font-medium">
                  LinkedIn connection needs attention
                </p>
                <p className="text-muted-foreground mt-1 text-xs">
                  {config.last_error ||
                    'The LinkedIn authorization expired or was revoked. Reconnect to continue.'}
                </p>
              </div>
            </div>
            {canManage && (
              <div className="flex items-center gap-2">
                <a href="/api/linkedin/oauth/start">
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
                  Disconnect
                </Button>
              </div>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-3">
              <div className="bg-muted flex h-11 w-11 items-center justify-center rounded-full">
                <Building2 className="text-muted-foreground h-5 w-5" />
              </div>
              <div>
                <p className="text-foreground font-medium">
                  No LinkedIn Company Page connected
                </p>
                <p className="text-muted-foreground text-xs">
                  Connect as a LinkedIn Page administrator. Requires the
                  Community Management API and Sign In with LinkedIn using
                  OpenID Connect.
                </p>
              </div>
            </div>
            {canManage ? (
              <a href="/api/linkedin/oauth/start">
                <Button type="button">
                  <Building2 className="mr-2 h-4 w-4" />
                  Connect LinkedIn
                </Button>
              </a>
            ) : (
              <p className="text-muted-foreground text-xs">
                Ask an organization admin to connect LinkedIn.
              </p>
            )}
          </div>
        )}
      </div>

      <div className="bg-card border-border rounded-xl border p-5">
        <h3 className="text-foreground text-sm font-medium">
          How LinkedIn sync works
        </h3>
        <ul className="text-muted-foreground mt-2 space-y-1.5 text-xs">
          <li>
            The LinkedIn Development tier disables social-action webhooks and
            limits API calls, so posts and comments sync when you click{' '}
            <span className="text-foreground">Sync now</span> (and once after
            connecting).
          </li>
          <li>
            Publishing supports text and one image per post, published
            immediately as the connected Company Page.
          </li>
          <li>
            The connection is tied to the LinkedIn member who authorized it. If
            they lose access to the Page or the token is revoked, reconnect.
          </li>
        </ul>
      </div>
    </div>
  );
}
