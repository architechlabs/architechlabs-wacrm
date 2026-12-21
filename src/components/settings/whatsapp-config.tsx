'use client';

import { useEffect, useRef, useState, useCallback } from 'react';
import { toast } from 'sonner';
import {
  Eye,
  EyeOff,
  Copy,
  CheckCircle2,
  XCircle,
  Loader2,
  ExternalLink,
  Zap,
  AlertTriangle,
  RotateCcw,
} from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/hooks/use-auth';
import { usePermission } from '@/hooks/use-permission';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Switch } from '@/components/ui/switch';
import { SettingsPanelHead } from './settings-panel-head';
import {
  Accordion,
  AccordionItem,
  AccordionTrigger,
  AccordionContent,
} from '@/components/ui/accordion';
import { readWhatsAppNumbers, type SavedWhatsAppConfig } from '@/lib/settings/read-whatsapp-config';
import { readWithTimeout } from '@/lib/http/read-with-timeout';

const MASKED_TOKEN = '••••••••••••••••';

declare global {
  interface Window {
    FB?: {
      init: (options: Record<string, unknown>) => void;
      login: (
        callback: (response: { authResponse?: { code?: string } }) => void,
        options: Record<string, unknown>,
      ) => void;
    };
    fbAsyncInit?: () => void;
  }
}

function loadFacebookSdk(appId: string) {
  return new Promise<void>((resolve, reject) => {
    const finish = () => {
      window.FB?.init({
        appId,
        cookie: true,
        xfbml: false,
        version: process.env.NEXT_PUBLIC_META_GRAPH_API_VERSION || 'v21.0',
      });
      resolve();
    };
    if (window.FB) {
      finish();
      return;
    }
    window.fbAsyncInit = finish;
    const existing = document.getElementById('facebook-jssdk');
    if (existing) return;
    const script = document.createElement('script');
    script.id = 'facebook-jssdk';
    script.async = true;
    script.src = 'https://connect.facebook.net/en_US/sdk.js';
    script.onerror = () => reject(new Error('Could not load the Facebook SDK'));
    document.body.appendChild(script);
  });
}

type ConnectionStatus = 'connected' | 'saved' | 'disconnected' | 'unknown';
type ResetReason = 'token_corrupted' | 'meta_api_error' | null;

export function WhatsAppConfig() {
  const t = useTranslations('Settings.whatsapp');
  const supabase = createClient();
  // After multi-user, whatsapp_config is one-row-per-account, not
  // one-row-per-user. We pull `accountId` straight off the auth
  // context and key every read off it — so a teammate who just
  // joined an account sees the inviter's saved config without
  // having to re-enter anything.
  const {
    user,
    accountId,
    loading: authLoading,
    profileLoading,
  } = useAuth();
  const canManageWhatsapp = usePermission('whatsapp.manage');

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [showToken, setShowToken] = useState(false);
  const [config, setConfig] = useState<SavedWhatsAppConfig | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [configAccountId, setConfigAccountId] = useState<string | null>(null);
  const configReadRef = useRef<AbortController | null>(null);
  const editingIdRef = useRef<string | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('unknown');
  const [resetReason, setResetReason] = useState<ResetReason>(null);
  const [statusMessage, setStatusMessage] = useState<string>('');
  // Guards against re-hydrating the form when the load effect below
  // re-runs for reasons unrelated to actually switching accounts —
  // e.g. Supabase's onAuthStateChange fires a token refresh (new
  // `user` object, profileLoading flips true/false) when the browser
  // tab regains focus. Without this, that churn calls fetchConfig()
  // again and overwrites whatever the user typed but hadn't saved yet.
  const loadedAccountIdRef = useRef<string | null>(null);

  const [numbers, setNumbers] = useState<SavedWhatsAppConfig[]>([]);
  const [onBizApp, setOnBizApp] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [syncReport, setSyncReport] = useState<{account: string; lines: string[]} | null>(null);
  const [syncingNumbers, setSyncingNumbers] = useState(false);
  const sessionInfoRef = useRef<{ waba_id?: string; phone_number_id?: string } | null>(null);
  const [phoneNumberId, setPhoneNumberId] = useState('');
  const [wabaId, setWabaId] = useState('');
  const [accessToken, setAccessToken] = useState('');
  const [verifyToken, setVerifyToken] = useState('');
  const [pin, setPin] = useState('');
  const [tokenEdited, setTokenEdited] = useState(false);

  // Inbound-media mirror (issue #466). Unlike everything else on this
  // page it is NOT part of handleSave: that path insists on re-entering
  // the access token so it can re-verify with Meta, which is a silly
  // toll to pay for flipping a boolean. The switch writes straight to
  // the row instead — RLS restricts whatsapp_config writes to
  // whatsapp.manage, hence the canManageWhatsapp gate below; without it
  // a read-only user's toggle would fail only after the server round trip.
  const [mirrorMedia, setMirrorMedia] = useState(true);
  const [savingMirror, setSavingMirror] = useState(false);

  // True once /register has succeeded on Meta's side (timestamp set
  // in the row). When false, the saved config is metadata-only and
  // Meta will silently drop every inbound event — that's the
  // multi-number bug that prompted this work.
  const isRegistered = Boolean(config?.registered_at);
  const lastRegistrationError = config?.last_registration_error ?? null;

  const [verifyingRegistration, setVerifyingRegistration] = useState(false);
  type RegistrationProbe = {
    live: boolean;
    checks: Record<string, boolean | null>;
    errors?: string[];
    last_registration_error?: string | null;
    registered_at?: string | null;
    subscribed_apps_at?: string | null;
  };
  const [registrationProbe, setRegistrationProbe] =
    useState<RegistrationProbe | null>(null);

  const webhookUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/api/whatsapp/webhook`
      : '';

  const fetchConfig = useCallback(async (acctId: string) => {
    configReadRef.current?.abort();
    const request = new AbortController();
    configReadRef.current = request;
    setLoading(true);
    setTesting(false);
    setLoadError(false);
    try {
      // Load form values from Supabase (shows what's in DB).
      // Switched from `user_id` (which would only match the row's
      // original author) to `account_id` so every member of the
      // account sees the same saved configuration. UNIQUE(account_id)
      // on the table guarantees the .maybeSingle() return type
      // remains accurate.
      const rows = await readWhatsAppNumbers(supabase, acctId, request.signal);
      if (request.signal.aborted) return;
      setConfigAccountId(acctId);
      setNumbers(rows);
      const data = rows.find((row) => row.id === editingIdRef.current) ?? rows.find((row) => row.is_default) ?? rows[0] ?? null;
      editingIdRef.current = data?.id ?? null;

      if (data) {
        setConfig(data);
        setPhoneNumberId(data.phone_number_id || '');
        setWabaId(data.waba_id || '');
        setOnBizApp(Boolean(data.is_on_biz_app));
        setAccessToken(MASKED_TOKEN);
        setVerifyToken('');
        setPin('');
        setTokenEdited(false);
        // Undefined on a row read before migration 039 — treat that as
        // on, matching the webhook's own default.
        setMirrorMedia(data.mirror_inbound_media !== false);
      } else {
        setConfig(null);
        setPhoneNumberId('');
        setWabaId('');
        setOnBizApp(false);
        setAccessToken('');
        setVerifyToken('');
        setPin('');
        setTokenEdited(false);
        setMirrorMedia(true);
      }
      // Clear any stale probe result when reloading the row.
      setRegistrationProbe(null);

      // Opening Settings is a metadata read, not a live Meta health check.
      // The explicit Test API Connection button still validates credentials.
      setConnectionStatus(data ? 'saved' : 'disconnected');
      setResetReason(null);
      setStatusMessage('');
    } catch {
      if (!request.signal.aborted) setLoadError(true);
    } finally {
      if (!request.signal.aborted) setLoading(false);
    }
  }, [supabase]);

  // Cancel a pending read on account change/unmount before it can fill a new
  // account's form. Keep the separate load guard so token refreshes don't
  // overwrite unsaved edits.
  useEffect(() => {
    loadedAccountIdRef.current = null;
    return () => { configReadRef.current?.abort(); };
  }, [accountId, user?.id]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!String(event.origin).endsWith('facebook.com')) return;
      try {
        const data = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
        if (data?.type === 'WA_EMBEDDED_SIGNUP' && data.data) {
          sessionInfoRef.current = data.data;
        }
      } catch {
        // Non-JSON messages from the Facebook SDK are ignored.
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  useEffect(() => {
    // Need both the auth session (`!authLoading`) AND the profile
    // (`!profileLoading`, which carries `accountId`). Without the
    // second guard, the effect would fire with `accountId === null`
    // for the first render window and bail without ever retrying
    // once the profile arrives.
    if (authLoading || profileLoading) return;
    if (!user || !accountId) {
      loadedAccountIdRef.current = null;
      setLoading(false);
      return;
    }
    if (loadedAccountIdRef.current === accountId) return;
    loadedAccountIdRef.current = accountId;
    fetchConfig(accountId);
  }, [authLoading, profileLoading, user?.id, accountId, fetchConfig]);

  async function handleToggleMirrorMedia(next: boolean) {
    if (!config || !accountId || savingMirror) return;
    // Optimistic — the switch should feel instant; a failure rolls it
    // back rather than leaving the UI ahead of the row.
    const previous = mirrorMedia;
    setMirrorMedia(next);
    setSavingMirror(true);
    try {
      const { error } = await supabase
        .from('whatsapp_config')
        .update({ mirror_inbound_media: next })
        .eq('id', config.id);
      if (error) throw new Error(error.message);
      setConfig({ ...config, mirror_inbound_media: next });
    } catch (error) {
      console.error('Failed to update media retention setting:', error);
      setMirrorMedia(previous);
      toast.error(t('mirrorInboundSaveFailed'));
    } finally {
      setSavingMirror(false);
    }
  }

  async function handleSave() {
    if (loadError || loading || !accountId) return;
    if (!phoneNumberId.trim()) {
      toast.error('Phone Number ID is required');
      return;
    }
    if (!config && (!accessToken.trim() || !tokenEdited)) {
      toast.error('Access Token is required for initial setup');
      return;
    }

    try {
      setSaving(true);

      // Always POST through the API — it verifies with Meta and encrypts
      // the access_token server-side with ENCRYPTION_KEY. Skipping this
      // and writing direct to Supabase stores the token in plaintext,
      // which then fails decryption on every subsequent health check.
      const payload: Record<string, unknown> = {
        id: config?.id,
        phone_number_id: phoneNumberId.trim(),
        waba_id: wabaId.trim() || null,
        is_on_biz_app: onBizApp,
        verify_token: verifyToken.trim() || null,
        // Optional — only sent when the user filled it in. The server
        // requires it on first save or when changing numbers; for a
        // simple token rotation, leaving it blank skips re-register.
        pin: pin.trim() || null,
      };

      if (tokenEdited && accessToken !== MASKED_TOKEN && accessToken.trim()) {
        payload.access_token = accessToken.trim();
      }

      const res = await fetch('/api/whatsapp/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const data = await res.json();

      if (!res.ok) {
        toast.error(data.error || 'Failed to save configuration');
        setSaving(false);
        return;
      }

      // The route now returns a structured outcome:
      //   * registered=true   → number is live, events will flow
      //   * registered=false  → credentials saved but /register
      //                         failed; UI shows the specific error
      //                         and a retry path. registration_error
      //                         is human-readable from Meta.
      if (data.registered === false && data.registration_error) {
        toast.error(
          `Saved, but Meta couldn't register the number: ${data.registration_error}`,
          { duration: 12000 },
        );
      } else if (data.registration_skipped) {
        // Credentials saved + verified, but /register was skipped
        // because no PIN was supplied (e.g. a Meta test number).
        // Don't claim the number is "Live" — point at the
        // Registration status banner instead.
        toast.success(
          'Credentials saved and verified. Inbound registration was skipped (no PIN) — see Registration status below.',
          { duration: 10000 },
        );
        setPin('');
      } else {
        toast.success(
          data.phone_info?.verified_name
            ? `Live — ${data.phone_info.verified_name} can now receive events.`
            : 'WhatsApp connected. Events will start flowing within a minute.',
        );
        // Clear the PIN so subsequent saves don't accidentally
        // re-register (which would void the active subscription if
        // the PIN became stale).
        setPin('');
      }

      if (accountId) await fetchConfig(accountId);
    } catch (err) {
      console.error('Save error:', err);
      toast.error('Failed to save configuration');
    } finally {
      setSaving(false);
    }
  }

  async function handleTestConnection() {
    const request = configReadRef.current;
    if (!request || request.signal.aborted) return;
    try {
      setTesting(true);
      const payload = await readWithTimeout(async signal => {
        const configQuery = config?.id ? `?id=${encodeURIComponent(config.id)}` : '';
        const res = await fetch(`/api/whatsapp/config${configQuery}`, { method: 'GET', signal });
        if (!res.ok) throw new Error('Connection check unavailable');
        const result = await res.json();
        if (['db_error', 'unknown', 'no_account'].includes(result.reason)) {
          throw new Error('Connection check unavailable');
        }
        return result;
      }, request.signal);

      if (request.signal.aborted) return;

      if (payload.connected) {
        setConnectionStatus('connected');
        setResetReason(null);
        setStatusMessage('');
        toast.success(
          payload.phone_info?.verified_name
            ? `Connected to ${payload.phone_info.verified_name}`
            : 'API connection successful'
        );
      } else {
        setConnectionStatus('disconnected');
        setResetReason(payload.needs_reset ? 'token_corrupted' : payload.reason === 'meta_api_error' ? 'meta_api_error' : null);
        setStatusMessage(payload.message || '');
        toast.error(payload.message || 'API connection failed');
      }
    } catch {
      if (request.signal.aborted) return;
      setConnectionStatus('unknown');
      setResetReason(null);
      setStatusMessage('Connection check unavailable. Your saved settings have not been changed.');
      toast.error('Connection test failed. Check network and try again.');
    } finally {
      if (!request.signal.aborted) setTesting(false);
    }
  }

  async function handleVerifyRegistration() {
    setVerifyingRegistration(true);
    setRegistrationProbe(null);
    try {
      const configQuery = config?.id ? `?id=${encodeURIComponent(config.id)}` : '';
      const res = await fetch(`/api/whatsapp/config/verify-registration${configQuery}`, {
        method: 'GET',
      });
      const data = (await res.json()) as RegistrationProbe;
      setRegistrationProbe(data);
      if (data.live) {
        toast.success('Number is fully wired — Meta is delivering events.');
      } else {
        toast.error(
          'Number is not fully registered. See the checks below for which step failed.',
          { duration: 8000 },
        );
      }
      if (accountId) await fetchConfig(accountId);
    } catch (err) {
      console.error('verify-registration failed:', err);
      toast.error('Could not reach the verification endpoint.');
    } finally {
      setVerifyingRegistration(false);
    }
  }

  async function handleReset() {
    if (!confirm('This will delete the current WhatsApp config so you can re-enter it. Continue?')) {
      return;
    }

    try {
      setResetting(true);
      const configQuery = config?.id ? `?id=${encodeURIComponent(config.id)}` : '';
      const res = await fetch(`/api/whatsapp/config${configQuery}`, { method: 'DELETE' });
      const data = await res.json();

      if (!res.ok) {
        toast.error(data.error || 'Failed to reset configuration');
        return;
      }

      toast.success('Configuration cleared. You can now re-enter your credentials.');
      setConfig(null);
      setPhoneNumberId('');
      setWabaId('');
      setAccessToken('');
      setVerifyToken('');
      setTokenEdited(false);
      setConnectionStatus('disconnected');
      setResetReason(null);
      setStatusMessage('');
    } catch (err) {
      console.error('Reset error:', err);
      toast.error('Failed to reset configuration');
    } finally {
      setResetting(false);
    }
  }

  function applyNumber(row: SavedWhatsAppConfig | null) {
    editingIdRef.current = row?.id ?? null;
    setConfig(row);
    setPhoneNumberId(row?.phone_number_id || '');
    setWabaId(row?.waba_id || '');
    setOnBizApp(Boolean(row?.is_on_biz_app));
    setAccessToken(row ? MASKED_TOKEN : '');
    setVerifyToken('');
    setPin('');
    setTokenEdited(false);
    setMirrorMedia(row ? row.mirror_inbound_media !== false : true);
    setRegistrationProbe(null);
    setConnectionStatus(row ? 'saved' : 'disconnected');
  }

  async function runNumberAction(id: string, action: 'default' | 'refresh' | 'subscribe') {
    const res = await fetch(`/api/whatsapp/numbers/${id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action }),
    });
    const data = await res.json();
    if (!res.ok) {
      toast.error(data.error || 'Request failed');
      return;
    }
    toast.success('Updated');
    if (accountId) await fetchConfig(accountId);
  }

  async function handleConnectWhatsapp() {
    let appId = process.env.NEXT_PUBLIC_META_APP_ID;
    let configId = process.env.NEXT_PUBLIC_META_CONFIG_ID;
    if (!appId || !configId) {
      try {
        const cfgRes = await fetch('/api/whatsapp/onboarding');
        if (cfgRes.ok) {
          const cfg = await cfgRes.json();
          appId = appId || cfg.app_id || undefined;
          configId = configId || cfg.config_id || undefined;
        }
      } catch {
        // Fall through to missing-config toast below.
      }
    }
    if (!appId || !configId) {
      toast.error(t('embeddedSignupMissing'));
      return;
    }
    setConnecting(true);
    try {
      await loadFacebookSdk(appId);
      const code = await new Promise<string>((resolve, reject) => {
        window.FB?.login((response) => {
          const authCode = response.authResponse?.code;
          if (!authCode) reject(new Error('Embedded Signup was cancelled'));
          else resolve(authCode);
        }, {
          config_id: configId,
          response_type: 'code',
          override_default_response_type: true,
          extras: {
            setup: {},
            featureType: 'whatsapp_business_app_onboarding',
            sessionInfoVersion: '3',
            version: 'v4',
          },
        });
      });
      const res = await fetch('/api/whatsapp/onboarding', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code,
          waba_id: sessionInfoRef.current?.waba_id,
          phone_number_id: sessionInfoRef.current?.phone_number_id,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Embedded Signup failed');
      toast.success('WhatsApp number connected');
      if (accountId) await fetchConfig(accountId);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Embedded Signup failed');
    } finally {
      setConnecting(false);
    }
  }

  async function handleSyncNumbers() {
    if (!accountId || syncingNumbers) return;
    setSyncingNumbers(true);
    try {
      const res = await fetch('/api/whatsapp/numbers/sync', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error || 'Sync failed');
        return;
      }
      const tips: Record<string,string> = {
        activation_pending: 'Calling activation pending. Retry sync shortly.',
        pool_exhausted: 'Number synced. Waiting for Simson voice capacity. No new login needed.',
        review_meta_settings: 'Existing voice settings need review. No SIP provider was replaced.',
        check_line: 'Check the connected phone number and business ID.',
        retry_sync: 'Calling setup did not finish. Retry later.',
        configured: 'Calling routes linked',
        needs_meta_calling: 'Enable calling and SIP in Meta',
        needs_gateway: 'Messaging synced. The voice provider has no matching connection.',
        multiple_gateways: 'Choose one gateway in Simson',
        needs_outbound_media: 'Set up outbound audio in Simson',
        multiple_sources: 'Pin an audio source for this line',
        needs_inbound: 'Configure incoming app audio in Simson',
        check_inbound: 'Review the existing incoming route',
        check_grant: 'Check Simson sync access and Meta permissions',
        customer_grant_required: 'Messaging synced. Connect the business with WhatsApp to authorize voice for its numbers.',
        check_policy: 'Review calling permissions for this line',
      };
      const lines: string[] = [];
      let review = 0;
      for (const result of data.results ?? []) {
        const prefix = 'Business ' + result.waba_id + ' · ';
        if (result.status !== 'synced') {
          review++;
          lines.push(prefix + (result.error || 'Check the saved business account and reconnect.'));
          continue;
        }
        lines.push(prefix + result.provisioned.length + ' added, ' + result.refreshed + ' updated' +
          (result.failed ? ', ' + result.failed + ' could not be saved. Check account ownership.' : ''));
        if (result.failed) review++;
        for (const line of result.voice ?? []) {
          if (line.status !== 'configured') review++;
          lines.push(line.number + ' · ' + (tips[line.status] || 'Calling setup needs attention. Retry sync.'));
        }
      }
      if (!lines.length) lines.push('No WhatsApp business accounts linked. Connect a number first.');
      else if (!data.voiceEnabled) lines.push('Calling sync is disabled on the CRM server.');
      setSyncReport({account: accountId, lines});
      if (review || !data.voiceEnabled) toast.info('Check the number sync report below');
      else toast.success('Number sync complete');
      await fetchConfig(accountId);
    } catch {
      toast.error('Sync failed. Check your connection and try again.');
    } finally {
      setSyncingNumbers(false);
    }
  }

  function handleCopyWebhookUrl() {
    navigator.clipboard.writeText(webhookUrl);
    toast.success('Webhook URL copied to clipboard');
  }

  function sourceLabel(source: string | null | undefined): string {
    switch (source) {
      case 'embedded_signup':
        return t('sourceEmbedded');
      case 'auto':
        return t('sourceAuto');
      case 'partner_onboarding':
        return t('sourcePartner');
      default:
        return t('sourceManual');
    }
  }

  if (loading) {
    return (
      <section className="animate-in fade-in-50 duration-200">
        <SettingsPanelHead
          title={t("title")}
          description={t("description")}
        />
        <div className="flex items-center justify-center py-12">
          <Loader2 className="size-6 animate-spin text-primary" />
        </div>
      </section>
    );
  }

  // Do not present an empty, writable setup form when account/config loading
  // failed: doing so implies the user's saved credentials were deleted.
  if (loadError || !accountId || configAccountId !== accountId) {
    return (
      <section>
        <SettingsPanelHead title={t('title')} description={t('description')} />
        <Alert>
          <AlertTitle>Saved settings could not be loaded</AlertTitle>
          <AlertDescription>
            Your configuration has not been changed. Check your connection and retry.
          </AlertDescription>
          {accountId && <Button variant="outline" onClick={() => void fetchConfig(accountId)}>Retry loading settings</Button>}
        </Alert>
      </section>
    );
  }

  const showResetBanner = resetReason === 'token_corrupted';

  return (
    <section className="animate-in fade-in-50 duration-200">
      <SettingsPanelHead
        title={t("title")}
        description={t("description")}
      />
      <Card className="mb-6">
        <CardHeader>
          <CardTitle>{t('numbersTitle')}</CardTitle>
          <CardDescription>{numbers.length === 0 ? t('numbersEmpty') : t('description')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {numbers.map((row) => (
            <div key={row.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border p-3">
              <button type="button" className="min-w-0 text-left" onClick={() => applyNumber(row)}>
                <p className="font-medium text-foreground">{row.display_phone_number || row.phone_number_id}</p>
                <p className="text-xs text-muted-foreground">
                  {row.verified_name || row.waba_id} · {sourceLabel(row.source)}
                  {row.is_on_biz_app ? ` · ${t('coexistence')}` : ''}
                  {row.is_default ? ` · ${t('defaultBadge')}` : ''}
                </p>
              </button>
              <div className="flex flex-wrap gap-2">
                {!row.is_default && (
                  <Button type="button" size="sm" variant="outline" onClick={() => void runNumberAction(row.id, 'default')}>{t('setDefault')}</Button>
                )}
                <Button type="button" size="sm" variant="outline" onClick={() => void runNumberAction(row.id, 'refresh')}>{t('refreshNumber')}</Button>
                <Button type="button" size="sm" variant="outline" onClick={() => void runNumberAction(row.id, 'subscribe')}>{t('subscribeNumber')}</Button>
              </div>
            </div>
          ))}
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" onClick={() => applyNumber(null)}>{t('addNumber')}</Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => void handleSyncNumbers()}
              disabled={syncingNumbers || !canManageWhatsapp}
            >
              {syncingNumbers ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  {t('syncingNumbers')}
                </>
              ) : (
                t('syncNumbers')
              )}
            </Button>
            <Button type="button" onClick={() => void handleConnectWhatsapp()} disabled={connecting || !canManageWhatsapp}>
              {connecting ? t('connecting') : t('connectWhatsapp')}
            </Button>
          </div>
          {syncReport && syncReport.account === accountId && canManageWhatsapp && (
            <section role="status" className="mt-3 rounded-lg border p-4 text-sm">
              <div className="flex items-center justify-between">
                <strong>Number sync report</strong>
                <Button size="sm" variant="ghost" onClick={() => setSyncReport(null)}>Dismiss</Button>
              </div>
              <ul className="divide-y">{syncReport.lines.map((line,i) =>
                <li className="py-2 break-words" key={i}>{line}</li>)}</ul>
            </section>
          )}
        </CardContent>
      </Card>
      <div className="grid gap-6 lg:grid-cols-[1fr_380px]">
      {/* Main config form */}
      <div className="space-y-6">
        {/* Corrupted-token reset banner */}
        {showResetBanner && (
          <Alert className="bg-amber-950/40 border-amber-600/40">
            <div className="flex items-start gap-3">
              <AlertTriangle className="size-5 text-amber-400 mt-0.5 shrink-0" />
              <div className="flex-1">
                <AlertTitle className="text-amber-200 mb-1">
                  Stored token can&apos;t be decrypted
                </AlertTitle>
                <AlertDescription className="text-amber-100/80 text-sm">
                  {statusMessage}
                </AlertDescription>
                <Button
                  onClick={handleReset}
                  disabled={resetting}
                  size="sm"
                  className="mt-3 bg-amber-600 hover:bg-amber-700 text-white"
                >
                  {resetting ? (
                    <>
                      <Loader2 className="size-4 animate-spin" />
                      {t('resetting')}
                    </>
                  ) : (
                    <>
                      <RotateCcw className="size-4" />
                      {t('resetConfig')}
                    </>
                  )}
                </Button>
              </div>
            </div>
          </Alert>
        )}

        {/* Connection Status */}
        <Alert className="bg-card border-border">
          <div className="flex items-center gap-2">
            {connectionStatus === 'connected' || connectionStatus === 'saved' ? (
              <CheckCircle2 className="size-4 text-primary" />
            ) : connectionStatus === 'unknown' ? (
              <AlertTriangle className="size-4 text-muted-foreground" />
            ) : (
              <XCircle className="size-4 text-red-500" />
            )}
            <AlertTitle className="text-foreground mb-0">
              {connectionStatus === 'connected' ? t('credentialsValid') : connectionStatus === 'saved' ? 'WhatsApp configuration saved for your workspace' : connectionStatus === 'unknown' ? 'Connection check unavailable' : t('notConnected')}
            </AlertTitle>
          </div>
          <AlertDescription className="text-muted-foreground">
            {connectionStatus === 'connected'
              ? t('connectedDesc')
              : statusMessage || (connectionStatus === 'saved' ? 'Your team shares these saved credentials. Refreshing or signing in does not require reconfiguration. Use Test API Connection for a live check.' : connectionStatus === 'unknown' ? 'Your saved credentials have not been changed. Retry the connection check; do not reset your configuration.' : '') ||
                t('notConnectedDesc')}
          </AlertDescription>
        </Alert>

        {/* Registration Status — the "is it actually live?" check.
            Credentials being valid is necessary but not sufficient;
            without a successful /register call the number won't
            receive inbound events. Surface this dimension separately
            so users don't trust a misleading green banner. */}
        {config && (
          <Alert
            className={
              isRegistered
                ? 'bg-emerald-950/30 border-emerald-700/50'
                : 'bg-amber-950/30 border-amber-700/50'
            }
          >
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2">
                {isRegistered ? (
                  <CheckCircle2 className="size-4 text-emerald-400" />
                ) : (
                  <AlertTriangle className="size-4 text-amber-400" />
                )}
                <AlertTitle
                  className={
                    'mb-0 ' + (isRegistered ? 'text-emerald-200' : 'text-amber-200')
                  }
                >
                  {isRegistered
                    ? t('registered')
                    : t('notRegistered')}
                </AlertTitle>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={handleVerifyRegistration}
                disabled={verifyingRegistration}
                className="border-border bg-transparent text-foreground hover:bg-muted h-7"
              >
                {verifyingRegistration ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Zap className="size-3.5" />
                )}
                {t('verifyWithMeta')}
              </Button>
            </div>
            <AlertDescription className="text-muted-foreground mt-2 text-xs leading-relaxed">
              {isRegistered ? (
                <span
                  dangerouslySetInnerHTML={{
                    __html: t('subscribedSince', {
                      date: config.registered_at
                        ? new Date(config.registered_at).toLocaleString()
                        : t('unknownDate'),
                    }),
                  }}
                />
              ) : lastRegistrationError ? (
                <>
                  {t('lastAttemptFailed')}
                  <span className="text-red-300">
                    &quot;{lastRegistrationError}&quot;
                  </span>
                  . {t('retryHint')}
                </>
              ) : (
                <>{t('noRegistrationHint')}</>
              )}
            </AlertDescription>

            {registrationProbe && (
              <div className="mt-3 rounded border border-border bg-card/60 px-3 py-2 space-y-1.5 text-[11px]">
                <p className="font-medium text-foreground">
                  {t('diagnosticLastRun')}
                  <span className={registrationProbe.live ? 'text-emerald-400' : 'text-amber-400'}>
                    {registrationProbe.live ? t('live') : t('notLive')}
                  </span>
                </p>
                <ul className="space-y-0.5 text-muted-foreground">
                  {Object.entries(registrationProbe.checks).map(([k, v]) => (
                    <li key={k} className="flex items-center gap-1.5">
                      {v === true ? (
                        <CheckCircle2 className="size-3 text-emerald-400 shrink-0" />
                      ) : v === false ? (
                        <XCircle className="size-3 text-red-400 shrink-0" />
                      ) : (
                        <span className="size-3 rounded-full border border-border shrink-0" />
                      )}
                      <code className="text-muted-foreground">{k}</code>
                    </li>
                  ))}
                </ul>
                {(registrationProbe.errors ?? []).length > 0 && (
                  <ul className="pt-1 space-y-0.5 text-red-300">
                    {registrationProbe.errors?.map((e, i) => (
                      <li key={i}>• {e}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </Alert>
        )}

        {/* API Credentials */}
        <Card>
          <CardHeader>
            <CardTitle className="text-foreground">{t('apiCredentialsTitle')}</CardTitle>
            <CardDescription className="text-muted-foreground">
              {t('apiCredentialsDesc')}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <Label className="text-muted-foreground">{t('phoneNumberId')}</Label>
              <Input
                placeholder="e.g. 100234567890123"
                value={phoneNumberId}
                onChange={(e) => setPhoneNumberId(e.target.value)}
                className="bg-muted border-border text-foreground placeholder:text-muted-foreground"
              />
            </div>

            <div className="space-y-2">
              <Label className="text-muted-foreground">{t('wabaId')}</Label>
              <Input
                placeholder="e.g. 100234567890456"
                value={wabaId}
                onChange={(e) => setWabaId(e.target.value)}
                className="bg-muted border-border text-foreground placeholder:text-muted-foreground"
              />
            </div>

            <div className="space-y-2">
              <Label className="text-muted-foreground">{t('accessToken')}</Label>
              <div className="relative">
                <Input
                  type={showToken ? 'text' : 'password'}
                  placeholder={t('accessTokenPlaceholder')}
                  value={accessToken}
                  onChange={(e) => {
                    setAccessToken(e.target.value);
                    setTokenEdited(true);
                  }}
                  onFocus={() => {
                    if (accessToken === MASKED_TOKEN) {
                      setAccessToken('');
                      setTokenEdited(true);
                    }
                  }}
                  className="bg-muted border-border text-foreground placeholder:text-muted-foreground pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowToken(!showToken)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors"
                >
                  {showToken ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                </button>
              </div>
              {config && !tokenEdited && (
                <p className="text-xs text-muted-foreground">
                  {t('tokenHidden')}
                </p>
              )}
            </div>

            <div className="space-y-2">
              <Label className="text-muted-foreground">{t('webhookVerifyToken')}</Label>
              <Input
                placeholder={t('webhookVerifyTokenPlaceholder')}
                value={verifyToken}
                onChange={(e) => setVerifyToken(e.target.value)}
                className="bg-muted border-border text-foreground placeholder:text-muted-foreground"
              />
              <p className="text-xs text-muted-foreground">
                {t('webhookVerifyTokenHint')}
                {config && ' Leave blank to keep the saved verify token.'}
              </p>
            </div>

            <div className="flex items-start justify-between gap-4 rounded-md border border-border p-3">
              <div>
                <Label>{t('coexistence')}</Label>
                <p className="text-xs text-muted-foreground">{t('coexistenceHint')}</p>
              </div>
              <Switch checked={onBizApp} onCheckedChange={setOnBizApp} disabled={!canManageWhatsapp} />
            </div>

            <div className="space-y-2">
              <Label className="text-muted-foreground">
                {t('twoStepPin')}
                <span className="ml-1 text-muted-foreground">{t('optional')}</span>
              </Label>
              <Input
                type="text"
                inputMode="numeric"
                maxLength={6}
                placeholder={t('pinPlaceholder')}
                value={pin}
                onChange={(e) =>
                  setPin(e.target.value.replace(/\D/g, '').slice(0, 6))
                }
                className="bg-muted border-border text-foreground placeholder:text-muted-foreground tracking-widest"
              />
              <p className="text-xs text-muted-foreground leading-relaxed">
                <span dangerouslySetInnerHTML={{ __html: t('pinHint') }} />
              </p>
            </div>
          </CardContent>
        </Card>

        {/* Webhook URL */}
        <Card>
          <CardHeader>
            <CardTitle className="text-foreground">{t('webhookTitle')}</CardTitle>
            <CardDescription className="text-muted-foreground">
              {t('webhookDesc')}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="space-y-2">
              <Label className="text-muted-foreground">{t('webhookUrl')}</Label>
              <div className="flex gap-2">
                <Input
                  readOnly
                  value={webhookUrl}
                  className="bg-muted border-border text-muted-foreground font-mono text-sm"
                />
                <Button
                  variant="outline"
                  size="icon"
                  onClick={handleCopyWebhookUrl}
                  className="shrink-0 border-border text-muted-foreground hover:text-foreground hover:bg-muted"
                >
                  <Copy className="size-4" />
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Attachment retention. Only meaningful once a number is
            connected, since it governs what the webhook does with
            inbound media. */}
        {config && (
          <Card>
            <CardHeader>
              <CardTitle className="text-foreground">{t('mediaTitle')}</CardTitle>
              <CardDescription className="text-muted-foreground">
                {t('mediaDesc')}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="flex items-center justify-between gap-4 rounded-md border border-border p-3">
                <div>
                  <p className="text-sm font-medium text-foreground">
                    {t('mirrorInbound')}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {t('mirrorInboundDesc')}
                  </p>
                  {!mirrorMedia && (
                    <p className="mt-1 text-xs text-amber-600 dark:text-amber-500">
                      {t('mirrorInboundOffWarning')}
                    </p>
                  )}
                </div>
                <Switch
                  checked={mirrorMedia}
                  onCheckedChange={handleToggleMirrorMedia}
                  disabled={savingMirror || !canManageWhatsapp}
                  aria-label={t('mirrorInbound')}
                />
              </div>
            </CardContent>
          </Card>
        )}

        {/* Action Buttons */}
        <div className="flex flex-wrap gap-3">
          <Button
            onClick={handleSave}
            disabled={saving}
            className="bg-primary hover:bg-primary/90 text-primary-foreground"
          >
            {saving ? (
              <>
                <Loader2 className="size-4 animate-spin" />
                {t('saving')}
              </>
            ) : (
              t('saveConfig')
            )}
          </Button>
          <Button
            variant="outline"
            onClick={handleTestConnection}
            disabled={testing || !config}
            className="border-border text-muted-foreground hover:text-foreground hover:bg-muted"
          >
            {testing ? (
              <>
                <Loader2 className="size-4 animate-spin" />
                {t('testing')}
              </>
            ) : (
              <>
                <Zap className="size-4" />
                {t('testConnection')}
              </>
            )}
          </Button>
          {config && (
            <Button
              variant="outline"
              onClick={handleReset}
              disabled={resetting}
              className="border-red-900 text-red-400 hover:text-red-300 hover:bg-red-950/40"
            >
              {resetting ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  {t('resetting')}
                </>
              ) : (
                <>
                  <RotateCcw className="size-4" />
                  {t('resetConfig')}
                </>
              )}
            </Button>
          )}
        </div>
      </div>

      {/* Setup Instructions Sidebar */}
      <div>
        <Card>
          <CardHeader>
            <CardTitle className="text-foreground text-base">{t('setupInstructions')}</CardTitle>
            <CardDescription className="text-muted-foreground">
              {t('setupInstructionsDesc')}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Accordion>
              <AccordionItem className="border-border">
                <AccordionTrigger className="text-muted-foreground hover:text-foreground hover:no-underline">
                  <span className="flex items-center gap-2">
                    <span className="flex size-5 items-center justify-center rounded-full bg-primary text-xs font-bold text-primary-foreground">1</span>
                    {t('step1')}
                  </span>
                </AccordionTrigger>
                <AccordionContent className="text-muted-foreground">
                  <ol className="list-decimal list-inside space-y-1 text-sm">
                    <li dangerouslySetInnerHTML={{ __html: t('step1_1') }} />
                    <li>{t('step1_2')}</li>
                    <li>{t('step1_3')}</li>
                    <li>{t('step1_4')}</li>
                  </ol>
                </AccordionContent>
              </AccordionItem>

              <AccordionItem className="border-border">
                <AccordionTrigger className="text-muted-foreground hover:text-foreground hover:no-underline">
                  <span className="flex items-center gap-2">
                    <span className="flex size-5 items-center justify-center rounded-full bg-primary text-xs font-bold text-primary-foreground">2</span>
                    {t('step2')}
                  </span>
                </AccordionTrigger>
                <AccordionContent className="text-muted-foreground">
                  <ol className="list-decimal list-inside space-y-1 text-sm">
                    <li>{t('step2_1')}</li>
                    <li>{t('step2_2')}</li>
                    <li>{t('step2_3')}</li>
                  </ol>
                </AccordionContent>
              </AccordionItem>

              <AccordionItem className="border-border">
                <AccordionTrigger className="text-muted-foreground hover:text-foreground hover:no-underline">
                  <span className="flex items-center gap-2">
                    <span className="flex size-5 items-center justify-center rounded-full bg-primary text-xs font-bold text-primary-foreground">3</span>
                    {t('step3')}
                  </span>
                </AccordionTrigger>
                <AccordionContent className="text-muted-foreground">
                  <ol className="list-decimal list-inside space-y-1 text-sm">
                    <li>{t('step3_1')}</li>
                    <li dangerouslySetInnerHTML={{ __html: t.raw('step3_2') }} />
                    <li dangerouslySetInnerHTML={{ __html: t.raw('step3_3') }} />
                    <li dangerouslySetInnerHTML={{ __html: t.raw('step3_4') }} />
                  </ol>
                </AccordionContent>
              </AccordionItem>

              <AccordionItem className="border-border">
                <AccordionTrigger className="text-muted-foreground hover:text-foreground hover:no-underline">
                  <span className="flex items-center gap-2">
                    <span className="flex size-5 items-center justify-center rounded-full bg-primary text-xs font-bold text-primary-foreground">4</span>
                    {t('step4')}
                  </span>
                </AccordionTrigger>
                <AccordionContent className="text-muted-foreground">
                  <ol className="list-decimal list-inside space-y-1 text-sm">
                    <li>{t('step4_1')}</li>
                    <li>{t('step4_2')}</li>
                    <li dangerouslySetInnerHTML={{ __html: t.raw('step4_3') }} />
                    <li dangerouslySetInnerHTML={{ __html: t.raw('step4_4') }} />
                    <li>{t('step4_5')}</li>
                  </ol>
                </AccordionContent>
              </AccordionItem>
            </Accordion>

            <div className="mt-4 pt-4 border-t border-border">
              <a
                href="https://developers.facebook.com/docs/whatsapp/cloud-api/get-started"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-sm text-primary hover:text-primary/80 transition-colors"
              >
                <ExternalLink className="size-3.5" />
                {t('metaDocs')}
              </a>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
    </section>
  );
}
