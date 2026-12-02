'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '@/hooks/use-auth';
import { usePermission } from '@/hooks/use-permission';
import {
  canDelegatePermission,
  hasSessionLine,
} from '@/lib/auth/permission-model';
import type { PermissionDefinition } from '@/lib/auth/permission-registry';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

type Role = {
  id: string;
  account_id: string | null;
  name: string;
  description: string;
  permissions: string[];
};
type Member = {
  user_id: string;
  full_name: string;
  email: string;
  membership_role: string;
  role_id: string | null;
  status: string;
  effective_permissions: string[];
  line_ids: string[];
  overrides: { permission_key: string; effect: string }[];
};
type Line = {
  id: string;
  display_phone_number: string | null;
  phone_number_id: string;
};
type Invitation = {
  id: string;
  email: string | null;
  membership_role: string;
  expires_at: string;
  accepted_at: string | null;
  revoked_at: string | null;
};
type Audit = {
  id: string;
  action: string;
  actor_kind: string;
  created_at: string;
  row_count: number | null;
};
type Pane = 'members' | 'roles' | 'invitations' | 'audit';

async function read<T>(
  resource: string,
  offset = 0,
  signal?: AbortSignal
): Promise<T[]> {
  const response = await fetch(
    `/api/account/access?resource=${resource}&limit=100&offset=${offset}`,
    { cache: 'no-store', signal }
  );
  const body = await response.json();
  if (!response.ok)
    throw new Error(body.error || 'Could not load access settings');
  return body.data;
}

export function OrganizationAccess() {
  const { access, user, refreshProfile } = useAuth();
  const canManage = usePermission('members.permissions');
  const canInvite = usePermission('members.invite');
  const canDeactivate = usePermission('members.deactivate');
  const canAudit = usePermission('settings.view');
  const [pane, setPane] = useState<Pane>('members');
  const [offset, setOffset] = useState(0);
  const [members, setMembers] = useState<Member[]>([]);
  const [roles, setRoles] = useState<Role[]>([]);
  const [lines, setLines] = useState<Line[]>([]);
  const [registry, setRegistry] = useState<PermissionDefinition[]>([]);
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [audit, setAudit] = useState<Audit[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const [target, setTarget] = useState<Member | null>(null);
  const [selectedRole, setSelectedRole] = useState('');
  const [grants, setGrants] = useState<string[]>([]);
  const [overrides, setOverrides] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState<Role | null | undefined>(undefined);
  const [roleName, setRoleName] = useState('');
  const [description, setDescription] = useState('');
  const [keys, setKeys] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const [email, setEmail] = useState('');
  const [invitationRole, setInvitationRole] = useState('');
  const [invitationLines, setInvitationLines] = useState<string[]>([]);
  const [inviteUrl, setInviteUrl] = useState('');
  const modules = useMemo(
    () => Array.from(new Set(registry.map((p) => p.module))),
    [registry]
  );
  const readonlyRole = editing?.account_id === null;

  useEffect(() => {
    const controller = new AbortController();
    setError('');
    setBusy(true);
    Promise.all([
      read<PermissionDefinition>('registry', 0, controller.signal).then(
        setRegistry
      ),
      read<Role>('roles', 0, controller.signal).then(setRoles),
      canManage || canInvite
        ? read<Line>('lines', 0, controller.signal).then(setLines)
        : Promise.resolve(),
      pane === 'members'
        ? read<Member>('members', offset, controller.signal).then((rows) => {
            setMembers(rows);
            setTarget((current) =>
              current
                ? rows.find((row) => row.user_id === current.user_id) || null
                : null
            );
          })
        : pane === 'invitations'
          ? read<Invitation>('invitations', offset, controller.signal).then(
              setInvitations
            )
          : pane === 'audit'
            ? read<Audit>('audit', offset, controller.signal).then(setAudit)
            : Promise.resolve(),
    ])
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [pane, offset, revision, canManage, canInvite]);

  const mutate = useCallback(
    async (action: string, id: string | null, payload: object = {}) => {
      setBusy(true);
      setError('');
      try {
        const response = await fetch('/api/account/access', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action, target: id, payload }),
        });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || 'Access change failed');
        if (body.url) setInviteUrl(body.url);
        setRevision((value) => value + 1);
        await refreshProfile();
        return true;
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Access change failed');
        return false;
      } finally {
        setBusy(false);
      }
    },
    [refreshProfile]
  );

  const selectMember = (member: Member) => {
    setTarget(member);
    setSelectedRole(member.role_id || '');
    setGrants(member.line_ids);
    setOverrides(
      Object.fromEntries(
        member.overrides.map((o) => [o.permission_key, o.effect])
      )
    );
  };
  const editRole = (role: Role | null) => {
    setEditing(role);
    setRoleName(role?.name || '');
    setDescription(role?.description || '');
    setKeys(role?.permissions || []);
    setSearch('');
  };
  const checkbox = (current: string[], value: string) =>
    current.includes(value)
      ? current.filter((v) => v !== value)
      : [...current, value];
  const isOwner = access?.membership?.membership_role === 'owner';
  // Member rows are editable by anyone with members.permissions. Admin rows
  // only by the Owner. The Owner row itself never — ownership moves only
  // through an explicit transfer.
  const memberWritable =
    canManage &&
    !!target &&
    target.user_id !== user?.id &&
    (target.membership_role === 'member' ||
      (target.membership_role === 'admin' && isOwner));
  const rowCount =
    pane === 'members'
      ? members.length
      : pane === 'roles'
        ? roles.length
        : pane === 'invitations'
          ? invitations.length
          : audit.length;
  const linePicker = (
    current: string[],
    change: (value: string[]) => void,
    disabled = false
  ) => (
    <fieldset className="space-y-2 rounded-md border p-3">
      <legend className="px-1 text-sm font-medium">WhatsApp line access</legend>
      {lines.length === 0 && (
        <p className="text-muted-foreground text-sm">
          No delegable lines available.
        </p>
      )}
      {lines.map((line) => (
        <label key={line.id} className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={current.includes(line.id)}
            disabled={disabled || !hasSessionLine(access, line.id)}
            onChange={() => change(checkbox(current, line.id))}
          />
          {line.display_phone_number || line.phone_number_id}
        </label>
      ))}
      <p className="text-muted-foreground text-xs">
        Line access does not grant permission to send. New lines are not granted
        automatically.
      </p>
    </fieldset>
  );

  return (
    <section className="bg-card space-y-5 rounded-xl border p-5">
      <header>
        <h2 className="text-lg font-semibold">Organization access</h2>
        <p className="text-muted-foreground text-sm">
          Roles, individual permissions and WhatsApp line grants. Every change
          is audited.
        </p>
      </header>
      <nav className="flex flex-wrap gap-2" aria-label="Access settings">
        {(
          [
            'members',
            'roles',
            'invitations',
            ...(canAudit ? ['audit'] : []),
          ] as Pane[]
        ).map((tab) => (
          <Button
            key={tab}
            variant={tab === pane ? 'default' : 'outline'}
            onClick={() => {
              setPane(tab);
              setOffset(0);
              setTarget(null);
              setEditing(undefined);
            }}
          >
            {tab.charAt(0).toUpperCase() + tab.slice(1)}
          </Button>
        ))}
      </nav>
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
          Updating access settings...
        </p>
      )}
      {pane === 'members' && (
        <div className="space-y-2">
          {members.map((member) => (
            <button
              key={member.user_id}
              type="button"
              className="hover:bg-muted flex w-full flex-wrap justify-between gap-2 rounded-md border p-3 text-left"
              onClick={() => selectMember(member)}
            >
              <span>
                <strong>{member.full_name || member.email}</strong>
                <span className="text-muted-foreground block text-sm">
                  {member.email}
                </span>
              </span>
              <span className="text-sm">
                {member.membership_role} · {member.status}
              </span>
            </button>
          ))}
        </div>
      )}
      {pane === 'members' && target && (
        <section
          aria-label="Member access editor"
          className="space-y-4 border-t pt-4"
        >
          <div className="flex justify-between gap-2">
            <h3 className="font-semibold">
              {target.full_name || target.email}
            </h3>
            <Button variant="outline" onClick={() => setTarget(null)}>
              Close
            </Button>
          </div>
          {!memberWritable && (
            <p className="text-muted-foreground text-sm">
              {target.membership_role === 'owner'
                ? 'The Owner is the highest authority. Ownership moves only through an explicit transfer.'
                : target.membership_role === 'admin'
                  ? 'Org Admin changes are controlled by the Owner.'
                  : 'Self-access cannot be changed.'}
            </p>
          )}
          <label className="block text-sm">
            Assigned role
            <select
              aria-label="Assigned role"
              className="bg-background mt-1 w-full rounded-md border p-2"
              disabled={!memberWritable || busy}
              value={selectedRole}
              onChange={(e) => setSelectedRole(e.target.value)}
            >
              <option value="">Select a role</option>
              {roles.map((role) => (
                <option key={role.id} value={role.id}>
                  {role.name}
                </option>
              ))}
            </select>
          </label>
          <Button
            disabled={!memberWritable || !selectedRole || busy}
            onClick={() =>
              void mutate('role', target.user_id, {
                membership_role: 'member',
                role_id: selectedRole,
              })
            }
          >
            Save role
          </Button>
          {linePicker(grants, setGrants, !memberWritable || busy)}
          <Button
            disabled={!memberWritable || busy}
            onClick={() =>
              void mutate('lines', target.user_id, { line_ids: grants })
            }
          >
            Save line grants
          </Button>
          <details>
            <summary className="cursor-pointer font-medium">
              Individual permission overrides
            </summary>
            <div className="mt-3 grid gap-2">
              {registry.map((permission) => (
                <label
                  key={permission.key}
                  className="grid gap-1 rounded-md border p-2 sm:grid-cols-[1fr_130px]"
                >
                  <span className="text-sm">
                    {permission.name}
                    <span className="text-muted-foreground block text-xs">
                      {permission.description}
                    </span>
                  </span>
                  <select
                    aria-label={permission.name}
                    className="bg-background rounded-md border p-1"
                    value={overrides[permission.key] || 'inherit'}
                    disabled={
                      !memberWritable ||
                      busy ||
                      !canDelegatePermission(access, permission)
                    }
                    onChange={(e) =>
                      setOverrides({
                        ...overrides,
                        [permission.key]: e.target.value,
                      })
                    }
                  >
                    <option value="inherit">Inherit role</option>
                    <option value="grant">Grant</option>
                    <option value="deny">Deny</option>
                  </select>
                </label>
              ))}
            </div>
            <Button
              className="mt-3"
              disabled={!memberWritable || busy}
              onClick={() =>
                void mutate('overrides', target.user_id, {
                  overrides: Object.entries(overrides)
                    .filter(([, effect]) => effect !== 'inherit')
                    .map(([permission_key, effect]) => ({
                      permission_key,
                      effect,
                    })),
                })
              }
            >
              Save overrides
            </Button>
          </details>
          <details>
            <summary className="cursor-pointer text-sm">
              Effective permissions ({target.effective_permissions.length})
            </summary>
            <ul className="mt-2 grid gap-1 text-xs sm:grid-cols-2">
              {target.effective_permissions.map((key) => (
                <li key={key}>{key}</li>
              ))}
            </ul>
          </details>
          <Button
            variant="outline"
            disabled={
              !canDeactivate ||
              target.user_id === user?.id ||
              target.membership_role === 'owner' ||
              (target.membership_role === 'admin' && !isOwner) ||
              busy
            }
            onClick={() => {
              if (
                window.confirm(`Change membership status for ${target.email}?`)
              )
                void mutate('status', target.user_id, {
                  status: target.status === 'active' ? 'deactivated' : 'active',
                });
            }}
          >
            {target.status === 'active'
              ? 'Deactivate member'
              : 'Reactivate member'}
          </Button>
          {isOwner && target.user_id !== user?.id && target.status === 'active' && (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                if (
                  window.confirm(
                    `Transfer ownership to ${target.email}? You will become an Org Admin and ${target.full_name || target.email} will become the Owner. This cannot be undone by an Admin.`
                  )
                ) {
                  setBusy(true);
                  setError('');
                  void fetch('/api/account/transfer-ownership', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ newOwnerUserId: target.user_id }),
                  })
                    .then(async (response) => {
                      const body = await response.json();
                      if (!response.ok)
                        throw new Error(body.error || 'Ownership transfer failed');
                      setRevision((value) => value + 1);
                      return refreshProfile();
                    })
                    .catch((e: unknown) =>
                      setError(e instanceof Error ? e.message : 'Ownership transfer failed')
                    )
                    .finally(() => setBusy(false));
                }
              }}
            >
              Transfer ownership
            </Button>
          )}
        </section>
      )}
      {pane === 'roles' && (
        <div className="space-y-3">
          {canManage && (
            <Button onClick={() => editRole(null)}>Create custom role</Button>
          )}
          {roles.map((role) => (
            <div
              key={role.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3"
            >
              <div>
                <strong>{role.name}</strong>
                <p className="text-muted-foreground text-sm">
                  {role.account_id ? 'Custom role' : 'Built-in preset'} ·{' '}
                  {role.permissions.length} permissions
                </p>
              </div>
              <div className="flex gap-2">
                <Button variant="outline" onClick={() => editRole(role)}>
                  View / edit
                </Button>
                {canManage && (
                  <Button
                    variant="outline"
                    onClick={() => {
                      editRole(null);
                      setRoleName(`${role.name} copy`);
                      setDescription(role.description);
                      setKeys(
                        role.permissions.filter((key) =>
                          registry.some(
                            (p) =>
                              p.key === key && canDelegatePermission(access, p)
                          )
                        )
                      );
                    }}
                  >
                    Copy as custom
                  </Button>
                )}
              </div>
            </div>
          ))}
          {editing !== undefined && (
            <form
              className="space-y-3 border-t pt-4"
              onSubmit={async (e) => {
                e.preventDefault();
                if (
                  await mutate('save_role', editing?.id || null, {
                    name: roleName,
                    description,
                    permissions: keys,
                  })
                )
                  setEditing(undefined);
              }}
            >
              <label className="block text-sm">
                Role name
                <Input
                  required
                  maxLength={80}
                  value={roleName}
                  disabled={readonlyRole || !canManage}
                  onChange={(e) => setRoleName(e.target.value)}
                />
              </label>
              <label className="block text-sm">
                Description
                <Input
                  maxLength={1000}
                  value={description}
                  disabled={readonlyRole || !canManage}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </label>
              <Input
                placeholder="Search permissions"
                aria-label="Search permissions"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              {modules.map((module) => {
                const permissions = registry.filter(
                  (p) =>
                    p.module === module &&
                    `${p.name} ${p.description} ${p.key}`
                      .toLowerCase()
                      .includes(search.toLowerCase())
                );
                if (!permissions.length) return null;
                const available: string[] = permissions
                  .filter((p) => canDelegatePermission(access, p))
                  .map((p) => p.key);
                return (
                  <fieldset
                    key={module}
                    className="space-y-2 rounded-md border p-3"
                  >
                    <legend className="px-1 font-medium">{module}</legend>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={readonlyRole || !canManage}
                      onClick={() =>
                        setKeys((current) =>
                          available.every((key) => current.includes(key))
                            ? current.filter((key) => !available.includes(key))
                            : Array.from(new Set([...current, ...available]))
                        )
                      }
                    >
                      Toggle module
                    </Button>
                    {permissions.map((p) => (
                      <label
                        key={p.key}
                        className="flex items-start gap-2 text-sm"
                      >
                        <input
                          type="checkbox"
                          className="mt-1"
                          checked={keys.includes(p.key)}
                          disabled={
                            readonlyRole ||
                            !canManage ||
                            !canDelegatePermission(access, p)
                          }
                          onChange={() => setKeys(checkbox(keys, p.key))}
                        />
                        <span>
                          {p.name}
                          <span className="text-muted-foreground block text-xs">
                            {p.description}
                          </span>
                        </span>
                      </label>
                    ))}
                  </fieldset>
                );
              })}
              <p className="text-muted-foreground text-xs">
                {keys.length} permissions selected. Individual denies still take
                precedence.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="submit"
                  disabled={readonlyRole || !canManage || busy}
                >
                  Save role
                </Button>
                {editing?.account_id && canManage && (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={async () => {
                      if (
                        window.confirm('Delete this unused custom role?') &&
                        (await mutate('delete_role', editing.id))
                      )
                        setEditing(undefined);
                    }}
                  >
                    Delete unused role
                  </Button>
                )}
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setEditing(undefined)}
                >
                  Close editor
                </Button>
              </div>
            </form>
          )}
        </div>
      )}
      {pane === 'invitations' && (
        <div className="space-y-4">
          {canInvite && (
            <form
              className="space-y-3 rounded-md border p-3"
              onSubmit={(e) => {
                e.preventDefault();
                setInviteUrl('');
                void mutate('invite', null, {
                  email,
                  role_id: invitationRole,
                  membership_role: 'member',
                  line_ids: invitationLines,
                });
              }}
            >
              <label className="block text-sm">
                Invited email
                <Input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </label>
              <label className="block text-sm">
                Member role
                <select
                  required
                  className="bg-background mt-1 w-full rounded-md border p-2"
                  value={invitationRole}
                  onChange={(e) => setInvitationRole(e.target.value)}
                >
                  <option value="">Select a role</option>
                  {roles.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </select>
              </label>
              {linePicker(invitationLines, setInvitationLines)}
              <Button type="submit" disabled={busy}>Create seven-day invitation</Button>
            </form>
          )}
          {inviteUrl && (
            <section className="space-y-2 rounded-md border p-3">
              <p className="text-sm">
                Copy this link now. It is shown only once.
              </p>
              <Input
                readOnly
                value={inviteUrl}
                aria-label="One-time invitation URL"
              />
              <Button
                variant="outline"
                onClick={() =>
                  void navigator.clipboard
                    .writeText(inviteUrl)
                    .catch(() =>
                      setError('Copy the selected invitation link manually.')
                    )
                }
              >
                Copy link
              </Button>
              <Button variant="outline" onClick={() => setInviteUrl('')}>
                Dismiss link
              </Button>
            </section>
          )}
          {invitations.map((invite) => (
            <div
              key={invite.id}
              className="flex flex-wrap justify-between gap-2 rounded-md border p-3"
            >
              <span>
                {invite.email || 'Migrated invitation'}
                <small className="text-muted-foreground block">
                  {invite.membership_role} · expires{' '}
                  {new Date(invite.expires_at).toLocaleDateString()}
                </small>
              </span>
              {invite.accepted_at ? (
                <span>Accepted</span>
              ) : invite.revoked_at ? (
                <span>Revoked</span>
              ) : (
                <Button
                  variant="outline"
                  disabled={!canInvite || busy}
                  onClick={() => void mutate('revoke_invitation', invite.id)}
                >
                  Revoke
                </Button>
              )}
            </div>
          ))}
        </div>
      )}
      {pane === 'audit' && (
        <ol className="space-y-2">
          {audit.map((event) => (
            <li key={event.id} className="rounded-md border p-3 text-sm">
              <strong>{event.action}</strong>
              <span className="text-muted-foreground block">
                {event.actor_kind} ·{' '}
                {new Date(event.created_at).toLocaleString()}
                {event.row_count !== null
                  ? ` · ${event.row_count} returned rows`
                  : ''}
              </span>
            </li>
          ))}
        </ol>
      )}
      {pane !== 'roles' && (
        <footer className="flex items-center justify-between gap-2 border-t pt-3">
          <Button
            variant="outline"
            disabled={offset === 0 || busy}
            onClick={() => setOffset(Math.max(0, offset - 100))}
          >
            Previous
          </Button>
          <span className="text-muted-foreground text-sm">
            Rows {offset + 1}–{offset + rowCount}
          </span>
          <Button
            variant="outline"
            disabled={rowCount < 100 || busy}
            onClick={() => setOffset(offset + 100)}
          >
            Next
          </Button>
        </footer>
      )}
    </section>
  );
}
