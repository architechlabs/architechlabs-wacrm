'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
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
  setRoleModulePermissions,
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

function permissionDiffText(before: readonly string[], after: readonly string[]) {
  const diff = diffKeys(before, after);
  return [
    ...diff.added.map((key) => `+${key}`),
    ...diff.removed.map((key) => `−${key}`),
  ];
}

export function PermissionMatrix() {
  const { access, user, refreshProfile } = useAuth();
  const canManage = usePermission('members.permissions');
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
  const [roleFilter, setRoleFilter] = useState('all');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [selectedMemberId, setSelectedMemberId] = useState<string | null>(null);
  const [roleEdits, setRoleEdits] = useState<Record<string, string[]>>({});
  const [overrideEdits, setOverrideEdits] = useState<Record<string, OverrideMap>>({});
  const [lineEdits, setLineEdits] = useState<Record<string, string[]>>({});
  const [assignmentEdits, setAssignmentEdits] = useState<Record<string, string>>({});
  const [creatingRole, setCreatingRole] = useState(false);
  const [newRoleName, setNewRoleName] = useState('');
  const [newRoleDescription, setNewRoleDescription] = useState('');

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
    // The simplified local RBAC model hides role columns; access is managed per user.
    setRoles([]);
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
    const filtered = term
      ? registry.filter((permission) =>
          `${permission.key} ${permission.name} ${permission.description} ${permission.module}`
            .toLowerCase()
            .includes(term)
        )
      : registry;
    return groupPermissions(filtered);
  }, [registry, permissionSearch]);
  const allModules = useMemo(() => groups.map((group) => group.module), [groups]);
  const filteredMembers = useMemo(
    () =>
      members
        .filter((member) => memberMatches(member, memberSearch, roleFilter))
        .sort((a, b) => {
          const adminDelta =
            Number(['owner', 'admin'].includes(b.membership_role)) -
            Number(['owner', 'admin'].includes(a.membership_role));
          if (adminDelta) return adminDelta;
          return (a.full_name || a.email || a.user_id).localeCompare(
            b.full_name || b.email || b.user_id
          );
        }),
    [members, memberSearch, roleFilter]
  );
  const selectedMember = useMemo(
    () => members.find((member) => member.user_id === selectedMemberId) ?? null,
    [members, selectedMemberId]
  );
  const isOrgAdmin = ['owner', 'admin'].includes(
    access?.membership?.membership_role ?? ''
  );
  const canAdminister = canManage && isOrgAdmin;
  const canEditRoleDefinitions = isOrgAdmin;

  const getRoleKeys = useCallback(
    (role: MatrixRole) => roleEdits[role.id] ?? role.permissions ?? [],
    [roleEdits]
  );
  const getAssignment = useCallback(
    (member: MatrixMember) => assignmentEdits[member.user_id] ?? member.role_id ?? '',
    [assignmentEdits]
  );
  const getMemberRoleKeys = useCallback(
    (member: MatrixMember) => {
      const role = roleById.get(getAssignment(member));
      return role ? getRoleKeys(role) : [];
    },
    [getAssignment, getRoleKeys, roleById]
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
  const memberEditable = useCallback(
    (member: MatrixMember) =>
      canAdminister &&
      member.membership_role === 'member' &&
      member.user_id !== user?.id,
    [canAdminister, user?.id]
  );
  const delegable = useCallback(
    (permission: RegistryPermission) =>
      canDelegatePermission(access, permission as PermissionDefinition),
    [access]
  );

  const changes = useMemo(() => {
    const roleChanges = roles.flatMap((role) => {
      const after = getRoleKeys(role);
      return sameKeys(role.permissions ?? [], after)
        ? []
        : [{ role, before: role.permissions ?? [], after }];
    });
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
    const assignmentChanges = members.flatMap((member) => {
      const after = getAssignment(member);
      return (member.role_id ?? '') === after
        ? []
        : [{ member, before: member.role_id ?? '', after }];
    });
    return { roleChanges, overrideChanges, lineChanges, assignmentChanges };
  }, [roles, members, getRoleKeys, getOverrides, getLines, getAssignment]);

  const changeCount =
    changes.roleChanges.length +
    changes.overrideChanges.length +
    changes.lineChanges.length +
    changes.assignmentChanges.length;

  const changePreview = useMemo(() => {
    const preview: string[] = [];
    for (const change of changes.assignmentChanges) {
      const roleName = roleById.get(change.after)?.name ?? 'No role';
      preview.push(
        `${change.member.full_name || change.member.email}: assign ${roleName}`
      );
    }
    for (const change of changes.roleChanges) {
      const diff = permissionDiffText(change.before, change.after);
      preview.push(`${change.role.name}: ${diff.slice(0, 4).join(' ')}${diff.length > 4 ? ` +${diff.length - 4} more` : ''}`);
    }
    for (const change of changes.overrideChanges) {
      const diff = diffOverrides(change.before, change.after);
      preview.push(
        `${change.member.full_name || change.member.email}: ${diff.length} individual override${diff.length === 1 ? '' : 's'} changed`
      );
    }
    for (const change of changes.lineChanges) {
      const diff = diffKeys(change.before, change.after);
      preview.push(
        `${change.member.full_name || change.member.email}: ${diff.added.length} line grant${diff.added.length === 1 ? '' : 's'} added, ${diff.removed.length} removed`
      );
    }
    return preview;
  }, [changes, roleById]);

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
    setRoleEdits({});
    setOverrideEdits({});
    setLineEdits({});
    setAssignmentEdits({});
  }, []);

  const saveChanges = async () => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      for (const change of changes.roleChanges) {
        await mutate('save_role', change.role.id, {
          name: change.role.name,
          description: change.role.description,
          permissions: change.after,
          expected_permissions: uniqueSorted(change.before),
        });
      }
      for (const change of changes.assignmentChanges) {
        await mutate('role', change.member.user_id, {
          membership_role: 'member',
          role_id: change.after,
          expected_role_id: change.before || null,
        });
      }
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

  const createRole = async () => {
    const name = newRoleName.trim();
    if (!name) return;
    setBusy(true);
    setError(null);
    try {
      await mutate('save_role', null, {
        name,
        description: newRoleDescription.trim(),
        permissions: [],
      });
      setNewRoleName('');
      setNewRoleDescription('');
      setCreatingRole(false);
      await load();
      setMessage('Custom role created. Select its permissions in the matrix.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not create role');
    } finally {
      setBusy(false);
    }
  };

  const deleteRole = async (role: MatrixRole) => {
    if (!window.confirm(`Delete the unused custom role "${role.name}"?`)) return;
    setBusy(true);
    setError(null);
    try {
      await mutate('delete_role', role.id, {});
      await load();
      setMessage('Custom role deleted.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not delete role');
    } finally {
      setBusy(false);
    }
  };

  const toggleRolePermission = (role: MatrixRole, key: string) => {
    if (!canEditRoleDefinitions || role.account_id === null) return;
    setRoleEdits((current) => ({
      ...current,
      [role.id]: toggleKey(current[role.id] ?? role.permissions ?? [], key),
    }));
  };

  const toggleRoleModule = (role: MatrixRole, keys: string[], enabled: boolean) => {
    if (!canEditRoleDefinitions || role.account_id === null) return;
    setRoleEdits((current) => ({
      ...current,
      [role.id]: setRoleModulePermissions(
        current[role.id] ?? role.permissions ?? [],
        keys,
        enabled
      ),
    }));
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

  const resetMemberOverrides = (member: MatrixMember) => {
    if (!memberEditable(member)) return;
    setOverrideEdits((current) => ({ ...current, [member.user_id]: {} }));
  };

  if (loading) {
    return (
      <div className="flex items-center gap-2 rounded-lg border p-8 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" /> Loading the organization permission matrix…
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <section className="rounded-lg border bg-card p-4">
        <div className="grid gap-3 xl:grid-cols-[1fr_1fr_220px_auto]">
          <Input
            value={permissionSearch}
            onChange={(event) => setPermissionSearch(event.target.value)}
            placeholder="Search features or permissions"
            aria-label="Search features or permissions"
          />
          <Input
            value={memberSearch}
            onChange={(event) => setMemberSearch(event.target.value)}
            placeholder="Search members by name, email or status"
            aria-label="Search members"
          />
          <select
            value={roleFilter}
            onChange={(event) => setRoleFilter(event.target.value)}
            className="h-9 rounded-md border bg-background px-3 text-sm"
            aria-label="Filter members by role"
          >
            <option value="all">All member roles</option>
            <option value="administrators">Owners and Admins</option>
            {roles.map((role) => (
              <option key={role.id} value={role.id}>
                {role.name}
              </option>
            ))}
          </select>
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
            <span className="size-2.5 rounded-full bg-emerald-500" /> inherited from role
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rounded-full bg-amber-500" /> individual override
          </span>
          <span className="inline-flex items-center gap-1.5">
            <Lock className="size-3" /> full Owner/Admin access or read-only preset
          </span>
          <span>
            Click an override again to restore inheritance. Module checkboxes select or clear every child permission.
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

      {false && (
      <section className="rounded-lg border bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-semibold">Custom roles</h2>
            <p className="text-sm text-muted-foreground">
              Edit custom role columns directly in the matrix. Presets are immutable defaults.
            </p>
          </div>
          {canEditRoleDefinitions && (
            <Button type="button" variant="outline" onClick={() => setCreatingRole((v) => !v)}>
              <Plus className="size-4" /> New role
            </Button>
          )}
        </div>
        {creatingRole && (
          <div className="mt-3 grid gap-2 md:grid-cols-[220px_1fr_auto]">
            <Input
              value={newRoleName}
              onChange={(event) => setNewRoleName(event.target.value)}
              placeholder="Role name"
              maxLength={80}
              aria-label="New role name"
            />
            <Input
              value={newRoleDescription}
              onChange={(event) => setNewRoleDescription(event.target.value)}
              placeholder="Description (optional)"
              maxLength={1000}
              aria-label="New role description"
            />
            <Button type="button" onClick={createRole} disabled={busy || !newRoleName.trim()}>
              Create
            </Button>
          </div>
        )}
      </section>
      )}

      {selectedMember && (
        <section className="rounded-lg border border-primary/30 bg-primary/[0.03] p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="font-semibold">{selectedMember.full_name || selectedMember.email}</h2>
              <p className="text-sm text-muted-foreground">
                {selectedMember.email} · {selectedMember.membership_role} · {selectedMember.status}
              </p>
            </div>
            <Button type="button" variant="ghost" size="icon-sm" onClick={() => setSelectedMemberId(null)} aria-label="Close member inspector">
              <X className="size-4" />
            </Button>
          </div>
          <div className="mt-4 grid gap-3 lg:grid-cols-[280px_auto_auto] lg:items-end">
            <label className="block text-sm">
              <span className="text-xs font-medium text-muted-foreground">Assigned role</span>
              <select
                value={getAssignment(selectedMember)}
                disabled={!memberEditable(selectedMember) || busy}
                onChange={(event) =>
                  setAssignmentEdits((current) => ({
                    ...current,
                    [selectedMember.user_id]: event.target.value,
                  }))
                }
                className="mt-1 h-9 w-full rounded-md border bg-background px-3 text-sm"
              >
                <option value="" disabled>
                  Select a role
                </option>
                {roles.map((role) => (
                  <option key={role.id} value={role.id}>
                    {role.name}
                  </option>
                ))}
              </select>
            </label>
            <div className="text-sm text-muted-foreground">
              {Object.keys(getOverrides(selectedMember)).length} individual overrides ·{' '}
              {
                registry.filter(
                  (permission) =>
                    memberPermissionState(
                      selectedMember,
                      getMemberRoleKeys(selectedMember),
                      getOverrides(selectedMember),
                      permission.key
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
              <RotateCcw className="size-4" /> Reset to role defaults
            </Button>
          </div>
        </section>
      )}

      <section className="overflow-hidden rounded-lg border bg-card">
        <div className="border-b p-4">
          <h2 className="font-semibold">Feature permission matrix</h2>
          <p className="text-sm text-muted-foreground">
            Rows are live registry permissions. Columns are existing roles and current organization members.
          </p>
        </div>
        <div className="max-h-[68vh] overflow-auto">
          <table className="min-w-max border-separate border-spacing-0 text-sm">
            <thead>
              <tr>
                <th className="sticky top-0 left-0 z-40 min-w-[330px] border-b bg-card px-3 py-3 text-left shadow-[1px_0_0_0_var(--border)]">
                  Feature / permission
                </th>
                {roles.map((role) => (
                  <th key={role.id} className="sticky top-0 z-30 min-w-[142px] border-b bg-card px-2 py-2 align-top">
                    <div className="space-y-1">
                      <div className="flex items-start justify-center gap-1">
                        <span className="max-w-[105px] truncate font-medium" title={role.name}>
                          {role.name}
                        </span>
                        {role.account_id !== null && canEditRoleDefinitions && (
                          <button
                            type="button"
                            className="text-muted-foreground hover:text-red-600"
                            aria-label={`Delete ${role.name}`}
                            onClick={() => void deleteRole(role)}
                          >
                            <Trash2 className="size-3.5" />
                          </button>
                        )}
                      </div>
                      <div className="text-[10px] font-normal text-muted-foreground">
                        {role.account_id === null ? 'Preset role' : 'Custom role'}
                      </div>
                    </div>
                  </th>
                ))}
                {filteredMembers.map((member) => {
                  const assignedRole = roleById.get(getAssignment(member));
                  return (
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
                          {member.membership_role === 'member'
                            ? 'User'
                            : 'Admin'}
                          {member.status !== 'active' ? ` · ${member.status}` : ''}
                        </span>
                      </button>
                    </th>
                  );
                })}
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
                    roles={roles}
                    members={filteredMembers}
                    canEditRoleDefinitions={canEditRoleDefinitions}
                    getRoleKeys={getRoleKeys}
                    toggleRolePermission={toggleRolePermission}
                    toggleRoleModule={toggleRoleModule}
                    getMemberRoleKeys={getMemberRoleKeys}
                    getOverrides={getOverrides}
                    memberEditable={memberEditable}
                    toggleMemberPermission={toggleMemberPermission}
                    toggleMemberModule={toggleMemberModule}
                    delegable={delegable}
                  />
                );
              })}
              {groups.length === 0 && (
                <tr>
                  <td colSpan={1 + roles.length + filteredMembers.length} className="p-8 text-center text-sm text-muted-foreground">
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
            Line grants are independent restrictions. A feature permission never overrides them; Owners and Admins always have every line.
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
                            title={checked ? 'Line granted' : 'Line not granted'}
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
              <p className="text-sm text-muted-foreground">No unsaved permission or line-grant changes.</p>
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
  roles,
  members,
  canEditRoleDefinitions,
  getRoleKeys,
  toggleRolePermission,
  toggleRoleModule,
  getMemberRoleKeys,
  getOverrides,
  memberEditable,
  toggleMemberPermission,
  toggleMemberModule,
  delegable,
}: {
  group: ReturnType<typeof groupPermissions>[number];
  keys: string[];
  open: boolean;
  onToggleOpen: () => void;
  roles: MatrixRole[];
  members: MatrixMember[];
  canEditRoleDefinitions: boolean;
  getRoleKeys: (role: MatrixRole) => string[];
  toggleRolePermission: (role: MatrixRole, key: string) => void;
  toggleRoleModule: (role: MatrixRole, keys: string[], enabled: boolean) => void;
  getMemberRoleKeys: (member: MatrixMember) => string[];
  getOverrides: (member: MatrixMember) => OverrideMap;
  memberEditable: (member: MatrixMember) => boolean;
  toggleMemberPermission: (member: MatrixMember, key: string) => void;
  toggleMemberModule: (member: MatrixMember, keys: string[], enabled: boolean) => void;
  delegable: (permission: RegistryPermission) => boolean;
}) {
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
        {roles.map((role) => {
          const roleKeys = getRoleKeys(role);
          const state = moduleCheckState(keys, (key) => roleKeys.includes(key));
          const disabled = role.account_id === null || !canEditRoleDefinitions;
          return (
            <td key={role.id} className="border-b px-2 py-2 text-center">
              <MatrixCheckbox
                state={state}
                disabled={disabled}
                label={`${state === 'checked' ? 'Clear' : 'Select'} all ${group.label} permissions for ${role.name}`}
                title={role.account_id === null ? 'Preset roles are read-only' : `${state === 'checked' ? 'Clear' : 'Select'} all in ${group.label}`}
                onToggle={() => toggleRoleModule(role, keys, state !== 'checked')}
              />
            </td>
          );
        })}
        {members.map((member) => {
          const roleKeys = getMemberRoleKeys(member);
          const overrides = getOverrides(member);
          const state = moduleCheckState(
            keys,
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
                  disabled={!memberEditable(member)}
                  label={`${state === 'checked' ? 'Clear' : 'Select'} all ${group.label} permissions for ${member.full_name || member.email}`}
                  title={`${state === 'checked' ? 'Clear' : 'Select'} all in ${group.label}`}
                  onToggle={() => toggleMemberModule(member, keys, state !== 'checked')}
                />
              )}
            </td>
          );
        })}
      </tr>
      {open &&
        group.permissions.map((permission) => (
          <tr key={permission.key} className="hover:bg-muted/25">
            <td className="sticky left-0 z-10 border-b bg-card px-3 py-2 shadow-[1px_0_0_0_var(--border)]">
              <div className="pl-8">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{permission.name}</span>
                  <code className="rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground">{permission.key}</code>
                </div>
                <p className="mt-0.5 max-w-[290px] text-xs whitespace-normal text-muted-foreground">
                  {permission.description}
                </p>
              </div>
            </td>
            {roles.map((role) => {
              const checked = getRoleKeys(role).includes(permission.key);
              const disabled = role.account_id === null || !canEditRoleDefinitions;
              return (
                <td key={role.id} className="border-b px-2 py-2 text-center">
                  <MatrixCheckbox
                    state={checked ? 'checked' : 'unchecked'}
                    disabled={disabled}
                    label={`${checked ? 'Remove' : 'Add'} ${permission.name} ${checked ? 'from' : 'to'} ${role.name}`}
                    title={role.account_id === null ? 'Preset roles are read-only' : permission.description}
                    onToggle={() => toggleRolePermission(role, permission.key)}
                  />
                </td>
              );
            })}
            {members.map((member) => {
              const state = memberPermissionState(
                member,
                getMemberRoleKeys(member),
                getOverrides(member),
                permission.key
              );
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
                        state.locked
                          ? 'Owners and Admins have full organization access'
                          : notDelegable
                            ? 'You cannot delegate this permission'
                            : state.override
                              ? `${state.override === 'grant' ? 'Granted' : 'Denied'} individually — click to restore role inheritance`
                              : state.effective
                                ? 'Inherited from role — click to deny individually'
                                : 'Not inherited from role — click to grant individually'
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
        ))}
    </>
  );
}
