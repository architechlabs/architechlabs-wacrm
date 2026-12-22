export type OverrideEffect = 'grant' | 'deny';
export type OverrideMap = Record<string, OverrideEffect>;

export interface MatrixPermission {
  key: string;
  module: string;
  action: string;
  name: string;
  description: string;
  delegable?: boolean;
  platform_only?: boolean;
  platform_controlled?: boolean;
}

export interface MatrixRole {
  id: string;
  account_id: string | null;
  name: string;
  description: string;
  permissions: string[];
}

export interface MatrixMember {
  user_id: string;
  full_name: string | null;
  email: string | null;
  membership_role: 'owner' | 'admin' | 'member' | string;
  role_id: string | null;
  status: 'active' | 'deactivated' | string;
  effective_permissions: string[];
  line_ids: string[];
  overrides: { permission_key: string; effect: OverrideEffect | string }[];
  platform_grants?: string[];
}

export interface ModuleGroup {
  module: string;
  label: string;
  permissions: MatrixPermission[];
}

export type MemberPermissionSource =
  | 'membership'
  | 'inherited'
  | 'grant-override'
  | 'deny-override'
  | 'platform-grant'
  | 'platform-none';

export interface MemberPermissionState {
  effective: boolean;
  inherited: boolean;
  override: OverrideEffect | null;
  source: MemberPermissionSource;
  locked: boolean;
}

const MODULE_ORDER = [
  'dashboard',
  'inbox',
  'calls',
  'contacts',
  'deals',
  'campaigns',
  'automations',
  'templates',
  'ai',
  'whatsapp',
  'reports',
  'settings',
  'api_keys',
  'members',
];

const MODULE_LABELS: Record<string, string> = {
  dashboard: 'Dashboard',
  inbox: 'Shared Inbox',
  calls: 'Voice Calling',
  contacts: 'Contacts',
  deals: 'Sales Pipelines',
  campaigns: 'Broadcasts',
  automations: 'Automations & Flows',
  templates: 'Templates',
  ai: 'AI Agents',
  whatsapp: 'WhatsApp Numbers',
  reports: 'Reports & Analytics',
  settings: 'Settings',
  api_keys: 'API Keys',
  members: 'Team Management',
};

const ACTION_ORDER = [
  'view',
  'create',
  'edit',
  'delete',
  'import',
  'export',
  'send',
  'assign',
  'make',
  'receive',
  'recordings',
  'delete_recordings',
  'submit',
  'configure',
  'manage',
  'invite',
  'deactivate',
  'permissions',
];

export function moduleLabel(module: string): string {
  return (
    MODULE_LABELS[module] ??
    module.replaceAll('_', ' ').replace(/\b\w/g, (c) => c.toUpperCase())
  );
}

function moduleRank(module: string): number {
  const index = MODULE_ORDER.indexOf(module);
  return index === -1 ? MODULE_ORDER.length : index;
}

function actionRank(action: string): number {
  const index = ACTION_ORDER.indexOf(action);
  return index === -1 ? ACTION_ORDER.length : index;
}

export function groupPermissions(
  registry: readonly MatrixPermission[]
): ModuleGroup[] {
  const groups = new Map<string, MatrixPermission[]>();
  for (const permission of registry) {
    if (permission.platform_only) continue;
    const list = groups.get(permission.module) ?? [];
    list.push(permission);
    groups.set(permission.module, list);
  }
  return [...groups.entries()]
    .map(([module, permissions]) => ({
      module,
      label: moduleLabel(module),
      permissions: [...permissions].sort(
        (a, b) =>
          actionRank(a.action) - actionRank(b.action) ||
          a.key.localeCompare(b.key)
      ),
    }))
    .sort(
      (a, b) =>
        moduleRank(a.module) - moduleRank(b.module) ||
        a.label.localeCompare(b.label)
    );
}

export function overridesToMap(
  overrides: readonly { permission_key: string; effect: string }[] | undefined
): OverrideMap {
  const result: OverrideMap = {};
  for (const override of overrides ?? []) {
    if (override.effect === 'grant' || override.effect === 'deny') {
      result[override.permission_key] = override.effect;
    }
  }
  return result;
}

export function mapToOverrides(map: OverrideMap): {
  permission_key: string;
  effect: OverrideEffect;
}[] {
  return Object.entries(map)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([permission_key, effect]) => ({ permission_key, effect }));
}

export function uniqueSorted(values: readonly string[]): string[] {
  return Array.from(new Set(values)).sort();
}

export function sameKeys(a: readonly string[], b: readonly string[]): boolean {
  const left = uniqueSorted(a);
  const right = uniqueSorted(b);
  return left.length === right.length && left.every((v, i) => v === right[i]);
}

export function sameOverrides(a: OverrideMap, b: OverrideMap): boolean {
  const left = mapToOverrides(a);
  const right = mapToOverrides(b);
  return (
    left.length === right.length &&
    left.every(
      (v, i) =>
        v.permission_key === right[i]?.permission_key &&
        v.effect === right[i]?.effect
    )
  );
}

export function memberPermissionState(
  member: Pick<MatrixMember, 'membership_role'>,
  rolePermissions: readonly string[],
  overrides: OverrideMap,
  permissionKey: string,
  options?: {
    platformControlled?: boolean;
    platformGrants?: readonly string[];
  }
): MemberPermissionState {
  if (options?.platformControlled) {
    const effective = (options.platformGrants ?? []).includes(permissionKey);
    return {
      effective,
      inherited: false,
      override: null,
      source: effective ? 'platform-grant' : 'platform-none',
      locked: false,
    };
  }
  if (member.membership_role === 'owner' || member.membership_role === 'admin') {
    return {
      effective: true,
      inherited: true,
      override: null,
      source: 'membership',
      locked: true,
    };
  }
  const inherited = rolePermissions.includes(permissionKey);
  const override = overrides[permissionKey] ?? null;
  const effective = override ? override === 'grant' : inherited;
  return {
    effective,
    inherited,
    override,
    source: override
      ? override === 'grant'
        ? 'grant-override'
        : 'deny-override'
      : 'inherited',
    locked: false,
  };
}

/**
 * Checkbox click semantics for a member cell. An explicit override is a
 * temporary exception, so clicking it first removes the override and returns
 * the member to inheritance. Clicking an inherited cell creates only the
 * minimal exception needed to flip the effective value.
 */
export function nextMemberOverrides(
  overrides: OverrideMap,
  rolePermissions: readonly string[],
  permissionKey: string
): OverrideMap {
  const next = { ...overrides };
  if (next[permissionKey]) {
    delete next[permissionKey];
  } else {
    next[permissionKey] = rolePermissions.includes(permissionKey)
      ? 'deny'
      : 'grant';
  }
  return next;
}

/** Set every permission in a module on or off with the minimum override set. */
export function setMemberModuleOverrides(
  overrides: OverrideMap,
  rolePermissions: readonly string[],
  permissionKeys: readonly string[],
  enabled: boolean
): OverrideMap {
  const next = { ...overrides };
  for (const key of permissionKeys) {
    const inherited = rolePermissions.includes(key);
    if (enabled) {
      if (inherited) delete next[key];
      else next[key] = 'grant';
    } else {
      if (inherited) next[key] = 'deny';
      else delete next[key];
    }
  }
  return next;
}

export function setRoleModulePermissions(
  selected: readonly string[],
  permissionKeys: readonly string[],
  enabled: boolean
): string[] {
  const next = new Set(selected);
  for (const key of permissionKeys) {
    if (enabled) next.add(key);
    else next.delete(key);
  }
  return uniqueSorted([...next]);
}

export function toggleKey(
  selected: readonly string[],
  permissionKey: string
): string[] {
  const next = new Set(selected);
  if (next.has(permissionKey)) next.delete(permissionKey);
  else next.add(permissionKey);
  return uniqueSorted([...next]);
}

export function diffKeys(before: readonly string[], after: readonly string[]) {
  const oldSet = new Set(before);
  const newSet = new Set(after);
  return {
    added: uniqueSorted([...newSet].filter((key) => !oldSet.has(key))),
    removed: uniqueSorted([...oldSet].filter((key) => !newSet.has(key))),
  };
}

export function diffOverrides(before: OverrideMap, after: OverrideMap) {
  const keys = uniqueSorted([...Object.keys(before), ...Object.keys(after)]);
  return keys.flatMap((key) => {
    const oldEffect = before[key] ?? null;
    const newEffect = after[key] ?? null;
    return oldEffect === newEffect
      ? []
      : [{ permission_key: key, before: oldEffect, after: newEffect }];
  });
}

export function moduleCheckState(
  permissionKeys: readonly string[],
  isEffective: (key: string) => boolean
): 'checked' | 'unchecked' | 'indeterminate' {
  const count = permissionKeys.filter(isEffective).length;
  if (count === 0) return 'unchecked';
  if (count === permissionKeys.length) return 'checked';
  return 'indeterminate';
}

export function memberMatches(
  member: MatrixMember,
  search: string,
  roleFilter: string
): boolean {
  if (roleFilter !== 'all') {
    if (roleFilter === 'administrators') {
      if (!['owner', 'admin'].includes(member.membership_role)) return false;
    } else if (member.role_id !== roleFilter) {
      return false;
    }
  }
  const term = search.trim().toLowerCase();
  if (!term) return true;
  return `${member.full_name ?? ''} ${member.email ?? ''} ${member.membership_role} ${member.status}`
    .toLowerCase()
    .includes(term);
}
