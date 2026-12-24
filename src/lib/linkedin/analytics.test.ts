import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { LinkedInApiError } from './api';

vi.mock('./api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./api')>();
  return {
    ...actual,
    getOrganizationNetworkSize: vi.fn(),
    getFollowerStatistics: vi.fn(),
    getPageStatistics: vi.fn(),
    getShareStatistics: vi.fn(),
    getPostShareStatistics: vi.fn(),
  };
});

import {
  getFollowerStatistics,
  getOrganizationNetworkSize,
  getPageStatistics,
  getPostShareStatistics,
  getShareStatistics,
} from './api';
import {
  analyticsIsDue,
  runLinkedInAnalyticsSync,
} from './analytics';
import type { LinkedInStoredConfig } from './tokens';

interface FakeState {
  existingMetrics: Array<Record<string, unknown>>;
  posts: Array<{ id: string; post_urn: string }>;
  dailyUpserts: Array<Record<string, unknown>>;
  postMetricUpserts: Array<Record<string, unknown>>;
  configUpdates: Array<Record<string, unknown>>;
}

function fakeAdmin(state: FakeState): SupabaseClient {
  const selectChain = (table: string) => {
    const chain = {
      eq: () => chain,
      gte: () => chain,
      is: () => chain,
      order: () => chain,
      limit: () => chain,
      then: (
        resolve: (value: { data: unknown[]; error: null }) => unknown
      ) => {
        const data =
          table === 'linkedin_metrics_daily'
            ? state.existingMetrics
            : table === 'linkedin_posts'
              ? state.posts
              : [];
        return Promise.resolve({ data, error: null }).then(resolve);
      },
    };
    return chain;
  };

  const from = (table: string) => ({
    select: () => selectChain(table),
    upsert: (rows: unknown) => {
      const list = (Array.isArray(rows) ? rows : [rows]) as Array<
        Record<string, unknown>
      >;
      if (table === 'linkedin_metrics_daily') {
        state.dailyUpserts.push(...list);
      }
      if (table === 'linkedin_post_metrics') {
        state.postMetricUpserts.push(...list);
      }
      return Promise.resolve({ error: null });
    },
    update: (payload: Record<string, unknown>) => ({
      eq: async () => {
        if (table === 'linkedin_config') state.configUpdates.push(payload);
        return { error: null };
      },
    }),
  });

  return { from } as unknown as SupabaseClient;
}

function config(
  overrides: Partial<LinkedInStoredConfig> = {}
): LinkedInStoredConfig {
  return {
    id: 'config-1',
    account_id: 'account-1',
    organization_urn: 'urn:li:organization:111',
    access_token: 'token',
    refresh_token: null,
    token_expires_at: null,
    refresh_token_expires_at: null,
    status: 'connected',
    last_synced_at: null,
    last_analytics_synced_at: null,
    ...overrides,
  };
}

function emptyState(): FakeState {
  return {
    existingMetrics: [],
    posts: [],
    dailyUpserts: [],
    postMetricUpserts: [],
    configUpdates: [],
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-24T12:00:00.000Z'));
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('LinkedIn analytics helpers', () => {
  it('decides when analytics refresh is due', () => {
    const now = Date.parse('2026-12-24T12:00:00.000Z');
    expect(analyticsIsDue(config({ last_analytics_synced_at: null }), now)).toBe(
      true
    );
    expect(
      analyticsIsDue(
        config({
          last_analytics_synced_at: new Date(now - 10 * 60 * 1000).toISOString(),
        }),
        now
      )
    ).toBe(false);
    expect(
      analyticsIsDue(
        config({
          last_analytics_synced_at: new Date(now - 2 * 60 * 60 * 1000).toISOString(),
        }),
        now
      )
    ).toBe(true);
  });
});

describe('runLinkedInAnalyticsSync', () => {
  it('merges daily metrics, post metrics, and updates the cursor', async () => {
    const state = emptyState();
    state.posts = [{ id: 'post-1', post_urn: 'urn:li:share:1' }];
    const admin = fakeAdmin(state);

    vi.mocked(getOrganizationNetworkSize).mockResolvedValue(500);
    vi.mocked(getFollowerStatistics).mockResolvedValue([
      { date: '2026-12-23', gain: 5 },
    ]);
    vi.mocked(getPageStatistics).mockResolvedValue([
      { date: '2026-12-23', pageViews: 10, uniquePageViews: 8 },
    ]);
    vi.mocked(getShareStatistics).mockResolvedValue([
      {
        date: '2026-12-23',
        impressions: 100,
        uniqueImpressions: 80,
        clicks: 5,
        likes: 7,
        comments: 2,
        shares: 1,
        engagement: 0.15,
      },
    ]);
    vi.mocked(getPostShareStatistics).mockResolvedValue([
      {
        postUrn: 'urn:li:share:1',
        impressions: 50,
        uniqueImpressions: 40,
        clicks: 4,
        likes: 6,
        comments: 2,
        shares: 1,
        engagement: 0.26,
      },
    ]);

    const result = await runLinkedInAnalyticsSync(admin, config(), 'token');

    expect(result).toEqual({
      success: true,
      days: 2,
      posts: 1,
      warnings: [],
    });

    const dayRow = state.dailyUpserts.find(
      (row) => row.metric_date === '2026-12-23'
    );
    expect(dayRow).toMatchObject({
      follower_gain: 5,
      page_views: 10,
      unique_page_views: 8,
      impressions: 100,
      unique_impressions: 80,
      clicks: 5,
      likes: 7,
      comments: 2,
      shares: 1,
      engagement: 0.15,
    });
    const todayRow = state.dailyUpserts.find(
      (row) => row.metric_date === '2026-12-24'
    );
    expect(todayRow).toMatchObject({ followers_total: 500 });
    expect(state.postMetricUpserts).toHaveLength(1);
    expect(state.postMetricUpserts[0]).toMatchObject({
      post_id: 'post-1',
      impressions: 50,
      likes: 6,
      engagement: 0.26,
    });
    expect(state.configUpdates[0]).toMatchObject({
      last_analytics_synced_at: '2026-12-24T12:00:00.000Z',
    });
  });

  it('keeps existing values when a metric source fails', async () => {
    const state = emptyState();
    state.existingMetrics = [
      {
        metric_date: '2026-12-23',
        followers_total: null,
        follower_gain: 1,
        page_views: 0,
        unique_page_views: 0,
        impressions: 999,
        unique_impressions: 0,
        clicks: 0,
        likes: 0,
        comments: 0,
        shares: 0,
        engagement: 0,
      },
    ];
    const admin = fakeAdmin(state);

    vi.mocked(getOrganizationNetworkSize).mockResolvedValue(500);
    vi.mocked(getFollowerStatistics).mockResolvedValue([
      { date: '2026-12-23', gain: 5 },
    ]);
    vi.mocked(getPageStatistics).mockRejectedValue(
      new LinkedInApiError('Missing permission', 403)
    );
    vi.mocked(getShareStatistics).mockRejectedValue(
      new LinkedInApiError('Missing permission', 403)
    );

    const result = await runLinkedInAnalyticsSync(admin, config(), 'token');
    expect(result.warnings).toHaveLength(2);
    expect(result.success).toBe(true);

    const dayRow = state.dailyUpserts.find(
      (row) => row.metric_date === '2026-12-23'
    );
    expect(dayRow).toMatchObject({
      follower_gain: 5,
      impressions: 999,
    });
    expect(state.configUpdates).toHaveLength(1);
  });

  it('throws when every analytics source fails', async () => {
    const state = emptyState();
    const admin = fakeAdmin(state);
    const failure = new LinkedInApiError('Missing permission', 403);
    vi.mocked(getOrganizationNetworkSize).mockRejectedValue(failure);
    vi.mocked(getFollowerStatistics).mockRejectedValue(failure);
    vi.mocked(getPageStatistics).mockRejectedValue(failure);
    vi.mocked(getShareStatistics).mockRejectedValue(failure);

    await expect(
      runLinkedInAnalyticsSync(admin, config(), 'token')
    ).rejects.toBe(failure);
    expect(state.configUpdates).toHaveLength(0);
  });
});
