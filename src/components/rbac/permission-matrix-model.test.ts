import { describe, expect, it } from 'vitest';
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
  setMemberModuleOverrides,
  setRoleModulePermissions,
  type MatrixMember,
  type MatrixPermission,
  type OverrideMap,
} from './permission-matrix-model';

const registry: MatrixPermission[] = [
  { key: 'contacts.view', module: 'contacts', action: 'view', name: 'View Contacts', description: '' },
  { key: 'contacts.edit', module: 'contacts', action: 'edit', name: 'Edit Contacts', description: '' },
  { key: 'contacts.delete', module: 'contacts', action: 'delete', name: 'Delete Contacts', description: '' },
  { key: 'inbox.send', module: 'inbox', action: 'send', name: 'Send Messages', description: '' },
  { key: 'inbox.view', module: 'inbox', action: 'view', name: 'View Inbox', description: '' },
  { key: 'platform.audit', module: 'platform', action: 'audit', name: 'Platform Audit', description: '', platform_only: true },
];

function member(overrides: MatrixMember['overrides'] = []): MatrixMember {
  return {
    user_id: 'member-a',
    full_name: 'Member A',
    email: 'a@example.com',
    membership_role: 'member',
    role_id: 'role-1',
    status: 'active',
    effective_permissions: [],
    line_ids: [],
    overrides,
  };
}

describe('permission matrix model', () => {
  it('groups live registry rows by CRM module and excludes platform-only rows', () => {
    const groups = groupPermissions(registry);
    expect(groups.map((group) => group.module)).toEqual(['inbox', 'contacts']);
    expect(groups[0].permissions.map((p) => p.key)).toEqual(['inbox.view', 'inbox.send']);
    expect(groups.flatMap((group) => group.permissions.map((p) => p.key))).not.toContain('platform.audit');
  });

  it('derives inherited, granted, denied, and locked member states', () => {
    const roleKeys = ['contacts.view', 'contacts.edit'];
    expect(memberPermissionState(member(), roleKeys, {}, 'contacts.view')).toMatchObject({
      effective: true,
      inherited: true,
      override: null,
      source: 'inherited',
    });
    expect(memberPermissionState(member(), roleKeys, { 'contacts.delete': 'grant' }, 'contacts.delete')).toMatchObject({
      effective: true,
      inherited: false,
      override: 'grant',
      source: 'grant-override',
    });
    expect(memberPermissionState(member(), roleKeys, { 'contacts.edit': 'deny' }, 'contacts.edit')).toMatchObject({
      effective: false,
      inherited: true,
      override: 'deny',
      source: 'deny-override',
    });
    expect(
      memberPermissionState({ ...member(), membership_role: 'admin' }, [], {}, 'contacts.delete')
    ).toMatchObject({ effective: true, locked: true, source: 'membership' });
  });

  it('derives platform-controlled state from explicit platform grants for any role', () => {
    const admin = { ...member(), membership_role: 'admin' as const };
    expect(
      memberPermissionState(admin, [], {}, 'calls.delete_recordings', {
        platformControlled: true,
        platformGrants: [],
      })
    ).toMatchObject({
      effective: false,
      locked: false,
      source: 'platform-none',
    });
    expect(
      memberPermissionState(admin, [], {}, 'calls.delete_recordings', {
        platformControlled: true,
        platformGrants: ['calls.delete_recordings'],
      })
    ).toMatchObject({
      effective: true,
      locked: false,
      source: 'platform-grant',
    });
  });

  it('cycles member cells through minimal exceptions and back to inheritance', () => {
    const roleKeys = ['contacts.view'];
    let overrides = nextMemberOverrides({}, roleKeys, 'contacts.delete');
    expect(overrides).toEqual({ 'contacts.delete': 'grant' });
    overrides = nextMemberOverrides(overrides, roleKeys, 'contacts.delete');
    expect(overrides).toEqual({});

    overrides = nextMemberOverrides({}, roleKeys, 'contacts.view');
    expect(overrides).toEqual({ 'contacts.view': 'deny' });
    overrides = nextMemberOverrides(overrides, roleKeys, 'contacts.view');
    expect(overrides).toEqual({});
  });

  it('selects and clears a whole module with the minimum override set', () => {
    const roleKeys = ['contacts.view'];
    const keys = ['contacts.view', 'contacts.edit', 'contacts.delete'];
    const enabled = setMemberModuleOverrides({}, roleKeys, keys, true);
    expect(enabled).toEqual({
      'contacts.edit': 'grant',
      'contacts.delete': 'grant',
    });
    const disabled = setMemberModuleOverrides({}, roleKeys, keys, false);
    expect(disabled).toEqual({ 'contacts.view': 'deny' });
    expect(moduleCheckState(keys, (key) => key === 'contacts.view')).toBe('indeterminate');
  });

  it('selects and clears whole modules for role defaults without affecting other roles', () => {
    const roleA = setRoleModulePermissions(['contacts.view'], ['contacts.view', 'contacts.edit'], true);
    const roleB = ['contacts.view'];
    expect(roleA).toEqual(['contacts.edit', 'contacts.view']);
    expect(roleB).toEqual(['contacts.view']);
    expect(setRoleModulePermissions(roleA, ['contacts.view', 'contacts.edit'], false)).toEqual([]);
  });

  it('keeps two members with the same role independent', () => {
    const roleKeys = ['contacts.view'];
    const userA = nextMemberOverrides({}, roleKeys, 'contacts.view');
    const userB = nextMemberOverrides({}, roleKeys, 'contacts.delete');
    expect(userA).toEqual({ 'contacts.view': 'deny' });
    expect(userB).toEqual({ 'contacts.delete': 'grant' });
    expect(userA).not.toEqual(userB);
  });

  it('serializes, compares, and diffs override maps for save review', () => {
    const before = overridesToMap([
      { permission_key: 'contacts.view', effect: 'deny' },
      { permission_key: 'contacts.edit', effect: 'grant' },
    ]);
    const after: OverrideMap = { ...before, 'contacts.view': 'grant' };
    delete after['contacts.edit'];
    expect(mapToOverrides(before)).toEqual([
      { permission_key: 'contacts.edit', effect: 'grant' },
      { permission_key: 'contacts.view', effect: 'deny' },
    ]);
    expect(diffOverrides(before, after)).toEqual([
      { permission_key: 'contacts.edit', before: 'grant', after: null },
      { permission_key: 'contacts.view', before: 'deny', after: 'grant' },
    ]);
  });

  it('reports role permission diffs for the pending-change review', () => {
    expect(diffKeys(['contacts.view'], ['contacts.view', 'contacts.delete'])).toEqual({
      added: ['contacts.delete'],
      removed: [],
    });
    expect(diffKeys(['contacts.view', 'contacts.edit'], ['contacts.view'])).toEqual({
      added: [],
      removed: ['contacts.edit'],
    });
  });

  it('finds existing members dynamically by name, email, role, and status', () => {
    const row = member();
    expect(memberMatches(row, 'member a', 'all')).toBe(true);
    expect(memberMatches(row, 'a@example.com', 'role-1')).toBe(true);
    expect(memberMatches(row, 'active', 'all')).toBe(true);
    expect(memberMatches(row, 'missing', 'all')).toBe(false);
    expect(memberMatches(row, '', 'other-role')).toBe(false);
    expect(memberMatches({ ...row, membership_role: 'owner' }, '', 'administrators')).toBe(true);
  });
});
