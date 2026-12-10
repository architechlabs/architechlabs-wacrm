import { describe, expect, it, beforeEach } from 'vitest';
import {
  readDashboardCache,
  writeDashboardCacheSection,
  clearDashboardCacheForTests,
} from './dashboard-cache';
import {
  readContactsCache,
  writeContactsCache,
  clearContactsCacheForTests,
} from '../contacts/contacts-cache';

describe('dashboard-cache', () => {
  beforeEach(() => clearDashboardCacheForTests());

  it('stores and reads sections per account', () => {
    writeDashboardCacheSection('acct-1', 'metrics', {
      activeConversations: { current: 5, previous: 4 },
    } as never);
    expect(readDashboardCache('acct-1')?.metrics?.activeConversations.current).toBe(5);
  });

  it('isolates accounts — impersonation cannot cross-contaminate', () => {
    writeDashboardCacheSection('acct-1', 'metrics', { activeConversations: { current: 1, previous: 0 } } as never);
    writeDashboardCacheSection('acct-2', 'metrics', { activeConversations: { current: 99, previous: 0 } } as never);
    expect(readDashboardCache('acct-1')?.metrics?.activeConversations.current).toBe(1);
    expect(readDashboardCache('acct-2')?.metrics?.activeConversations.current).toBe(99);
    expect(readDashboardCache('acct-3')).toBeUndefined();
  });

  it('merging one section preserves the others', () => {
    writeDashboardCacheSection('acct-1', 'metrics', { activeConversations: { current: 1, previous: 0 } } as never);
    writeDashboardCacheSection('acct-1', 'activity', [] as never);
    expect(readDashboardCache('acct-1')?.metrics).toBeDefined();
    expect(readDashboardCache('acct-1')?.activity).toEqual([]);
  });

  it('series ranges merge without clobbering each other', () => {
    const existing = readDashboardCache('acct-1')?.series ?? {};
    writeDashboardCacheSection('acct-1', 'series', { ...existing, 30: [] });
    const again = readDashboardCache('acct-1')?.series ?? {};
    writeDashboardCacheSection('acct-1', 'series', { ...again, 7: [] });
    const entry = readDashboardCache('acct-1');
    expect(entry?.series?.[30]).toEqual([]);
    expect(entry?.series?.[7]).toEqual([]);
  });
});

describe('contacts-cache', () => {
  beforeEach(() => clearContactsCacheForTests());

  it('stores and reads the landing view per line', () => {
    writeContactsCache('line-1', {
      contacts: [{ id: 'c1' } as never],
      totalCount: 42,
    });
    const entry = readContactsCache('line-1');
    expect(entry?.contacts).toHaveLength(1);
    expect(entry?.totalCount).toBe(42);
  });

  it('isolates lines', () => {
    writeContactsCache('line-1', { totalCount: 1 });
    writeContactsCache('line-2', { totalCount: 2 });
    expect(readContactsCache('line-1')?.totalCount).toBe(1);
    expect(readContactsCache('line-3')).toBeUndefined();
  });

  it('shallow-merges independent writes — tags write survives contacts write', () => {
    writeContactsCache('line-1', { tagsMap: { t1: { id: 't1' } as never } });
    writeContactsCache('line-1', { contacts: [], totalCount: 0 });
    const entry = readContactsCache('line-1');
    expect(entry?.tagsMap?.t1).toBeDefined();
    expect(entry?.contacts).toEqual([]);
  });
});
