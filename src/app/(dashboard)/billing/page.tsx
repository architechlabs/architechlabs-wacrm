'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { AlertTriangle, Loader2, RefreshCw, Wallet } from 'lucide-react';
import type { BillingResponse } from '@/lib/billing/types';
import { useAuth } from '@/hooks/use-auth';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { SkeletonCard } from '@/components/dashboard/skeleton';
import { EmptyState } from '@/components/dashboard/empty-state';
import { BillingOverview } from '@/components/billing/billing-overview';
import { LineBillingSection } from '@/components/billing/line-billing-section';

type RangeDays = 7 | 30 | 90;
const RANGES: RangeDays[] = [7, 30, 90];

type LoadState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; data: BillingResponse };

export default function BillingPage() {
  const t = useTranslations('Billing.page');
  const { profileLoading } = useAuth();
  const [range, setRange] = useState<RangeDays>(30);
  // Per-range cache mirrors the dashboard: switching back to a range
  // the user already opened is instant and doesn't re-hit Meta.
  const [cache, setCache] = useState<Partial<Record<RangeDays, LoadState>>>({});
  const [reloadToken, setReloadToken] = useState(0);
  // Ranges with a request in flight. Results are cached per-range and
  // never invalidated, so a fetch completing "late" (after the user
  // switched ranges) is still valid data for that range — there is no
  // cancellation anywhere in this page on purpose. An earlier version
  // aborted on effect cleanup, but the cleanup fired the moment the
  // loading state landed in the cache (cache is an effect dep), killing
  // every request before it could finish and leaving the page stuck on
  // "Fetching live data" forever.
  const inflight = useRef(new Set<RangeDays>());

  const load = useCallback(async (r: RangeDays) => {
    if (inflight.current.has(r)) return;
    inflight.current.add(r);
    setCache((prev) =>
      prev[r] ? prev : { ...prev, [r]: { status: 'loading' } },
    );
    try {
      const response = await fetch(`/api/whatsapp/billing?range=${r}`);
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(body?.error ?? `Request failed (${response.status})`);
      }
      const data = (await response.json()) as BillingResponse;
      setCache((prev) => ({ ...prev, [r]: { status: 'ready', data } }));
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Request failed';
      setCache((prev) => ({ ...prev, [r]: { status: 'error', message } }));
    } finally {
      inflight.current.delete(r);
    }
  }, []);

  useEffect(() => {
    if (profileLoading) return;
    if (cache[range]) return;
    void load(range);
  }, [range, cache, load, profileLoading, reloadToken]);

  const state = cache[range] ?? { status: 'loading' as const };

  const handleRangeChange = (r: RangeDays) => {
    setRange(r);
  };

  const handleRetry = () => {
    setCache((prev) => {
      const next = { ...prev };
      delete next[range];
      return next;
    });
    setReloadToken((v) => v + 1);
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-foreground">{t('title')}</h1>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            {t('description')}
          </p>
        </div>
        <div className="flex items-center gap-1 rounded-lg bg-muted/60 p-1">
          {RANGES.map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => handleRangeChange(r)}
              className={cn(
                'rounded-md px-3 py-1.5 text-xs font-medium transition-colors',
                range === r
                  ? 'bg-secondary text-secondary-foreground'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {t('days', { count: r })}
            </button>
          ))}
        </div>
      </div>

      {state.status === 'loading' ? (
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {Array.from({ length: 3 }).map((_, i) => (
              <SkeletonCard key={i} />
            ))}
          </div>
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            {t('fetchingLive')}
          </div>
        </div>
      ) : state.status === 'error' ? (
        <div className="flex flex-col items-start gap-3 rounded-xl border border-red-500/30 bg-red-500/5 px-5 py-4">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-red-400" aria-hidden />
            <p className="text-sm font-medium text-foreground">{t('loadError')}</p>
          </div>
          <p className="text-sm text-muted-foreground">{state.message}</p>
          <Button variant="outline" size="sm" onClick={handleRetry}>
            <RefreshCw className="mr-2 h-3.5 w-3.5" />
            {t('retry')}
          </Button>
        </div>
      ) : (
        <BillingContent data={state.data} range={range} />
      )}
    </div>
  );
}

function BillingContent({
  data,
  range,
}: {
  data: BillingResponse;
  range: RangeDays;
}) {
  const t = useTranslations('Billing.page');
  const isAdmin = data.viewerRole === 'admin';

  if (data.lines.length === 0) {
    return (
      <EmptyState
        icon={Wallet}
        title={isAdmin ? t('emptyNoLines') : t('emptyNoGrants')}
        hint={isAdmin ? t('emptyNoLinesHint') : t('emptyNoGrantsHint')}
      />
    );
  }

  return (
    <div className="space-y-8">
      {isAdmin && data.overview ? (
        <BillingOverview totals={data.overview} range={range} />
      ) : null}

      {!isAdmin ? (
        <p className="rounded-lg border border-border bg-card px-4 py-3 text-sm text-muted-foreground">
          {t('memberUsageNotice')}
        </p>
      ) : null}

      {data.lines.map((result) => (
        <LineBillingSection
          key={result.line.id}
          result={result}
          viewerRole={data.viewerRole}
        />
      ))}

      <p className="text-xs text-muted-foreground">{t('approximateNotice')}</p>
    </div>
  );
}
