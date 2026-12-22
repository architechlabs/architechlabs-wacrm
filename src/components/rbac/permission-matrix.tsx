'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Loader2,
  Lock,
  RefreshCw,
  RotateCcw,
  X,
} from 'lucide-react';
import { useAuth } from '@/hooks/use-auth';
import { usePermission } from '@/hooks/use-permission';
import {
  canDelegatePermission,
  hasSessionLine,
} from '@/lib/auth/permission-model';
import type { PermissionDefinition } from '@/lib/auth/permission-registry';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import {
  diffKeys,
  diffOverrides,
  groupPermissions,
  mapToOverrides,
  memberMatches,
  memberPermissionState,
  moduleCheckState,
  nextMemberOverrides,
  overridesToMap,
  sameKeys,
  sameOverrides,
  setMemberModuleOverrides,
  toggleKey,
  uniqueSorted,
  type MatrixMember,
  type MatrixPermission,
  type MatrixRole,
  type OverrideMap,
} from './permission-matrix-model';

type RegistryPermission = MatrixPermission & {
  delegable: boolean;
  platform_only: boolean;
};
type Line = {
  id: string;
  display_phone_number: string | null;
  phone_number_id: string;
};
type CheckState = 'checked' | 'unchecked' | 'indeterminate';

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { cache: 'no-store', ...init });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(body.error ?? `Request failed (${response.status})`);
  }
  return body as T;
}

async function readAll<T>(resource: string): Promise<T[]> {
  if (resource === 'registry') {
    const body = await requestJson<{ data: T[] }>(
      '/api/account/access?resource=registry&limit=200&offset=0'
    );
    return body.data ?? [];
  }
  const rows: T[] = [];
  for (let offset = 0; offset <= 100000; offset += 200) {
    const body = await requestJson<{ data: T[] }>(
      `/api/account/access?resource=${resource}&limit=200&offset=${offset}`
    );
    const page = body.data ?? [];
    rows.push(...page);
    if (page.length < 200) break;
  }
  return rows;
}

function MatrixCheckbox({
  state,
  onToggle,
  disabled,
  label,
  title,
  className,
}: {
  state: CheckState;
  onToggle: () => void;
  disabled?: boolean;
  label: string;
  title?: string;
  className?: string;
}) {
  return (
    <Checkbox
      checked={state === 'checked'}
      indeterminate={state === 'indeterminate'}
      disabled={disabled}
      aria-label={label}
      title={title}
      onCheckedChange={() => {
        if (!disabled) onToggle();
      }}
      className={className}
    />
  );
}

function LockedAccessCell({ label }: { label: string }) {
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className="inline-flex size-4 items-center justify-center text-slate-500"
    >
      <Lock className="size-3.5" />
    </span>
  );
}

export function PermissionMatrix() {
  const { access, user, refreshProfile } = useAuth();
  const canManage = usePermission('members.permissions');
  const isPlatformOwnerWorkspace = Boolean(
    access?.isPlatformOwner && access?.impersonating
  );
  const [registry, setRegistry] = useState<RegistryPermission[]>([]);
  const [roles, setRoles] = useState<MatrixRole[]>([]);
  const [members, setMembers] = useState<MatrixMember[]>([]);
  const [lines, setLines] = useState<Line[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [permissionSearch, setPermissionSearch] = useState('');
  const [memberSearch, setMemberSearch] = useState('');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [selectedMemberId, setSelectedMemberId] = useState<string | null>(null);
  const [overrideEdits, setOverrideEdits] = useState<Record<string, OverrideMap>>({});
  const [lineEdits, setLineEdits] = useState<Record<string, string[]>>({});
  const [nameEdits, setNameEdits] = useState<Record<string, string>>({});
  const [platformEdits, setPlatformEdits] = useState<Record<string, string[]>>({});

  const load = useCallback(async () => {
    setError(null);
    const readResource = async <T,>(resource: string): Promise<T[]> => {
      try {
        return await readAll<T>(resource);
      } catch (e) {
        throw new Error(
          `${resource}: ${e instanceof Error ? e.message : 'could not load resource'}`
        );
      }
    };
    const [registryRows, roleRows, memberRows, lineRows] = await Promise.all([
      readResource<RegistryPermission>('registry'),
      readResource<MatrixRole>('roles'),
      readResource<MatrixMember>('members'),
      readResource<Line>('lines'),
    ]);
    setRegistry(registryRows);
    // Roles stay internal inheritance data. The simplified UI exposes only
    // Admin and User; it never offers preset/custom role assignment.
    setRoles(roleRows);
    setMembers(memberRows);
    setLines(lineRows);
  }, []);

  useEffect(() => {
    setLoading(true);
    load()
      .catch((e) => setError(e instanceof Error ? e.message : 'Could not load permissions'))
      .finally(() => setLoading(false));
  }, [load]);

  const roleById = useMemo(() => new Map(roles.map((role) => [role.id, role])), [roles]);
  const groups = useMemo(() => {
    const term = permissionSearch.trim().toLowerCase();
    const visible = registry.filter(
      (permission) =>
        !permission.platform_controlled || isPlatformOwnerWorkspace
    );
    const filtered = term
      ? visible.filter((permission) =>
          `${permission.key} ${permission.name} ${permission.description} ${permission.module}`
            .toLowerCase()
            .includes(term)
        )
      : visible;
    return groupPermissions(filtered);
  }, [registry, permissionSearch, isPlatformOwnerWorkspace]);
  const allModules = useMemo(() => groups.map((group) => group.module), [groups]);
  const filteredMembers = useMemo(
    () =>
      members
        .filter((member) => memberMatches(member, memberSearch, 'all'))
        .sort((a, b) => {
          const adminDelta =
            Number(['owner', 'admin'].includes(b.membership_role)) -
            Number(['owner', 'admin'].includes(a.membership_role));
          if (adminDelta) return adminDelta;
          return (a.full_name || a.email || a.user_id).localeCompare(
            b.full_name || b.email || b.user_id
          );
        }),
    [members, memberSearch]
  );
  const selectedMember = useMemo(
    () => members.find((member) => member.user_id === selectedMemberId) ?? null,
    [members, selectedMemberId]
  );
  const isOrgAdmin = ['owner', 'admin'].includes(
    access?.membership?.membership_role ?? ''
  );
  const canAdminister = canManage && isOrgAdmin;

  const getMemberRoleKeys = useCallback(
    (member: MatrixMember) =>
      (member.role_id ? roleById.get(member.role_id)?.permissions : undefined) ?? [],
    [roleById]
  );
  const getOverrides = useCallback(
    (member: MatrixMember) =>
      overrideEdits[member.user_id] ?? overridesToMap(member.overrides),
    [overrideEdits]
  );
  const getLines = useCallback(
    (member: MatrixMember) => lineEdits[member.user_id] ?? member.line_ids ?? [],
    [lineEdits]
  );
  const getNameEdit = useCallback(
    (member: MatrixMember) => nameEdits[member.user_id] ?? member.full_name ?? '',
    [nameEdits]
  );
  const memberEditable = useCallback(
    (member: MatrixMember) =>
      canAdminister &&
      !isPlatformOwnerWorkspace &&
      member.membership_role === 'member' &&
      member.user_id !== user?.id,
    [canAdminister, isPlatformOwnerWorkspace, user?.id]
  );
  const getPlatformGrants = useCallback(
    (member: MatrixMember) =>
      platformEdits[member.user_id] ?? member.platform_grants ?? [],
    [platformEdits]
  );
  const delegable = useCallback(
    (permission: RegistryPermission) =>
      canDelegatePermission(access, permission as PermissionDefinition),
    [access]
  );

  const changes = useMemo(() => {
    const overrideChanges = members.flatMap((member) => {
      const before = overridesToMap(member.overrides);
      const after = getOverrides(member);
      return sameOverrides(before, after) ? [] : [{ member, before, after }];
    });
    const lineChanges = members.flatMap((member) => {
      const before = member.line_ids ?? [];
      const after = getLines(member);
      return sameKeys(before, after) ? [] : [{ member, before, after }];
    });
    const platformChanges = members.flatMap((member) => {
      const before = new Set(member.platform_grants ?? []);
      const after = new Set(getPlatformGrants(member));
      const added = [...after].filter((key) => !before.has(key));
      const removed = [...before].filter((key) => !after.has(key));
      return [
        ...added.map((key) => ({ member, key, granted: true })),
        ...removed.map((key) => ({ member, key, granted: false })),
      ];
    });
    return { overrideChanges, lineChanges, platformChanges };
  }, [members, getOverrides, getLines, getPlatformGrants]);

  const changeCount =
    changes.overrideChanges.length +
    changes.lineChanges.length +
    changes.platformChanges.length;

  const permissionNames = useMemo(
    () => new Map(registry.map((permission) => [permission.key, permission.name])),
    [registry]
  );

  const changePreview = useMemo(() => {
    const preview: string[] = [];
    for (const change of changes.overrideChanges) {
      const diff = diffOverrides(change.before, change.after);
      preview.push(
        `${change.member.full_name || change.member.email}: ${diff.length} permission${diff.length === 1 ? '' : 's'} changed`
      );
    }
    for (const change of changes.lineChanges) {
      const diff = diffKeys(change.before, change.after);
      preview.push(
        `${change.member.full_name || change.member.email}: ${diff.added.length} WhatsApp number grant${diff.added.length === 1 ? '' : 's'} added, ${diff.removed.length} removed`
      );
    }
    for (const change of changes.platformChanges) {
      preview.push(
        `${change.member.full_name || change.member.email}: ${permissionNames.get(change.key) ?? change.key} ${change.granted ? 'granted' : 'revoked'}`
      );
    }
    return preview;
  }, [changes, permissionNames]);

  const mutate = useCallback(
    async (action: string, target: string | null, payload: object) => {
      await requestJson('/api/account/access', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, target, payload }),
      });
    },
    []
  );

  const discardEdits = useCallback(() => {
    setOverrideEdits({});
    setLineEdits({});
    setPlatformEdits({});
  }, []);

  const saveChanges = async () => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      for (const change of changes.overrideChanges) {
        await mutate('overrides', change.member.user_id, {
          overrides: mapToOverrides(change.after),
          expected_overrides: mapToOverrides(change.before),
        });
      }
      for (const change of changes.lineChanges) {
        await mutate('lines', change.member.user_id, {
          line_ids: uniqueSorted(change.after),
          expected_line_ids: uniqueSorted(change.before),
        });
      }
      for (const change of changes.platformChanges) {
        const targetAccountId = access?.account?.id;
        if (!targetAccountId) throw new Error('Organization is not loaded');
        await requestJson('/api/platform', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'set_platform_permission',
            account_id: targetAccountId,
            target: change.member.user_id,
            payload: {
              permission_key: change.key,
              granted: change.granted,
            },
          }),
        });
      }
      discardEdits();
      await load();
      await refreshProfile();
      setMessage('Permission changes saved.');
    } catch (e) {
      discardEdits();
      await load().catch(() => {});
      setError(
        `${e instanceof Error ? e.message : 'Permission save failed'}. The latest server state was reloaded; review it before trying again.`
      );
    } finally {
      setBusy(false);
    }
  };

  const renameMember = async (member: MatrixMember) => {
    const fullName = getNameEdit(member).trim();
    if (!fullName || fullName === (member.full_name ?? '')) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await mutate('rename_member', member.user_id, { full_name: fullName });
      setNameEdits((current) => {
        const next = { ...current };
        delete next[member.user_id];
        return next;
      });
      await load();
      setMessage('Member name updated.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not rename member');
    } finally {
      setBusy(false);
    }
  };

  const toggleMemberPermission = (member: MatrixMember, key: string) => {
    if (!memberEditable(member)) return;
    const roleKeys = getMemberRoleKeys(member);
    setOverrideEdits((current) => ({
      ...current,
      [member.user_id]: nextMemberOverrides(
        current[member.user_id] ?? overridesToMap(member.overrides),
        roleKeys,
        key
      ),
    }));
  };

  const toggleMemberModule = (
    member: MatrixMember,
    keys: string[],
    enabled: boolean
  ) => {
    if (!memberEditable(member)) return;
    const roleKeys = getMemberRoleKeys(member);
    setOverrideEdits((current) => ({
      ...current,
      [member.user_id]: setMemberModuleOverrides(
        current[member.user_id] ?? overridesToMap(member.overrides),
        roleKeys,
        keys,
        enabled
      ),
    }));
  };

  const toggleLine = (member: MatrixMember, lineId: string) => {
    if (!memberEditable(member)) return;
    setLineEdits((current) => ({
      ...current,
      [member.user_id]: toggleKey(
        current[member.user_id] ?? member.line_ids ?? [],
        lineId
      ),
    }));
  };

  const togglePlatformPermission = (member: MatrixMember, key: string) => {
    if (!isPlatformOwnerWorkspace) return;
    setPlatformEdits((current) => {
      const grants = current[member.user_id] ?? member.platform_grants ?? [];
      const next = grants.includes(key)
        ? grants.filter((grant) => grant !== key)
        : [...grants, key];
      return { ...current, [member.user_id]: next };
    });
  };

  const resetMemberOverrides = (member: MatrixMember) => {
    if (!memberEditable(member)) return;
    setOverrideEdits((current) => ({ ...current, [member.user_id]: {} }));
  };

  if (loading) {
    return (
      <div className="flex items-center gap-2 rounded-lg border p-8 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" /> Loading users and permissions…
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <section className="rounded-lg border bg-card p-4">
        <div className="grid gap-3 xl:grid-cols-[1fr_1fr_auto]">
          <Input
            value={permissionSearch}
            onChange={(event) => setPermissionSearch(event.target.value)}
            placeholder="Search features or permissions"
            aria-label="Search features or permissions"
          />
          <Input
            value={memberSearch}
            onChange={(event) => setMemberSearch(event.target.value)}
            placeholder="Search users by name, email or status"
            aria-label="Search users"
          />
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setCollapsed(new Set())}
              disabled={allModules.length === 0}
            >
              Expand all
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => setCollapsed(new Set(allModules))}
              disabled={allModules.length === 0}
            >
              Collapse all
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                discardEdits();
                setBusy(true);
                load()
                  .catch((e) => setError(e instanceof Error ? e.message : 'Reload failed'))
                  .finally(() => setBusy(false));
              }}
              disabled={busy}
            >
              <RefreshCw className={cn('size-4', busy && 'animate-spin')} />
              Refresh
            </Button>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rounded-full bg-emerald-500" /> allowed
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rounded-full bg-amber-500" /> individual exception
          </span>
          {isPlatformOwnerWorkspace && (
            <span className="inline-flex items-center gap-1.5">
              <span className="size-2.5 rounded-full bg-sky-500" /> platform-controlled grant
            </span>
          )}
          <span className="inline-flex items-center gap-1.5">
            <Lock className="size-3" /> Admin automatically has full access
            {isPlatformOwnerWorkspace ? ' (except platform-controlled permissions)' : ''}
          </span>
          <span>
            Select a user column header to inspect or rename that user. Use Save changes at the bottom to apply permission edits.
          </span>
        </div>
      </section>

      {error && (
        <p role="alert" className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-700 dark:bg-red-950/40 dark:text-red-300">
          {error}
        </p>
      )}
      {message && (
        <p role="status" className="rounded-md border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">
          {message}
        </p>
      )}

      {selectedMember && (
        <section className="rounded-lg border border-primary/30 bg-primary/[0.03] p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="font-semibold">{selectedMember.full_name || selectedMember.email}</h2>
              <p className="text-sm text-muted-foreground">
                {selectedMember.email} · {selectedMember.membership_role === 'member' ? 'User' : 'Admin'} · {selectedMember.status}
              </p>
            </div>
            <Button type="button" variant="ghost" size="icon-sm" onClick={() => setSelectedMemberId(null)} aria-label="Close user inspector">
              <X className="size-4" />
            </Button>
          </div>
          <div className="mt-4 grid gap-3 xl:grid-cols-[280px_auto_1fr_auto] xl:items-end">
            <label className="block text-sm">
              <span className="text-xs font-medium text-muted-foreground">Display name</span>
              <Input
                value={getNameEdit(selectedMember)}
                disabled={!memberEditable(selectedMember) || busy}
                maxLength={120}
                onChange={(event) =>
                  setNameEdits((current) => ({
                    ...current,
                    [selectedMember.user_id]: event.target.value,
                  }))
                }
                className="mt-1"
                aria-label="Member display name"
              />
            </label>
            <Button
              type="button"
              variant="outline"
              disabled={
                !memberEditable(selectedMember) ||
                busy ||
                !getNameEdit(selectedMember).trim() ||
                getNameEdit(selectedMember).trim() === (selectedMember.full_name ?? '')
              }
              onClick={() => void renameMember(selectedMember)}
            >
              Save name
            </Button>
            <div className="text-sm text-muted-foreground">
              {Object.keys(getOverrides(selectedMember)).length} individual permission entries ·{' '}
              {
                registry.filter(
                  (permission) =>
                    memberPermissionState(
                      selectedMember,
                      getMemberRoleKeys(selectedMember),
                      getOverrides(selectedMember),
                      permission.key,
                      {
                        platformControlled: permission.platform_controlled,
                        platformGrants: getPlatformGrants(selectedMember),
                      }
                    ).effective
                ).length
              }{' '}
              effective permissions
            </div>
            <Button
              type="button"
              variant="outline"
              disabled={!memberEditable(selectedMember) || busy}
              onClick={() => resetMemberOverrides(selectedMember)}
            >
              <RotateCcw className="size-4" /> Clear individual permissions
            </Button>
          </div>
        </section>
      )}

      <section className="overflow-hidden rounded-lg border bg-card">
        <div className="border-b p-4">
          <h2 className="font-semibold">Feature permissions</h2>
          <p className="text-sm text-muted-foreground">
            {isPlatformOwnerWorkspace
              ? 'Platform Owner view: only platform-controlled permissions can be changed here. Organization Admins manage the remaining permissions.'
              : 'Select exactly what each User can access. Admins are locked because they automatically have full organization access, except permissions controlled by the Platform Owner.'}
          </p>
        </div>
        <div className="max-h-[68vh] overflow-auto">
          <table className="min-w-max border-separate border-spacing-0 text-sm">
            <thead>
              <tr>
                <th className="sticky top-0 left-0 z-40 min-w-[330px] border-b bg-card px-3 py-3 text-left shadow-[1px_0_0_0_var(--border)]">
                  Feature / permission
                </th>
                {filteredMembers.map((member) => (
                  <th key={member.user_id} className="sticky top-0 z-30 min-w-[154px] border-b bg-card px-2 py-2 align-top">
                    <button
                      type="button"
                      onClick={() => setSelectedMemberId(member.user_id)}
                      className={cn(
                        'w-full rounded-md px-1 py-0.5 text-center hover:bg-muted',
                        selectedMemberId === member.user_id && 'bg-primary/10 text-primary'
                      )}
                    >
                      <span className="block max-w-[132px] truncate font-medium" title={member.full_name || member.email || member.user_id}>
                        {member.full_name || member.email || member.user_id}
                      </span>
                      <span className="block max-w-[132px] truncate text-[10px] font-normal text-muted-foreground" title={member.email ?? ''}>
                        {member.email}
                      </span>
                      <span className="mt-0.5 block truncate text-[10px] font-normal text-muted-foreground">
                        {member.membership_role === 'member' ? 'User' : 'Admin'}
                        {member.status !== 'active' ? ` · ${member.status}` : ''}
                      </span>
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {groups.map((group) => {
                const keys = group.permissions.map((permission) => permission.key);
                const open = !collapsed.has(group.module);
                return (
                  <PermissionGroupRows
                    key={group.module}
                    group={group}
                    keys={keys}
                    open={open}
                    onToggleOpen={() =>
                      setCollapsed((current) => {
                        const next = new Set(current);
                        if (next.has(group.module)) next.delete(group.module);
                        else next.add(group.module);
                        return next;
                      })
                    }
                    members={filteredMembers}
                    getMemberRoleKeys={getMemberRoleKeys}
                    getOverrides={getOverrides}
                    getPlatformGrants={getPlatformGrants}
                    memberEditable={memberEditable}
                    toggleMemberPermission={toggleMemberPermission}
                    toggleMemberModule={toggleMemberModule}
                    togglePlatformPermission={togglePlatformPermission}
                    delegable={delegable}
                    isPlatformOwnerWorkspace={isPlatformOwnerWorkspace}
                  />
                );
              })}
              {groups.length === 0 && (
                <tr>
                  <td colSpan={1 + filteredMembers.length} className="p-8 text-center text-sm text-muted-foreground">
                    No registered permissions match this search.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="overflow-hidden rounded-lg border bg-card">
        <div className="border-b p-4">
          <h2 className="font-semibold">WhatsApp number access</h2>
          <p className="text-sm text-muted-foreground">
            WhatsApp number grants are separate restrictions. A feature permission never overrides them; Admins always have every number.
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="min-w-max border-separate border-spacing-0 text-sm">
            <thead>
              <tr>
                <th className="sticky left-0 z-20 min-w-[260px] border-b bg-card px-3 py-2 text-left shadow-[1px_0_0_0_var(--border)]">
                  WhatsApp number
                </th>
                {filteredMembers.map((member) => (
                  <th key={member.user_id} className="min-w-[150px] border-b bg-card px-2 py-2 text-center">
                    <span className="block max-w-[130px] truncate font-medium">
                      {member.full_name || member.email || member.user_id}
                    </span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {lines.map((line) => (
                <tr key={line.id} className="border-b">
                  <td className="sticky left-0 z-10 border-b bg-card px-3 py-2 shadow-[1px_0_0_0_var(--border)]">
                    <div className="font-medium">{line.display_phone_number || line.phone_number_id}</div>
                    <div className="text-xs text-muted-foreground">{line.phone_number_id}</div>
                  </td>
                  {filteredMembers.map((member) => {
                    const memberIsAdmin = ['owner', 'admin'].includes(member.membership_role);
                    const checked = memberIsAdmin || getLines(member).includes(line.id);
                    const disabled =
                      memberIsAdmin ||
                      !memberEditable(member) ||
                      !hasSessionLine(access, line.id) ||
                      busy;
                    return (
                      <td key={member.user_id} className="border-b px-2 py-2 text-center">
                        {memberIsAdmin ? (
                          <LockedAccessCell label="Admins automatically have access to every WhatsApp number" />
                        ) : (
                          <MatrixCheckbox
                            state={checked ? 'checked' : 'unchecked'}
                            disabled={disabled}
                            label={`${checked ? 'Revoke' : 'Grant'} ${line.display_phone_number || line.phone_number_id} for ${member.full_name || member.email}`}
                            title={checked ? 'Number granted' : 'Number not granted'}
                            onToggle={() => toggleLine(member, line.id)}
                            className={cn(checked && 'data-[checked]:border-emerald-600 data-[checked]:bg-emerald-600')}
                          />
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
              {lines.length === 0 && (
                <tr>
                  <td colSpan={1 + filteredMembers.length} className="p-6 text-center text-sm text-muted-foreground">
                    No WhatsApp numbers are connected to this organization.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="sticky bottom-0 z-30 rounded-lg border bg-card/95 p-4 shadow-lg backdrop-blur">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold">
              Pending changes {changeCount > 0 ? `(${changeCount})` : ''}
            </h2>
            {changeCount === 0 ? (
              <p className="text-sm text-muted-foreground">No unsaved permission or WhatsApp-number changes.</p>
            ) : (
              <ul className="mt-1 max-h-20 space-y-0.5 overflow-y-auto text-xs text-muted-foreground">
                {changePreview.slice(0, 8).map((line) => (
                  <li key={line}>{line}</li>
                ))}
                {changePreview.length > 8 && <li>+{changePreview.length - 8} more changes</li>}
              </ul>
            )}
          </div>
          <div className="flex gap-2">
            <Button type="button" variant="outline" disabled={busy || changeCount === 0} onClick={discardEdits}>
              Discard
            </Button>
            <Button type="button" disabled={busy || changeCount === 0 || !canAdminister} onClick={() => void saveChanges()}>
              {busy ? <Loader2 className="size-4 animate-spin" /> : null}
              Save changes
            </Button>
          </div>
        </div>
      </section>
    </div>
  );
}

function PermissionGroupRows({
  group,
  keys,
  open,
  onToggleOpen,
  members,
  getMemberRoleKeys,
  getOverrides,
  getPlatformGrants,
  memberEditable,
  toggleMemberPermission,
  toggleMemberModule,
  togglePlatformPermission,
  delegable,
  isPlatformOwnerWorkspace,
}: {
  group: ReturnType<typeof groupPermissions>[number];
  keys: string[];
  open: boolean;
  onToggleOpen: () => void;
  members: MatrixMember[];
  getMemberRoleKeys: (member: MatrixMember) => string[];
  getOverrides: (member: MatrixMember) => OverrideMap;
  getPlatformGrants: (member: MatrixMember) => string[];
  memberEditable: (member: MatrixMember) => boolean;
  toggleMemberPermission: (member: MatrixMember, key: string) => void;
  toggleMemberModule: (member: MatrixMember, keys: string[], enabled: boolean) => void;
  togglePlatformPermission: (member: MatrixMember, key: string) => void;
  delegable: (permission: RegistryPermission) => boolean;
  isPlatformOwnerWorkspace: boolean;
}) {
  const toggleKeys = group.permissions
    .filter((permission) => !permission.platform_controlled)
    .map((permission) => permission.key);
  return (
    <>
      <tr className="bg-muted/45">
        <td className="sticky left-0 z-20 border-b bg-muted px-3 py-2 shadow-[1px_0_0_0_var(--border)]">
          <div className="flex items-center gap-2">
            <button type="button" onClick={onToggleOpen} className="flex min-w-0 flex-1 items-center gap-2 text-left" aria-expanded={open}>
              {open ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
              <span className="font-semibold">{group.label}</span>
              <span className="text-xs font-normal text-muted-foreground">{keys.length} permissions</span>
            </button>
          </div>
        </td>
        {members.map((member) => {
          const roleKeys = getMemberRoleKeys(member);
          const overrides = getOverrides(member);
          const state = moduleCheckState(
            toggleKeys,
            (key) => memberPermissionState(member, roleKeys, overrides, key).effective
          );
          const locked = ['owner', 'admin'].includes(member.membership_role);
          return (
            <td key={member.user_id} className="border-b px-2 py-2 text-center">
              {locked ? (
                <LockedAccessCell label="Admins automatically have full organization access" />
              ) : (
                <MatrixCheckbox
                  state={state}
                  disabled={!memberEditable(member) || toggleKeys.length === 0}
                  label={`${state === 'checked' ? 'Clear' : 'Select'} all ${group.label} permissions for ${member.full_name || member.email}`}
                  title={
                    isPlatformOwnerWorkspace
                      ? 'Platform Owner can only change platform-controlled permissions here'
                      : `${state === 'checked' ? 'Clear' : 'Select'} all in ${group.label}`
                  }
                  onToggle={() => toggleMemberModule(member, toggleKeys, state !== 'checked')}
                />
              )}
            </td>
          );
        })}
      </tr>
      {open &&
        group.permissions.map((permission) => {
          const platformControlled = Boolean(permission.platform_controlled);
          return (
            <tr key={permission.key} className="hover:bg-muted/25">
              <td className="sticky left-0 z-10 border-b bg-card px-3 py-2 shadow-[1px_0_0_0_var(--border)]">
                <div className="pl-8">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{permission.name}</span>
                    <code className="rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground">{permission.key}</code>
                    {platformControlled && (
                      <span className="rounded bg-sky-100 px-1.5 py-0.5 text-[10px] font-medium text-sky-700 dark:bg-sky-950/60 dark:text-sky-300">
                        Platform Owner only
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 max-w-[290px] text-xs whitespace-normal text-muted-foreground">
                    {permission.description}
                  </p>
                </div>
              </td>
              {members.map((member) => {
                const state = memberPermissionState(
                  member,
                  getMemberRoleKeys(member),
                  getOverrides(member),
                  permission.key,
                  {
                    platformControlled,
                    platformGrants: getPlatformGrants(member),
                  }
                );
                if (platformControlled) {
                  const disabled = !isPlatformOwnerWorkspace;
                  return (
                    <td
                      key={member.user_id}
                      className={cn(
                        'border-b px-2 py-2 text-center',
                        state.effective && 'bg-sky-50/70 dark:bg-sky-950/20'
                      )}
                    >
                      <MatrixCheckbox
                        state={state.effective ? 'checked' : 'unchecked'}
                        disabled={disabled}
                        label={`${state.effective ? 'Revoke' : 'Allow'} ${permission.name} for ${member.full_name || member.email}`}
                        title={
                          state.effective
                            ? 'Granted by Platform Owner — click to revoke'
                            : 'Not granted — click to allow'
                        }
                        onToggle={() => togglePlatformPermission(member, permission.key)}
                        className={cn(
                          state.effective &&
                            'data-[checked]:border-sky-600 data-[checked]:bg-sky-600'
                        )}
                      />
                    </td>
                  );
                }
                const notDelegable = !delegable(permission as RegistryPermission);
                const disabled = state.locked || !memberEditable(member) || notDelegable;
                return (
                  <td key={member.user_id} className={cn('border-b px-2 py-2 text-center', state.override && 'bg-amber-50/70 dark:bg-amber-950/20')}>
                    {state.locked ? (
                      <LockedAccessCell label="Admins automatically have full organization access" />
                    ) : (
                      <MatrixCheckbox
                        state={state.effective ? 'checked' : 'unchecked'}
                        disabled={disabled}
                        label={`${state.effective ? 'Restrict' : 'Allow'} ${permission.name} for ${member.full_name || member.email}`}
                        title={
                          notDelegable
                            ? 'You cannot delegate this permission'
                            : state.override === 'grant'
                              ? 'Granted individually — click to revoke'
                              : state.override === 'deny'
                                ? 'Denied individually — click to clear the denial'
                                : state.effective
                                  ? 'Included in the User baseline — click to deny individually'
                                  : 'Not allowed — click to grant individually'
                        }
                        onToggle={() => toggleMemberPermission(member, permission.key)}
                        className={cn(
                          state.override && 'border-amber-500 data-[checked]:border-amber-600 data-[checked]:bg-amber-500',
                          !state.override && state.effective && 'data-[checked]:border-emerald-600 data-[checked]:bg-emerald-600'
                        )}
                      />
                    )}
                  </td>
                );
              })}
            </tr>
          );
        })}
    </>
  );
}
