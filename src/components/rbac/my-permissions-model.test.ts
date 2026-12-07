import { describe, expect, it } from 'vitest';
import {
  filterGrantedLines,
  isAdminTier,
  summarizeEffectivePermissions,
} from './my-permissions-model';

describe('summarizeEffectivePermissions', () => {
  it('groups only granted registry permissions in module and action order', () => {
    const summary = summarizeEffectivePermissions([
      'contacts.view',
      'inbox.send',
      'inbox.view',
    ]);

    expect(summary.groups.map((group) => group.module)).toEqual([
      'inbox',
      'contacts',
    ]);
    expect(
      summary.groups[0]?.permissions.map((permission) => permission.key)
    ).toEqual(['inbox.view', 'inbox.send']);
    expect(summary.grantedCount).toBe(3);
    expect(summary.unknownKeys).toEqual([]);
  });

  it('deduplicates keys and excludes platform permissions', () => {
    const summary = summarizeEffectivePermissions([
      'inbox.view',
      'inbox.view',
      'platform.audit',
    ]);

    expect(
      summary.groups.flatMap((group) =>
        group.permissions.map((permission) => permission.key)
      )
    ).toEqual(['inbox.view']);
    expect(summary.grantedCount).toBe(1);
    expect(summary.unknownKeys).toEqual([]);
  });

  it('keeps unknown organization keys visible as forward-compatible raw keys', () => {
    const summary = summarizeEffectivePermissions(['future.feature']);

    expect(summary.groups).toEqual([]);
    expect(summary.unknownKeys).toEqual(['future.feature']);
    expect(summary.grantedCount).toBe(1);
  });
});

describe('filterGrantedLines', () => {
  const lines = [{ id: 'line-a' }, { id: 'line-b' }];

  it('limits members to explicitly granted lines', () => {
    expect(filterGrantedLines(lines, ['line-b'], false)).toEqual([
      { id: 'line-b' },
    ]);
  });

  it('keeps every visible line for implicit admin access', () => {
    expect(filterGrantedLines(lines, [], true)).toEqual(lines);
  });
});

describe('isAdminTier', () => {
  it('recognizes only owner and admin as implicit-access tiers', () => {
    expect(isAdminTier('owner')).toBe(true);
    expect(isAdminTier('admin')).toBe(true);
    expect(isAdminTier('member')).toBe(false);
    expect(isAdminTier(null)).toBe(false);
  });
});
