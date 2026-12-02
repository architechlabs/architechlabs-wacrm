'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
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
type Row = Record<string, string | boolean | number | null>;

export function PlatformConsole() {
  const [resource, setResource] =
    useState<(typeof resources)[number]>('organizations');
  const [account, setAccount] = useState('');
  const [accountFilter, setAccountFilter] = useState('');
  const [offset, setOffset] = useState(0);
  const [rows, setRows] = useState<Row[]>([]);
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

  const columns = rows.length
    ? Object.keys(rows[0]).filter((key) => key !== 'details')
    : [];
  return (
    <main className="mx-auto max-w-7xl space-y-6 p-4 sm:p-8">
      <header className="flex flex-wrap items-start justify-between gap-4 border-b pb-5">
        <div>
          <p className="text-muted-foreground text-xs tracking-widest uppercase">
            Platform governance
          </p>
          <h1 className="mt-2 text-3xl font-semibold tracking-tight">
            Organizations & access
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
      <nav aria-label="Platform resources" className="flex flex-wrap gap-2">
        {resources.map((item) => (
          <Button
            key={item}
            variant={item === resource ? 'default' : 'outline'}
            onClick={() => {
              setResource(item);
              setOffset(0);
            }}
          >
            {item.charAt(0).toUpperCase() + item.slice(1)}
          </Button>
        ))}
      </nav>
      <form
        className="flex max-w-2xl items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setAccount(accountFilter);
          setOffset(0);
        }}
      >
        <label className="block flex-1 text-sm">
          Organization filter (optional UUID)
          <Input
            value={accountFilter}
            pattern="[0-9a-fA-F-]{36}"
            onChange={(e) => setAccountFilter(e.target.value)}
            placeholder="All organizations"
          />
        </label>
        <Button type="submit" variant="outline">
          Apply filter
        </Button>
      </form>
      {error && (
        <p
          role="alert"
          className="border-destructive text-destructive rounded-md border p-3 text-sm"
        >
          {error}
        </p>
      )}
      {busy && (
        <p role="status" className="text-muted-foreground text-sm">
          Loading audited read model...
        </p>
      )}
      {resource === 'organizations' && (
        <div className="space-y-3">
          <form
            className="bg-card grid gap-3 rounded-xl border p-4 sm:grid-cols-3"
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
              Organization name
              <Input
                required
                maxLength={80}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label className="text-sm">
              Client owner email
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
              className="mt-2 grid gap-3 rounded-xl border p-4 sm:grid-cols-3"
              onSubmit={(e) => {
                e.preventDefault();
                void mutate('create_organization', null, target, { name });
              }}
            >
              <label className="text-sm">
                Organization name
                <Input
                  maxLength={80}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
              <label className="text-sm">
                Initial Owner user ID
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
        </div>
      )}
      {resource === 'members' && (
        <form
          className="flex flex-wrap items-end gap-3 rounded-xl border p-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (window.confirm('Appoint this user as an Org Admin?'))
              void mutate('appoint_admin', account, target);
          }}
        >
          <label className="flex-1 text-sm">
            Appoint Admin in filtered organization
            <Input
              required
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              placeholder="Pending or same-organization user UUID"
            />
          </label>
          <Button type="submit" disabled={busy || !account}>Appoint Org Admin</Button>
        </form>
      )}
      {resource === 'registry' && (
        <form
          className="space-y-3 rounded-xl border p-4"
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
          <h2 className="font-semibold">Permission definition</h2>
          <label className="block text-sm">
            Key (module.action)
            <Input
              required
              pattern="[a-z_]+[.][a-z_]+"
              value={key}
              onChange={(e) => setKey(e.target.value)}
            />
          </label>
          <label className="block text-sm">
            Display name
            <Input
              required
              value={permissionName}
              onChange={(e) => setPermissionName(e.target.value)}
            />
          </label>
          <label className="block text-sm">
            Description
            <Input
              required
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </label>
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
            <Button type="submit" disabled={busy}>Save permission definition</Button>
          </div>
        </form>
      )}
      {resource === 'settings' && (
        <form
          className="space-y-3 rounded-xl border p-4"
          onSubmit={(e) => {
            e.preventDefault();
            void mutate('settings', null, null, {
              key: setting,
              value: notice,
            });
          }}
        >
          <label className="block text-sm">
            Setting
            <select
              className="bg-background ml-3 rounded-md border p-2"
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
          <Button type="submit" disabled={busy}>Save global setting</Button>
        </form>
      )}
      <div className="overflow-x-auto rounded-xl border">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">{resource} audited read model</caption>
          <thead className="bg-muted">
            <tr>
              {columns.map((column) => (
                <th className="p-3 font-medium whitespace-nowrap" key={column}>
                  {column.replaceAll('_', ' ')}
                </th>
              ))}
              {['organizations', 'members', 'lines'].includes(resource) && (
                <th className="p-3">Action</th>
              )}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr
                className="border-t"
                key={String(row.id || row.user_id || row.key || index)}
              >
                {columns.map((column) => (
                  <td className="max-w-md p-3 break-words" key={column}>
                    {row[column] === null ? '—' : String(row[column])}
                  </td>
                ))}
                {resource === 'organizations' && (
                  <td className="p-3">
                    <div className="flex flex-wrap gap-2">
                      <Button
                        disabled={busy}
                        onClick={async () => {
                          setError('');
                          const response = await fetch(
                            '/api/platform/workspace',
                            {
                              method: 'POST',
                              headers: { 'Content-Type': 'application/json' },
                              body: JSON.stringify({ account_id: row.id }),
                            }
                          );
                          if (response.ok) {
                            window.location.assign('/dashboard');
                          } else {
                            const body = await response.json().catch(() => ({}));
                            setError(body.error || 'Could not enter workspace');
                          }
                        }}
                      >
                        Enter workspace
                      </Button>
                      <Button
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
                        {row.status === 'active' ? 'Suspend' : 'Reactivate'}
                      </Button>
                    </div>
                  </td>
                )}
                {resource === 'lines' && (
                  <td className="p-3">
                    {row.status === 'disconnected' ? (
                      'Disconnected'
                    ) : (
                      <Button
                        variant="outline"
                        disabled={busy}
                        onClick={async () => {
                          if (
                            !window.confirm(
                              `Disconnect ${row.display_phone_number || row.phone_number_id} from this organization? In-use lines are marked disconnected; unused lines are removed.`
                            )
                          )
                            return;
                          setError('');
                          const response = await fetch(
                            '/api/platform/lines/disconnect',
                            {
                              method: 'POST',
                              headers: { 'Content-Type': 'application/json' },
                              body: JSON.stringify({
                                account_id: row.account_id,
                                config_id: row.id,
                              }),
                            }
                          );
                          if (response.ok) {
                            setRevision((value) => value + 1);
                          } else {
                            const body = await response.json().catch(() => ({}));
                            setError(body.error || 'Disconnect failed');
                          }
                        }}
                      >
                        Disconnect
                      </Button>
                    )}
                  </td>
                )}
                {resource === 'members' && (
                  <td className="p-3">
                    {row.membership_role === 'admin' ? (
                      <Button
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
                      'Read only'
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length && (
          <p className="text-muted-foreground p-5 text-sm">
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
      <details className="rounded-md border p-4">
        <summary className="cursor-pointer text-sm font-medium">
          Transfer Platform Owner
        </summary>
        <p className="text-muted-foreground my-3 text-sm">
          The recipient must be a pending user with no organization membership.
          You immediately lose platform access.
        </p>
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => {
            const next = window.prompt('New Platform Owner user UUID');
            if (
              next &&
              window.confirm(
                'Transfer platform ownership and lose your current platform access?'
              )
            )
              void mutate('transfer_owner', null, next);
          }}
        >
          Transfer ownership
        </Button>
      </details>
    </main>
  );
}
