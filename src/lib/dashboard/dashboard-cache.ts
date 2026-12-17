/**
 * Session-scoped cache for the Dashboard widgets.
 *
 * Module-level so it survives client-side navigation — the dashboard
 * otherwise re-runs five Supabase queries (and shows five skeletons)
 * on every single visit. Sections populate independently, so the
 * cache is per-section too: whatever is present renders instantly on
 * revisit while a background refresh revalidates everything. There is
 * no freshness skip — dashboard metrics are cheap enough to always
 * revalidate, and stale-while-revalidate already removes the wait.
 *
 * Keyed by account: `useAuth().accountId` reflects the impersonated
 * org for platform owners, so workspaces can never cross-contaminate.
 */

import type {
  ActivityItem,
  ConversationsSeriesPoint,
  DashboardOverview,
  MetricsBundle,
  PeakHourPoint,
  PipelineDonutData,
  ResponseTimeSummary,
} from './types';

export interface DashboardCacheEntry {
  overview?: DashboardOverview;
  metrics?: MetricsBundle;
  series?: Partial<Record<7 | 30 | 90, ConversationsSeriesPoint[]>>;
  peakHours?: Partial<Record<7 | 30 | 90, PeakHourPoint[]>>;
  pipeline?: PipelineDonutData;
  responseTime?: ResponseTimeSummary;
  activity?: ActivityItem[];
}

const cache = new Map<string, DashboardCacheEntry>();

export function readDashboardCache(
  accountId: string,
): DashboardCacheEntry | undefined {
  return cache.get(accountId);
}

export function writeDashboardCacheSection<K extends keyof DashboardCacheEntry>(
  accountId: string,
  section: K,
  value: DashboardCacheEntry[K],
): void {
  const entry = cache.get(accountId) ?? {};
  entry[section] = value;
  cache.set(accountId, entry);
}

/** Test-only escape hatch. */
export function clearDashboardCacheForTests(): void {
  cache.clear();
}
