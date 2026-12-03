'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  Building2,
  Users,
  UserPlus,
  Shield,
  Phone,
  Mail,
  ListTree,
  Settings2,
  ScrollText,
  Copy,
  Check,
  LogIn,
  PauseCircle,
  PlayCircle,
  Unplug,
  Loader2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { createClient } from '@/lib/supabase/client';

const resources = [
  'organizations',
  'members',
  'pending',
  'roles',
  'lines',
  'invitations',
  'registry',
  'settings',
  'audit',
] as const;
type Resource = (typeof resources)[number];
type Row = Record<string, string | boolean | number | null>;

const RESOURCE_META: Record<Resource, { icon: typeof Building2; blurb: string }> = {
  organizations: { icon: Building2, blurb: 'Tenant lifecycle, onboarding and workspace entry' },
  members: { icon: Users, blurb: 'Membership roster across organizations' },
  pending: { icon: UserPlus, blurb: 'Signed-up users waiting for an organization' },
  roles: { icon: Shield, blurb: 'Custom organization roles per tenant' },
  lines: { icon: Phone, blurb: 'WhatsApp lines across all organizations' },
  invitations: { icon: Mail, blurb: 'Bootstrap and member invitation status' },
  registry: { icon: ListTree, blurb: 'Global permission definitions' },
  settings: { icon: Settings2, blurb: 'Platform-wide global settings' },
  audit: { icon: ScrollText, blurb: 'Append-only audit trail' },
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/;

function formatDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function StatusBadge({ value }: { value: string }) {
  const v = value.toLowerCase();
  if (v === 'active' || v === 'accepted' || v === 'connected')
    return <Badge className="border-green-600/30 bg-green-500/10 text-green-700 dark:text-green-400">{value}</Badge>;
  if (v === 'suspended' || v === 'deactivated' || v === 'revoked' || v === 'disconnected')
    return <Badge variant="destructive">{value}</Badge>;
  if (v === 'pending' || v === 'waiting')
    return <Badge variant="secondary">{value}</Badge>;
  return <Badge variant="outline">{value}</Badge>;
}

function Cell({ column, value }: { column: string; value: Row[string] }) {
  const [copied, setCopied] = useState(false);
  if (value === null) return <span className="text-muted-foreground">—</span>;
  if (typeof value === 'boolean')
    return value ? (
      <Badge variant="secondary">yes</Badge>
    ) : (
      <span className="text-muted-foreground">no</span>
    );
  const text = String(value);
  if (column === 'status') return <StatusBadge value={text} />;
  if (UUID_RE.test(text)) {
    return (
      <button
        type="button"
        title={`${text} — click to copy`}
        className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 font-mono text-xs"
        onClick={() => {
          void navigator.clipboard.writeText(text);
          setCopied(true);
          setTimeout(() => setCopied(false), 1200);
        }}
      >
        {text.slice(0, 8)}…
        {copied ? <Check className="size-3 text-green-600" /> : <Copy className="size-3 opacity-50" />}
      </button>
    );
  }
  if (DATE_RE.test(text)) return <span className="whitespace-nowrap">{formatDate(text)}</span>;
  return <>{text}</>;
}

export function PlatformConsole() {
  const [resource, setResource] = useState<Resource>('organizations');
  const [account, setAccount] = useState('');
  const [offset, setOffset] = useState(0);
  const [rows, setRows] = useState<Row[]>([]);
  const [orgOptions, setOrgOptions] = useState<{ id: string; name: string }[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const [name, setName] = useState('');
  const [target, setTarget] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteUrl, setInviteUrl] = useState('');
  const [notice, setNotice] = useState('');
  const [setting, setSetting] = useState('maintenance_notice');
  const [key, setKey] = useState('');
  const [permissionName, setPermissionName] = useState('');
  const [description, setDescription] = useState('');
  const [delegable, setDelegable] = useState(true);
  const [platformOnly, setPlatformOnly] = useState(false);

  // Load the organization list once for the filter dropdown — names instead
  // of pasted UUIDs.
  useEffect(() => {
    fetch('/api/platform?resource=organizations&limit=100&offset=0', { cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) return;
        const body = await response.json();
        setOrgOptions(
          (body.data as Row[]).map((row) => ({ id: String(row.id), name: String(row.name) }))
        );
      })
      .catch(() => {});
  }, [revision]);

  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    setError('');
    const params = new URLSearchParams({
      resource,
      limit: '100',
      offset: String(offset),
    });
    if (account) params.set('account_id', account);
    fetch(`/api/platform?${params}`, {
      cache: 'no-store',
      signal: controller.signal,
    })
      .then(async (response) => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || 'Platform read failed');
        setRows(body.data);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [resource, account, offset, revision]);

  async function mutate(
    action: string,
    accountId: string | null,
    userId: string | null,
    payload: object = {}
  ) {
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/platform', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          account_id: accountId,
          target: userId,
          payload,
        }),
      });
      const body = await response.json();
      if (!response.ok)
        throw new Error(body.error || 'Platform operation failed');
      if (action === 'transfer_owner') {
        window.location.assign('/login');
        return;
      }
      if (body.url) setInviteUrl(body.url);
      setRevision((value) => value + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Platform operation failed');
    } finally {
      setBusy(false);
    }
  }

  const columns = useMemo(
    () => (rows.length ? Object.keys(rows[0]).filter((k) => k !== 'details') : []),
    [rows]
  );
  const filteredOrgName = account
    ? orgOptions.find((o) => o.id === account)?.name
    : null;

  async function enterWorkspace(accountId: string) {
    setError('');
    const response = await fetch('/api/platform/workspace', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ account_id: accountId }),
    });
    if (response.ok) {
      window.location.assign('/dashboard');
    } else {
      const body = await response.json().catch(() => ({}));
      setError(body.error || 'Could not enter workspace');
    }
  }

  async function disconnectLine(accountId: string, configId: string) {
    setError('');
    const response = await fetch('/api/platform/lines/disconnect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ account_id: accountId, config_id: configId }),
    });
    if (response.ok) {
      setRevision((value) => value + 1);
    } else {
      const body = await response.json().catch(() => ({}));
      setError(body.error || 'Disconnect failed');
    }
  }

  const meta = RESOURCE_META[resource];

  return (
    <main className="mx-auto max-w-7xl space-y-6 p-4 sm:p-8">
      <header className="flex flex-wrap items-start justify-between gap-4 border-b pb-5">
        <div>
          <p className="text-muted-foreground text-xs tracking-widest uppercase">
            Platform governance
          </p>
          <h1 className="mt-2 text-3xl font-semibold tracking-tight">
            Organizations &amp; access
          </h1>
          <p className="text-muted-foreground mt-2 max-w-2xl text-sm">
            Read-only tenant insight. Every read and platform change is audited.
            Tenant permissions and line grants cannot be changed here.
          </p>
        </div>
        <Button
          variant="outline"
          onClick={async () => {
            await createClient().auth.signOut();
            window.location.assign('/login');
          }}
        >
          Sign out
        </Button>
      </header>

      <nav aria-label="Platform resources" className="flex flex-wrap gap-1.5">
        {resources.map((item) => {
          const Icon = RESOURCE_META[item].icon;
          const active = item === resource;
          return (
            <button
              key={item}
              type="button"
              onClick={() => {
                setResource(item);
                setOffset(0);
              }}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
                active
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground'
              }`}
            >
              <Icon className="size-3.5" />
              {item.charAt(0).toUpperCase() + item.slice(1)}
            </button>
          );
        })}
      </nav>

      <section className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold capitalize">{resource}</h2>
          <p className="text-muted-foreground text-sm">{meta.blurb}</p>
        </div>
        <div className="flex items-center gap-2">
          <label htmlFor="org-filter" className="text-muted-foreground text-sm">
            Organization
          </label>
          <select
            id="org-filter"
            className="bg-background rounded-md border px-2.5 py-1.5 text-sm"
            value={account}
            onChange={(e) => {
              setAccount(e.target.value);
              setOffset(0);
            }}
          >
            <option value="">All organizations</option>
            {orgOptions.map((org) => (
              <option key={org.id} value={org.id}>
                {org.name}
              </option>
            ))}
          </select>
          {filteredOrgName && (
            <Badge variant="secondary" className="max-w-48 truncate">
              {filteredOrgName}
            </Badge>
          )}
        </div>
      </section>

      {error && (
        <p
          role="alert"
          className="border-destructive text-destructive rounded-md border p-3 text-sm"
        >
          {error}
        </p>
      )}

      {resource === 'organizations' && (
        <Card>
          <CardHeader>
            <CardTitle>Onboard a client organization</CardTitle>
            <CardDescription>
              Creates the organization shell and emails its future Owner a
              one-time invitation link. The organization starts empty.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <form
              className="grid gap-3 sm:grid-cols-[1fr_1fr_auto]"
              onSubmit={(e) => {
                e.preventDefault();
                setInviteUrl('');
                void mutate('invite_organization', null, null, {
                  name,
                  email: inviteEmail,
                });
              }}
            >
              <label className="text-sm">
                <span className="text-muted-foreground mb-1 block">Organization name</span>
                <Input
                  required
                  maxLength={80}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Acme Industries"
                />
              </label>
              <label className="text-sm">
                <span className="text-muted-foreground mb-1 block">Client owner email</span>
                <Input
                  required
                  type="email"
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  placeholder="owner@client.com"
                />
              </label>
              <Button type="submit" className="self-end" disabled={busy}>
                Create &amp; invite owner
              </Button>
            </form>
            {inviteUrl && (
              <div className="rounded-xl border border-green-600/40 bg-green-500/10 p-4 text-sm">
                <p className="font-medium">
                  Invitation created — send this one-time link to the client
                  owner. It is shown once and expires in 7 days.
                </p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <code className="bg-background max-w-full overflow-x-auto rounded border px-2 py-1 text-xs break-all">
                    {inviteUrl}
                  </code>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => void navigator.clipboard.writeText(inviteUrl)}
                  >
                    Copy
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => setInviteUrl('')}
                  >
                    Dismiss
                  </Button>
                </div>
              </div>
            )}
            <details className="text-muted-foreground text-sm">
              <summary className="cursor-pointer">
                Legacy: create with an existing pending user UUID
              </summary>
              <form
                className="mt-3 grid gap-3 rounded-xl border p-4 sm:grid-cols-[1fr_1fr_auto]"
                onSubmit={(e) => {
                  e.preventDefault();
                  void mutate('create_organization', null, target, { name });
                }}
              >
                <label className="text-sm">
                  <span className="text-muted-foreground mb-1 block">Organization name</span>
                  <Input
                    maxLength={80}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>
                <label className="text-sm">
                  <span className="text-muted-foreground mb-1 block">Initial Owner user ID</span>
                  <Input
                    required
                    value={target}
                    onChange={(e) => setTarget(e.target.value)}
                    placeholder="Pending user's UUID"
                  />
                </label>
                <Button type="submit" className="self-end" disabled={busy} variant="outline">
                  Create directly
                </Button>
              </form>
            </details>
          </CardContent>
        </Card>
      )}

      {resource === 'members' && (
        <Card>
          <CardHeader>
            <CardTitle>Appoint an organization Admin</CardTitle>
            <CardDescription>
              Requires the organization filter above. The user must be pending
              or already a member of that organization.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form
              className="flex flex-wrap items-end gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                if (window.confirm('Appoint this user as an Org Admin?'))
                  void mutate('appoint_admin', account, target);
              }}
            >
              <label className="flex-1 text-sm">
                <span className="text-muted-foreground mb-1 block">User UUID</span>
                <Input
                  required
                  value={target}
                  onChange={(e) => setTarget(e.target.value)}
                  placeholder="Pending or same-organization user UUID"
                />
              </label>
              <Button type="submit" disabled={busy || !account}>
                Appoint Org Admin
              </Button>
            </form>
          </CardContent>
        </Card>
      )}

      {resource === 'registry' && (
        <Card>
          <CardHeader>
            <CardTitle>Permission definition</CardTitle>
            <CardDescription>
              Registry changes apply platform-wide. Non-delegable and
              platform-only keys never reach organization roles.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                const [module, action] = key.split('.');
                void mutate('registry', null, null, {
                  key,
                  module,
                  action,
                  name: permissionName,
                  description,
                  delegable: platformOnly ? false : delegable,
                  platform_only: platformOnly,
                });
              }}
            >
              <div className="grid gap-3 sm:grid-cols-3">
                <label className="block text-sm">
                  <span className="text-muted-foreground mb-1 block">Key (module.action)</span>
                  <Input
                    required
                    pattern="[a-z_]+[.][a-z_]+"
                    value={key}
                    onChange={(e) => setKey(e.target.value)}
                  />
                </label>
                <label className="block text-sm">
                  <span className="text-muted-foreground mb-1 block">Display name</span>
                  <Input
                    required
                    value={permissionName}
                    onChange={(e) => setPermissionName(e.target.value)}
                  />
                </label>
                <label className="block text-sm">
                  <span className="text-muted-foreground mb-1 block">Description</span>
                  <Input
                    required
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                  />
                </label>
              </div>
              <label className="mr-4 inline-flex gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={platformOnly}
                  onChange={(e) => setPlatformOnly(e.target.checked)}
                />
                Platform only
              </label>
              <label className="inline-flex gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={!platformOnly && delegable}
                  disabled={platformOnly}
                  onChange={(e) => setDelegable(e.target.checked)}
                />
                Delegable
              </label>
              <div>
                <Button type="submit" disabled={busy}>
                  Save permission definition
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}

      {resource === 'settings' && (
        <Card>
          <CardHeader>
            <CardTitle>Global settings</CardTitle>
            <CardDescription>
              Applied to every organization on the platform.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                void mutate('settings', null, null, {
                  key: setting,
                  value: notice,
                });
              }}
            >
              <label className="block text-sm">
                <span className="text-muted-foreground mb-1 block">Setting</span>
                <select
                  className="bg-background rounded-md border px-2.5 py-2 text-sm"
                  value={setting}
                  onChange={(e) => setSetting(e.target.value)}
                >
                  <option value="maintenance_notice">Maintenance notice</option>
                  <option value="support_url">Support URL</option>
                </select>
              </label>
              <Input
                aria-label="Setting value"
                value={notice}
                maxLength={2000}
                onChange={(e) => setNotice(e.target.value)}
              />
              <Button type="submit" disabled={busy}>
                Save global setting
              </Button>
            </form>
          </CardContent>
        </Card>
      )}

      <div className="overflow-hidden rounded-xl border">
        <div className="text-muted-foreground flex items-center justify-between border-b px-4 py-2 text-xs">
          <span>
            {busy ? (
              <span className="inline-flex items-center gap-1.5">
                <Loader2 className="size-3 animate-spin" /> Loading audited read model…
              </span>
            ) : (
              `${rows.length} record${rows.length === 1 ? '' : 's'} on this page`
            )}
          </span>
          <span className="capitalize">{resource} · audited read</span>
        </div>
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/50 hover:bg-muted/50">
              {columns.map((column) => (
                <TableHead className="font-medium whitespace-nowrap" key={column}>
                  {column.replaceAll('_', ' ')}
                </TableHead>
              ))}
              {['organizations', 'members', 'lines'].includes(resource) && (
                <TableHead className="text-right">Actions</TableHead>
              )}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row, index) => (
              <TableRow key={String(row.id || row.user_id || row.key || index)}>
                {columns.map((column) => (
                  <TableCell className="max-w-md break-words" key={column}>
                    <Cell column={column} value={row[column]} />
                  </TableCell>
                ))}
                {resource === 'organizations' && (
                  <TableCell className="text-right">
                    <div className="flex flex-wrap justify-end gap-2">
                      <Button
                        size="sm"
                        disabled={busy}
                        onClick={() => void enterWorkspace(String(row.id))}
                      >
                        <LogIn className="size-3.5" />
                        Enter workspace
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => {
                          if (
                            window.confirm(
                              `${row.status === 'active' ? 'Suspend' : 'Reactivate'} ${row.name}?`
                            )
                          )
                            void mutate('status', String(row.id), null, {
                              status:
                                row.status === 'active' ? 'suspended' : 'active',
                            });
                        }}
                      >
                        {row.status === 'active' ? (
                          <>
                            <PauseCircle className="size-3.5" /> Suspend
                          </>
                        ) : (
                          <>
                            <PlayCircle className="size-3.5" /> Reactivate
                          </>
                        )}
                      </Button>
                    </div>
                  </TableCell>
                )}
                {resource === 'lines' && (
                  <TableCell className="text-right">
                    {row.status === 'disconnected' ? (
                      <span className="text-muted-foreground text-xs">Disconnected</span>
                    ) : (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={async () => {
                          if (
                            !window.confirm(
                              `Disconnect ${row.display_phone_number || row.phone_number_id} from this organization? In-use lines are marked disconnected; unused lines are removed.`
                            )
                          )
                            return;
                          await disconnectLine(String(row.account_id), String(row.id));
                        }}
                      >
                        <Unplug className="size-3.5" />
                        Disconnect
                      </Button>
                    )}
                  </TableCell>
                )}
                {resource === 'members' && (
                  <TableCell className="text-right">
                    {row.membership_role === 'admin' ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => {
                          if (
                            window.confirm(
                              'Change this Admin status? The last active Admin is protected.'
                            )
                          )
                            void mutate(
                              'admin_status',
                              String(row.account_id),
                              String(row.user_id),
                              {
                                status:
                                  row.status === 'active'
                                    ? 'deactivated'
                                    : 'active',
                              }
                            );
                        }}
                      >
                        {row.status === 'active'
                          ? 'Deactivate Admin'
                          : 'Reactivate Admin'}
                      </Button>
                    ) : (
                      <span className="text-muted-foreground text-xs">Read only</span>
                    )}
                  </TableCell>
                )}
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {!rows.length && !busy && (
          <p className="text-muted-foreground p-8 text-center text-sm">
            No records in this read model.
          </p>
        )}
      </div>

      <footer className="flex flex-wrap items-center justify-between gap-3">
        <Button
          variant="outline"
          disabled={offset === 0 || busy}
          onClick={() => setOffset(Math.max(0, offset - 100))}
        >
          Previous
        </Button>
        <span className="text-muted-foreground text-sm">
          Page {Math.floor(offset / 100) + 1} · {rows.length} records
        </span>
        <Button
          variant="outline"
          disabled={rows.length < 100 || busy}
          onClick={() => setOffset(offset + 100)}
        >
          Next
        </Button>
      </footer>
    </main>
  );
}
