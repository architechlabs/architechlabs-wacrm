import { PERMISSIONS } from '@/lib/auth/permission-registry';
import { groupPermissions, type ModuleGroup } from './permission-matrix-model';

export interface EffectivePermissionSummary {
  groups: ModuleGroup[];
  unknownKeys: string[];
  grantedCount: number;
  totalCount: number;
}

/** Human-presentable registry entries for the member's effective keys. */
export function summarizeEffectivePermissions(
  keys: readonly string[]
): EffectivePermissionSummary {
  const uniqueKeys = new Set(keys);
  const organizationPermissions = PERMISSIONS.filter(
    (permission) => !permission.platform_only
  );
  const registryKeys = new Set<string>(
    organizationPermissions.map((permission) => permission.key)
  );
  const granted = organizationPermissions.filter((permission) =>
    uniqueKeys.has(permission.key)
  );
  const unknownKeys = [...uniqueKeys]
    .filter((key) => !registryKeys.has(key) && !key.startsWith('platform.'))
    .sort();

  return {
    groups: groupPermissions(granted),
    unknownKeys,
    grantedCount: granted.length + unknownKeys.length,
    totalCount: organizationPermissions.length,
  };
}

/** Admins implicitly see every line; members only their explicit grants. */
export function filterGrantedLines<T extends { id: string }>(
  lines: readonly T[],
  lineGrants: readonly string[],
  hasImplicitAccess: boolean
): T[] {
  if (hasImplicitAccess) return [...lines];
  const grants = new Set(lineGrants);
  return lines.filter((line) => grants.has(line.id));
}

export function isAdminTier(
  membershipRole: string | null | undefined
): boolean {
  return membershipRole === 'owner' || membershipRole === 'admin';
}
