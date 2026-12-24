import type { SupabaseClient } from '@supabase/supabase-js';
import {
  LinkedInApiError,
  getFollowerStatistics,
  getOrganizationNetworkSize,
  getPageStatistics,
  getPostShareStatistics,
  getShareStatistics,
} from './api';
import {
  LinkedInReauthRequiredError,
  withValidLinkedInToken,
  type LinkedInStoredConfig,
} from './tokens';

export const LINKEDIN_ANALYTICS_WINDOW_DAYS = 30;
export const LINKEDIN_ANALYTICS_STALE_MS = 30 * 60 * 1000;
export const LINKEDIN_ANALYTICS_MAX_POSTS = 20;

export interface LinkedInAnalyticsSyncResult {
  success: true;
  days: number;
  posts: number;
  warnings: string[];
}

export function analyticsIsDue(
  config: LinkedInStoredConfig,
  now = Date.now()
): boolean {
  if (!config.last_analytics_synced_at) return true;
  const last = Date.parse(config.last_analytics_synced_at);
  return !Number.isFinite(last) || now - last >= LINKEDIN_ANALYTICS_STALE_MS;
}

function dateKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export async function syncLinkedInAnalytics(
  admin: SupabaseClient,
  config: LinkedInStoredConfig
): Promise<LinkedInAnalyticsSyncResult> {
  if (!config.organization_urn) {
    throw new LinkedInReauthRequiredError(
      'No LinkedIn Company Page is selected. Please reconnect in Settings → LinkedIn.'
    );
  }
  return withValidLinkedInToken(admin, config, (accessToken) =>
    runLinkedInAnalyticsSync(admin, config, accessToken)
  );
}

export async function runLinkedInAnalyticsSync(
  admin: SupabaseClient,
  config: LinkedInStoredConfig,
  accessToken: string
): Promise<LinkedInAnalyticsSyncResult> {
  const organizationUrn = config.organization_urn;
  if (!organizationUrn) {
    throw new LinkedInReauthRequiredError(
      'No LinkedIn Company Page is selected. Please reconnect in Settings → LinkedIn.'
    );
  }

  const now = Date.now();
  const endMs = now;
  const startMs = now - LINKEDIN_ANALYTICS_WINDOW_DAYS * 24 * 60 * 60 * 1000;
  const startDate = dateKey(startMs);
  const today = dateKey(now);
  const warnings: string[] = [];
  const daily = new Map<string, Record<string, unknown>>();
  let sourceSuccesses = 0;
  let firstError: unknown = null;

  const runSource = async <T>(
    label: string,
    fn: () => Promise<T>,
    countsAsSource = true
  ): Promise<T | null> => {
    try {
      const result = await fn();
      if (countsAsSource) sourceSuccesses += 1;
      return result;
    } catch (err) {
      if (err instanceof LinkedInReauthRequiredError) throw err;
      if (
        err instanceof LinkedInApiError &&
        (err.status === 401 || err.status === 429)
      ) {
        throw err;
      }
      if (!firstError) firstError = err;
      const message = err instanceof Error ? err.message : 'Unknown error';
      warnings.push(`${label}: ${message}`);
      console.warn(`[linkedin-analytics] ${label} failed:`, message);
      return null;
    }
  };

  const { data: existingRows, error: existingError } = await admin
    .from('linkedin_metrics_daily')
    .select(
      'metric_date, followers_total, follower_gain, page_views, unique_page_views, impressions, unique_impressions, clicks, likes, comments, shares, engagement'
    )
    .eq('linkedin_config_id', config.id)
    .gte('metric_date', startDate);
  if (existingError) {
    warnings.push(`existing metrics: ${existingError.message}`);
  }
  const existingByDate = new Map<string, Record<string, unknown>>(
    (existingRows ?? []).map((row) => [
      String((row as { metric_date: string }).metric_date),
      row as Record<string, unknown>,
    ])
  );

  const rowFor = (date: string): Record<string, unknown> => {
    let row = daily.get(date);
    if (!row) {
      const existing = existingByDate.get(date);
      row = {
        account_id: config.account_id,
        linkedin_config_id: config.id,
        metric_date: date,
        followers_total: existing?.followers_total ?? null,
        follower_gain: existing?.follower_gain ?? 0,
        page_views: existing?.page_views ?? 0,
        unique_page_views: existing?.unique_page_views ?? 0,
        impressions: existing?.impressions ?? 0,
        unique_impressions: existing?.unique_impressions ?? 0,
        clicks: existing?.clicks ?? 0,
        likes: existing?.likes ?? 0,
        comments: existing?.comments ?? 0,
        shares: existing?.shares ?? 0,
        engagement: existing?.engagement ?? 0,
      };
      daily.set(date, row);
    }
    return row;
  };

  const followersTotal = await runSource('followers total', () =>
    getOrganizationNetworkSize(organizationUrn, accessToken)
  );
  if (followersTotal !== null) {
    rowFor(today).followers_total = followersTotal;
  }

  const followerPoints = await runSource('follower gains', () =>
    getFollowerStatistics({
      organizationUrn,
      accessToken,
      startMs,
      endMs,
    })
  );
  if (followerPoints) {
    for (const point of followerPoints) {
      rowFor(point.date).follower_gain = point.gain;
    }
  }

  const pagePoints = await runSource('page stats', () =>
    getPageStatistics({
      organizationUrn,
      accessToken,
      startMs,
      endMs,
    })
  );
  if (pagePoints) {
    for (const point of pagePoints) {
      const row = rowFor(point.date);
      row.page_views = point.pageViews;
      row.unique_page_views = point.uniquePageViews;
    }
  }

  const sharePoints = await runSource('share stats', () =>
    getShareStatistics({
      organizationUrn,
      accessToken,
      startMs,
      endMs,
    })
  );
  if (sharePoints) {
    for (const point of sharePoints) {
      const row = rowFor(point.date);
      row.impressions = point.impressions;
      row.unique_impressions = point.uniqueImpressions;
      row.clicks = point.clicks;
      row.likes = point.likes;
      row.comments = point.comments;
      row.shares = point.shares;
      row.engagement = point.engagement;
    }
  }

  let postMetricCount = 0;
  const postRows = await runSource(
    'post list',
    async () => {
      const { data, error } = await admin
        .from('linkedin_posts')
        .select('id, post_urn')
        .eq('linkedin_config_id', config.id)
        .eq('account_id', config.account_id)
        .is('deleted_at', null)
        .order('published_at', { ascending: false, nullsFirst: false })
        .limit(LINKEDIN_ANALYTICS_MAX_POSTS);
      if (error) throw new Error(error.message);
      return (data ?? []) as Array<{ id: string; post_urn: string }>;
    },
    false
  );

  if (postRows && postRows.length > 0) {
    const postStats = await runSource('post stats', () =>
      getPostShareStatistics({
        organizationUrn,
        accessToken,
        postUrns: postRows.map((post) => post.post_urn),
      })
    );
    if (postStats !== null) {
      const statsByUrn = new Map(
        postStats.map((stat) => [stat.postUrn, stat])
      );
      const syncedAt = new Date(now).toISOString();
      const rows = postRows.map((post) => {
        const stat = statsByUrn.get(post.post_urn);
        return {
          account_id: config.account_id,
          linkedin_config_id: config.id,
          post_id: post.id,
          impressions: stat?.impressions ?? 0,
          unique_impressions: stat?.uniqueImpressions ?? 0,
          clicks: stat?.clicks ?? 0,
          likes: stat?.likes ?? 0,
          comments: stat?.comments ?? 0,
          shares: stat?.shares ?? 0,
          engagement: stat?.engagement ?? 0,
          synced_at: syncedAt,
          updated_at: syncedAt,
        };
      });
      const { error: upsertError } = await admin
        .from('linkedin_post_metrics')
        .upsert(rows, { onConflict: 'post_id' });
      if (upsertError) {
        warnings.push(`post metrics save: ${upsertError.message}`);
      } else {
        postMetricCount = rows.length;
      }
    }
  }

  if (sourceSuccesses === 0 && firstError) {
    throw firstError;
  }

  const syncedAt = new Date(now).toISOString();
  const rows = [...daily.values()].map((row) => ({
    ...row,
    synced_at: syncedAt,
    updated_at: syncedAt,
  }));
  if (rows.length > 0) {
    const { error } = await admin
      .from('linkedin_metrics_daily')
      .upsert(rows, { onConflict: 'linkedin_config_id,metric_date' });
    if (error) {
      throw new Error(`Could not store LinkedIn analytics: ${error.message}`);
    }
  }

  const { error: configError } = await admin
    .from('linkedin_config')
    .update({ last_analytics_synced_at: syncedAt })
    .eq('id', config.id);
  if (configError) {
    warnings.push(`analytics cursor: ${configError.message}`);
  }

  return {
    success: true,
    days: rows.length,
    posts: postMetricCount,
    warnings,
  };
}
