'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BarChart3,
  Eye,
  Heart,
  Loader2,
  RefreshCw,
  Users,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { MetricCard } from '@/components/dashboard/metric-card';
import { LazyBarChart as BarChart } from '@/components/tremor/bar-chart-lazy';
import { cn } from '@/lib/utils';
import type {
  LinkedInAnalyticsDaily,
  LinkedInAnalyticsResponse,
} from '@/types/linkedin';

const WINDOWS = [7, 30, 90] as const;
type WindowDays = (typeof WINDOWS)[number];

function formatDateLabel(date: string): string {
  const parsed = new Date(`${date}T00:00:00Z`);
  return parsed.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

function formatNumber(value: number): string {
  return value.toLocaleString();
}

function formatEngagement(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function sumWindow(rows: LinkedInAnalyticsDaily[]) {
  return rows.reduce(
    (acc, row) => {
      acc.followerGain += row.follower_gain;
      acc.pageViews += row.page_views;
      acc.impressions += row.impressions;
      acc.clicks += row.clicks;
      acc.likes += row.likes;
      acc.comments += row.comments;
      acc.shares += row.shares;
      return acc;
    },
    {
      followerGain: 0,
      pageViews: 0,
      impressions: 0,
      clicks: 0,
      likes: 0,
      comments: 0,
      shares: 0,
    }
  );
}

export function LinkedInAnalytics({ refreshKey = 0 }: { refreshKey?: number }) {
  const [data, setData] = useState<LinkedInAnalyticsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [days, setDays] = useState<WindowDays>(30);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/linkedin/analytics', {
        cache: 'no-store',
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(json?.error || 'Failed to load LinkedIn analytics');
      }
      setData(json as LinkedInAnalyticsResponse);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to load LinkedIn analytics'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const refresh = async () => {
    setRefreshing(true);
    try {
      const res = await fetch('/api/linkedin/analytics/refresh', {
        method: 'POST',
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(json?.error || 'Failed to refresh LinkedIn analytics');
      }
      const warnings = Array.isArray(json?.warnings) ? json.warnings : [];
      toast.success(
        `Analytics refreshed (${json?.days ?? 0} days${
          json?.posts ? `, ${json.posts} posts` : ''
        })`
      );
      if (warnings.length > 0) {
        toast.warning(`Some metrics were not refreshed: ${warnings[0]}`);
      }
      await load();
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : 'Failed to refresh LinkedIn analytics'
      );
    } finally {
      setRefreshing(false);
    }
  };

  const windowRows = useMemo(() => {
    if (!data) return [];
    const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);
    return data.daily.filter((row) => row.metric_date >= cutoff);
  }, [data, days]);

  const totals = useMemo(() => sumWindow(windowRows), [windowRows]);

  const followersTotal = useMemo(() => {
    if (!data) return null;
    for (let i = data.daily.length - 1; i >= 0; i -= 1) {
      if (data.daily[i].followers_total != null) {
        return data.daily[i].followers_total;
      }
    }
    return null;
  }, [data]);

  const performanceData = useMemo(
    () =>
      windowRows.map((row) => ({
        date: formatDateLabel(row.metric_date),
        Impressions: row.impressions,
        Clicks: row.clicks,
      })),
    [windowRows]
  );

  const followerData = useMemo(
    () =>
      windowRows.map((row) => ({
        date: formatDateLabel(row.metric_date),
        'Follower gains': row.follower_gain,
      })),
    [windowRows]
  );

  const hasPerformance = performanceData.some(
    (row) => row.Impressions > 0 || row.Clicks > 0
  );
  const hasFollowerGains = followerData.some(
    (row) => row['Follower gains'] !== 0
  );

  const posts = data?.posts ?? [];
  const engagements = totals.likes + totals.comments + totals.shares;

  if (loading && !data) {
    return (
      <div className="text-muted-foreground flex h-64 items-center justify-center gap-2 text-sm">
        <Loader2 className="h-4 w-4 animate-spin" />
        Loading LinkedIn analytics...
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="mx-auto max-w-lg py-16 text-center">
        <BarChart3 className="text-muted-foreground mx-auto h-8 w-8 opacity-50" />
        <p className="text-foreground mt-3 text-sm font-medium">
          Could not load analytics
        </p>
        <p className="text-muted-foreground mt-1 text-xs">{error}</p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mt-4"
          onClick={() => void load()}
        >
          Try again
        </Button>
      </div>
    );
  }

  const hasAnyData = (data?.daily.length ?? 0) > 0 || posts.length > 0;

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-foreground text-lg font-semibold">Analytics</h2>
          <p className="text-muted-foreground mt-1 text-sm">
            Organic Company Page metrics from LinkedIn
            {data?.last_analytics_synced_at
              ? ` · Last synced ${new Date(
                  data.last_analytics_synced_at
                ).toLocaleString()}`
              : ' · Not synced yet'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="bg-muted flex rounded-md p-0.5 text-xs">
            {WINDOWS.map((value) => (
              <button
                key={value}
                type="button"
                onClick={() => setDays(value)}
                className={cn(
                  'rounded px-2.5 py-1.5 transition-colors',
                  days === value
                    ? 'bg-background text-foreground font-medium shadow-xs'
                    : 'text-muted-foreground hover:text-foreground'
                )}
              >
                {value}d
              </button>
            ))}
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void refresh()}
            disabled={refreshing}
          >
            {refreshing ? (
              <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
            )}
            Refresh analytics
          </Button>
        </div>
      </div>

      {data && !data.last_analytics_synced_at && (
        <div className="border-border bg-muted/40 text-muted-foreground rounded-xl border p-4 text-xs">
          Analytics have not been fetched yet. Click{' '}
          <span className="text-foreground font-medium">
            Refresh analytics
          </span>{' '}
          (or Sync now) to load LinkedIn metrics. LinkedIn data can lag by up
          to 2 days.
        </div>
      )}

      {!hasAnyData ? (
        <div className="border-border bg-card rounded-xl border p-10 text-center">
          <BarChart3 className="text-muted-foreground mx-auto h-8 w-8 opacity-50" />
          <p className="text-foreground mt-3 text-sm font-medium">
            No analytics data yet
          </p>
          <p className="text-muted-foreground mt-1 text-xs">
            Refresh analytics to fetch follower, page view, and post engagement
            metrics from LinkedIn.
          </p>
        </div>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <MetricCard
              title="Followers"
              value={
                followersTotal != null ? formatNumber(followersTotal) : '—'
              }
              icon={Users}
              subtitle={`${
                totals.followerGain >= 0 ? '+' : ''
              }${formatNumber(totals.followerGain)} in last ${days} days`}
            />
            <MetricCard
              title="Impressions"
              value={formatNumber(totals.impressions)}
              icon={Eye}
              subtitle={`Last ${days} days`}
            />
            <MetricCard
              title="Engagements"
              value={formatNumber(engagements)}
              icon={Heart}
              subtitle={`${formatNumber(totals.likes)} likes · ${formatNumber(
                totals.comments
              )} comments · ${formatNumber(totals.shares)} shares`}
            />
            <MetricCard
              title="Page views"
              value={formatNumber(totals.pageViews)}
              icon={BarChart3}
              subtitle={`Last ${days} days`}
            />
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <section className="border-border bg-card rounded-xl border">
              <header className="border-border border-b px-5 py-4">
                <h3 className="text-foreground text-sm font-semibold">
                  Impressions &amp; clicks
                </h3>
                <p className="text-muted-foreground mt-0.5 text-xs">
                  Daily organic reach for the selected window
                </p>
              </header>
              <div className="p-5">
                {hasPerformance ? (
                  <BarChart
                    data={performanceData}
                    index="date"
                    categories={['Impressions', 'Clicks']}
                    colors={['blue', 'violet']}
                    valueFormatter={(value) => formatNumber(value)}
                    showLegend
                    yAxisWidth={56}
                    className="h-[240px]"
                  />
                ) : (
                  <div className="text-muted-foreground flex h-[240px] items-center justify-center text-xs">
                    No impressions or clicks recorded in this window yet.
                  </div>
                )}
              </div>
            </section>

            <section className="border-border bg-card rounded-xl border">
              <header className="border-border border-b px-5 py-4">
                <h3 className="text-foreground text-sm font-semibold">
                  Follower gains
                </h3>
                <p className="text-muted-foreground mt-0.5 text-xs">
                  Organic + paid follower growth per day
                </p>
              </header>
              <div className="p-5">
                {hasFollowerGains ? (
                  <BarChart
                    data={followerData}
                    index="date"
                    categories={['Follower gains']}
                    colors={['violet']}
                    valueFormatter={(value) => formatNumber(value)}
                    showLegend={false}
                    yAxisWidth={56}
                    className="h-[240px]"
                  />
                ) : (
                  <div className="text-muted-foreground flex h-[240px] items-center justify-center text-xs">
                    No follower changes recorded in this window yet.
                  </div>
                )}
              </div>
            </section>
          </div>

          <section className="border-border bg-card rounded-xl border">
            <header className="border-border border-b px-5 py-4">
              <h3 className="text-foreground text-sm font-semibold">
                Post performance
              </h3>
              <p className="text-muted-foreground mt-0.5 text-xs">
                Lifetime organic metrics for recent posts
              </p>
            </header>
            {posts.length === 0 ? (
              <p className="text-muted-foreground p-5 text-xs">
                No post metrics yet. Refresh analytics after syncing posts.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="text-muted-foreground border-border border-b text-left">
                    <tr>
                      <th className="px-4 py-2 font-medium">Post</th>
                      <th className="px-3 py-2 font-medium">Published</th>
                      <th className="px-3 py-2 text-right font-medium">
                        Impressions
                      </th>
                      <th className="px-3 py-2 text-right font-medium">
                        Clicks
                      </th>
                      <th className="px-3 py-2 text-right font-medium">
                        Likes
                      </th>
                      <th className="px-3 py-2 text-right font-medium">
                        Comments
                      </th>
                      <th className="px-3 py-2 text-right font-medium">
                        Shares
                      </th>
                      <th className="px-4 py-2 text-right font-medium">
                        Engagement
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-border divide-y">
                    {posts.slice(0, 20).map((metric) => (
                      <tr key={metric.id}>
                        <td className="max-w-[320px] px-4 py-2.5">
                          <p className="text-foreground line-clamp-2">
                            {metric.post?.commentary?.trim() || 'LinkedIn post'}
                          </p>
                          {metric.post?.permalink && (
                            <a
                              href={metric.post.permalink}
                              target="_blank"
                              rel="noreferrer"
                              className="text-muted-foreground hover:text-foreground mt-0.5 inline-block underline-offset-2 hover:underline"
                            >
                              Open on LinkedIn
                            </a>
                          )}
                        </td>
                        <td className="text-muted-foreground px-3 py-2.5 whitespace-nowrap">
                          {metric.post?.published_at
                            ? new Date(
                                metric.post.published_at
                              ).toLocaleDateString()
                            : '—'}
                        </td>
                        <td className="text-foreground px-3 py-2.5 text-right tabular-nums">
                          {formatNumber(metric.impressions)}
                        </td>
                        <td className="text-foreground px-3 py-2.5 text-right tabular-nums">
                          {formatNumber(metric.clicks)}
                        </td>
                        <td className="text-foreground px-3 py-2.5 text-right tabular-nums">
                          {formatNumber(metric.likes)}
                        </td>
                        <td className="text-foreground px-3 py-2.5 text-right tabular-nums">
                          {formatNumber(metric.comments)}
                        </td>
                        <td className="text-foreground px-3 py-2.5 text-right tabular-nums">
                          {formatNumber(metric.shares)}
                        </td>
                        <td className="text-foreground px-4 py-2.5 text-right tabular-nums">
                          {formatEngagement(metric.engagement)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
