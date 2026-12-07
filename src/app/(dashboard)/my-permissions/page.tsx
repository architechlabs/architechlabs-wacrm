'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  CircleCheck,
  KeyRound,
  Loader2,
  Phone,
  ShieldCheck,
} from 'lucide-react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  filterGrantedLines,
  isAdminTier,
  summarizeEffectivePermissions,
} from '@/components/rbac/my-permissions-model';
import { useAuth } from '@/hooks/use-auth';
import type { RbacSession } from '@/lib/auth/permission-model';
import { readWithTimeout } from '@/lib/http/read-with-timeout';
import {
  readWhatsAppNumbers,
  type SavedWhatsAppConfig,
} from '@/lib/settings/read-whatsapp-config';
import { createClient } from '@/lib/supabase/client';
import { cn } from '@/lib/utils';
import { formatDisplayPhone } from '@/lib/whatsapp/phone-utils';

type LoadState = 'loading' | 'ready' | 'error';

async function loadMyAccess(accountId: string, signal: AbortSignal) {
  const supabase = createClient();
  const [rbacResult, visibleLines] = await Promise.all([
    readWithTimeout(
      (readSignal) => supabase.rpc('get_rbac_context').abortSignal(readSignal),
      signal
    ),
    readWhatsAppNumbers(supabase, accountId, signal),
  ]);

  if (rbacResult.error || !rbacResult.data) {
    throw new Error('Could not load your current permissions.');
  }

  return {
    access: rbacResult.data as RbacSession,
    visibleLines,
  };
}

function lineTitle(line: SavedWhatsAppConfig) {
  return line.display_phone_number
    ? formatDisplayPhone(line.display_phone_number)
    : line.verified_name || line.phone_number_id;
}

function lineSubtitle(line: SavedWhatsAppConfig) {
  if (line.verified_name && line.display_phone_number)
    return line.verified_name;
  if (line.verified_name && !line.display_phone_number) return null;
  return line.phone_number_id;
}

export default function MyPermissionsPage() {
  const { accountId, profileLoading } = useAuth();
  const [access, setAccess] = useState<RbacSession | null>(null);
  const [lines, setLines] = useState<SavedWhatsAppConfig[]>([]);
  const [loadState, setLoadState] = useState<LoadState>('loading');
  const [error, setError] = useState<string | null>(null);
  const [reloadVersion, setReloadVersion] = useState(0);

  useEffect(() => {
    if (profileLoading) return;
    const controller = new AbortController();
    let cancelled = false;

    void (async () => {
      if (!accountId) {
        if (!cancelled) {
          setAccess(null);
          setLines([]);
          setError('Your profile is not linked to an organization.');
          setLoadState('error');
        }
        return;
      }

      try {
        const result = await loadMyAccess(accountId, controller.signal);
        if (cancelled) return;
        setAccess(result.access);
        setLines(result.visibleLines);
        setError(null);
        setLoadState('ready');
      } catch (loadError) {
        if (cancelled || controller.signal.aborted) return;
        setAccess(null);
        setLines([]);
        setError(
          loadError instanceof Error
            ? loadError.message
            : 'Could not load your permissions.'
        );
        setLoadState('error');
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [accountId, profileLoading, reloadVersion]);

  const membership = access?.membership ?? null;
  const adminTier = isAdminTier(membership?.membership_role);
  const effectivePermissions = membership?.effective_permissions;
  const permissionSummary = useMemo(
    () => summarizeEffectivePermissions(effectivePermissions ?? []),
    [effectivePermissions]
  );
  const lineGrants = access?.lineGrants;
  const grantedLines = useMemo(
    () => filterGrantedLines(lines, lineGrants ?? [], adminTier),
    [lines, lineGrants, adminTier]
  );

  const retry = () => {
    setError(null);
    setLoadState('loading');
    setReloadVersion((version) => version + 1);
  };

  if (profileLoading || loadState === 'loading') {
    return (
      <div className="flex h-64 items-center justify-center">
        <Loader2 className="text-primary size-6 animate-spin" />
      </div>
    );
  }

  if (loadState === 'error') {
    return (
      <div className="border-border bg-muted/30 flex h-64 flex-col items-center justify-center gap-3 rounded-xl border border-dashed p-6 text-center">
        <KeyRound className="text-muted-foreground size-7" />
        <div>
          <h1 className="text-foreground text-lg font-semibold">
            Could not load My Permissions
          </h1>
          <p className="text-muted-foreground mt-1 text-sm" role="alert">
            {error ?? 'Could not load your permissions.'}
          </p>
        </div>
        <Button type="button" variant="outline" onClick={retry}>
          Retry
        </Button>
      </div>
    );
  }

  const roleLabel =
    membership?.membership_role === 'owner'
      ? 'Owner'
      : membership?.membership_role === 'admin'
        ? 'Admin'
        : 'User';
  const hasPermissions = permissionSummary.grantedCount > 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-foreground text-2xl font-bold tracking-tight">
            My Permissions
          </h1>
          <p className="text-muted-foreground mt-1 max-w-2xl text-sm">
            A read-only view of the CRM access and WhatsApp numbers granted to
            you by your organization admin.
          </p>
        </div>
        <Badge variant="secondary" className="h-7 gap-1.5 px-2.5">
          <ShieldCheck className="size-3.5" />
          {roleLabel}
        </Badge>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <section className="bg-card rounded-xl border p-4">
          <div className="text-muted-foreground flex items-center gap-2 text-sm font-medium">
            <KeyRound className="text-primary size-4" />
            Feature permissions
          </div>
          <p className="text-foreground mt-3 text-2xl font-semibold">
            {permissionSummary.grantedCount}
            <span className="text-muted-foreground text-sm font-normal">
              {' '}
              of {permissionSummary.totalCount} available
            </span>
          </p>
        </section>
        <section className="bg-card rounded-xl border p-4">
          <div className="text-muted-foreground flex items-center gap-2 text-sm font-medium">
            <Phone className="text-primary size-4" />
            WhatsApp numbers
          </div>
          <p className="text-foreground mt-3 text-2xl font-semibold">
            {grantedLines.length}
            <span className="text-muted-foreground text-sm font-normal">
              {' '}
              assigned
            </span>
          </p>
        </section>
      </div>

      <section className="bg-card overflow-hidden rounded-xl border">
        <div className="border-b p-4">
          <h2 className="text-foreground font-semibold">Feature permissions</h2>
          <p className="text-muted-foreground mt-1 text-sm">
            These permissions control which modules and actions you can use.
          </p>
        </div>

        {hasPermissions ? (
          <div className="divide-border divide-y">
            {permissionSummary.groups.map((group) => (
              <div key={group.module} className="p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-foreground font-medium">{group.label}</h3>
                  <span className="text-muted-foreground text-xs">
                    {group.permissions.length}{' '}
                    {group.permissions.length === 1
                      ? 'permission'
                      : 'permissions'}
                  </span>
                </div>
                <ul className="mt-3 grid gap-2 xl:grid-cols-2">
                  {group.permissions.map((permission) => (
                    <li
                      key={permission.key}
                      className="bg-background/60 flex gap-3 rounded-lg border p-3"
                    >
                      <CircleCheck className="mt-0.5 size-4 shrink-0 text-emerald-500" />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-foreground text-sm font-medium">
                            {permission.name}
                          </span>
                          <code className="bg-muted text-muted-foreground rounded px-1.5 py-0.5 text-[10px]">
                            {permission.key}
                          </code>
                        </div>
                        <p className="text-muted-foreground mt-1 text-xs leading-5">
                          {permission.description}
                        </p>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            ))}

            {permissionSummary.unknownKeys.length > 0 ? (
              <div className="p-4">
                <h3 className="text-foreground font-medium">Other access</h3>
                <p className="text-muted-foreground mt-1 text-sm">
                  These permission keys are active for your user but are not yet
                  in the local permission registry.
                </p>
                <ul className="mt-3 flex flex-wrap gap-2">
                  {permissionSummary.unknownKeys.map((key) => (
                    <li key={key}>
                      <code className="bg-muted text-muted-foreground rounded px-2 py-1 text-xs">
                        {key}
                      </code>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        ) : (
          <div className="flex flex-col items-center p-8 text-center">
            <div className="bg-primary/10 flex size-12 items-center justify-center rounded-xl">
              <KeyRound className="text-primary size-6" />
            </div>
            <h3 className="text-foreground mt-3 text-sm font-semibold">
              No feature permissions assigned yet
            </h3>
            <p className="text-muted-foreground mt-1 max-w-md text-sm">
              Ask your organization admin to grant access from User Permissions.
            </p>
          </div>
        )}
      </section>

      <section className="bg-card overflow-hidden rounded-xl border">
        <div className="border-b p-4">
          <h2 className="text-foreground font-semibold">
            WhatsApp number access
          </h2>
          <p className="text-muted-foreground mt-1 text-sm">
            {adminTier
              ? 'Owner and Admin access applies automatically to every connected number.'
              : 'Only numbers explicitly granted by an admin are available to you.'}
          </p>
        </div>

        {grantedLines.length > 0 ? (
          <ul className="divide-border divide-y">
            {grantedLines.map((line) => {
              const subtitle = lineSubtitle(line);
              return (
                <li key={line.id} className="flex items-center gap-3 p-4">
                  <div className="bg-primary/10 flex size-10 shrink-0 items-center justify-center rounded-lg">
                    <Phone className="text-primary size-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-foreground truncate text-sm font-medium">
                        {lineTitle(line)}
                      </span>
                      {line.is_default ? (
                        <Badge variant="outline" className="h-5">
                          Default
                        </Badge>
                      ) : null}
                    </div>
                    {subtitle ? (
                      <p className="text-muted-foreground mt-0.5 truncate text-xs">
                        {subtitle}
                      </p>
                    ) : null}
                  </div>
                  <span
                    className={cn(
                      'inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-xs font-medium capitalize',
                      line.status === 'connected'
                        ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                        : 'border-border bg-muted text-muted-foreground'
                    )}
                  >
                    {line.status}
                  </span>
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="flex flex-col items-center p-8 text-center">
            <div className="bg-primary/10 flex size-12 items-center justify-center rounded-xl">
              <Phone className="text-primary size-6" />
            </div>
            <h3 className="text-foreground mt-3 text-sm font-semibold">
              No WhatsApp numbers assigned yet
            </h3>
            <p className="text-muted-foreground mt-1 max-w-md text-sm">
              Ask your organization admin to grant number access from User
              Permissions.
            </p>
          </div>
        )}
      </section>
    </div>
  );
}
