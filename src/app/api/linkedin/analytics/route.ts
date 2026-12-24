import { NextResponse } from 'next/server';
import {
  requireAnyPermission,
  toErrorResponse,
} from '@/lib/auth/account';

const ANALYTICS_LOOKBACK_DAYS = 90;

export async function GET() {
  try {
    const { supabase, accountId } = await requireAnyPermission([
      'linkedin.view',
      'linkedin.manage',
    ]);

    const since = new Date(
      Date.now() - ANALYTICS_LOOKBACK_DAYS * 24 * 60 * 60 * 1000
    )
      .toISOString()
      .slice(0, 10);

    const [dailyRes, postMetricsRes, configRes] = await Promise.all([
      supabase
        .from('linkedin_metrics_daily')
        .select('*')
        .eq('account_id', accountId)
        .gte('metric_date', since)
        .order('metric_date', { ascending: true })
        .limit(120),
      supabase
        .from('linkedin_post_metrics')
        .select(
          '*, post:linkedin_posts(id, post_urn, commentary, permalink, published_at, content_type, source, deleted_at)'
        )
        .eq('account_id', accountId)
        .order('impressions', { ascending: false })
        .limit(50),
      supabase
        .from('linkedin_config')
        .select('last_analytics_synced_at')
        .eq('account_id', accountId)
        .maybeSingle(),
    ]);

    if (dailyRes.error) {
      return NextResponse.json(
        { error: dailyRes.error.message },
        { status: 500 }
      );
    }
    if (postMetricsRes.error) {
      return NextResponse.json(
        { error: postMetricsRes.error.message },
        { status: 500 }
      );
    }

    const posts = (postMetricsRes.data ?? []).filter((row) => {
      const post = row.post as { deleted_at: string | null } | null;
      return !post?.deleted_at;
    });

    return NextResponse.json({
      daily: dailyRes.data ?? [],
      posts,
      last_analytics_synced_at:
        configRes.data?.last_analytics_synced_at ?? null,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
