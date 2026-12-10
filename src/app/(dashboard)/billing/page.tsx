'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { AlertTriangle, Loader2, RefreshCw, Wallet } from 'lucide-react';
import type { BillingResponse } from '@/lib/billing/types';
import {
  billingCacheKey,
  isBillingCacheFresh,
  readBillingCache,
  writeBillingCache,
} from '@/lib/billing/client-cache';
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
  const { profileLoading, user, accountId } = useAuth();
  const [range, setRange] = useState<RangeDays>(30);
  // Render mirror per range. The source of truth across navigations is
  // the module-level session cache (lib/billing/client-cache) — this
  // state is only what the current mount is showing.
  const [states, setStates] = useState<Partial<Record<RangeDays, LoadState>>>(
    {},
  );
  const [reloadToken, setReloadToken] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  // In-flight request keys (user:account:range). Results are cached
  // per-range and never invalidated, so a fetch completing "late"
  // (after the user switched ranges) is still valid data for that
  // range — there is no cancellation anywhere in this page on purpose.
  const inflight = useRef(new Set<string>());

  const userId = user?.id ?? null;

  const load = useCallback(
    async (r: RangeDays) => {
      if (!userId || !accountId) return;
      const key = billingCacheKey(userId, accountId, r);
      if (inflight.current.has(key)) return;
      inflight.current.add(key);
      setStates((prev) =>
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
        writeBillingCache(key, data);
        setStates((prev) => ({ ...prev, [r]: { status: 'ready', data } }));
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Request failed';
        // A failed BACKGROUND revalidation must not blank data already
        // on screen — only surface the error state when there was
        // nothing cached to show.
        setStates((prev) =>
          prev[r]?.status === 'ready'
            ? prev
            : { ...prev, [r]: { status: 'error', message } },
        );
      } finally {
        inflight.current.delete(key);
      }
    },
    [userId, accountId],
  );

  useEffect(() => {
    if (profileLoading || !userId || !accountId) return;
    const key = billingCacheKey(userId, accountId, range);
    const entry = readBillingCache(key);

    // Seed from the session cache first — this is what makes revisits
    // render instantly instead of showing skeletons for 5-7s.
    setStates((prev) => {
      if (prev[range]) return prev;
      if (entry) return { ...prev, [range]: { status: 'ready', data: entry.data } };
      return { ...prev, [range]: { status: 'loading' } };
    });

    // Stale-while-revalidate: fresh entries render as-is, stale entries
    // render instantly AND refresh silently in the background, missing
    // entries go through the normal skeleton flow.
    if (!entry || !isBillingCacheFresh(entry)) {
      void load(range);
    }
  }, [range, profileLoading, userId, accountId, load, reloadToken]);

  const state = states[range] ?? { status: 'loading' as const };

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await load(range);
    } finally {
      setRefreshing(false);
    }
  };

  const handleRetry = () => {
    setStates((prev) => {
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
        <div className="flex flex-col items-end gap-1.5">
          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1 rounded-lg bg-muted/60 p-1">
              {RANGES.map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setRange(r)}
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
            <Button
              variant="outline"
              size="icon-sm"
              onClick={handleRefresh}
              disabled={refreshing}
              aria-label={t('refresh')}
              title={t('refresh')}
            >
              <RefreshCw className={cn(refreshing && 'animate-spin')} />
            </Button>
          </div>
          {state.status === 'ready' ? (
            <DataAge generatedAt={state.data.generatedAt} />
          ) : null}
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

/**
 * How old the server's data is, computed from generatedAt — the honest
 * staleness signal, since the server cache may serve a body generated
 * up to its TTL ago. Ticks every 30s so the label never lies by much.
 * The clock lives in an effect because Date.now() during render
 * violates React's purity rules.
 */
function DataAge({ generatedAt }: { generatedAt: number }) {
  const t = useTranslations('Billing.page');
  const [nowSeconds, setNowSeconds] = useState<number | null>(null);

  useEffect(() => {
    const tick = () => setNowSeconds(Math.floor(Date.now() / 1000));
    tick();
    const id = setInterval(tick, 30_000);
    return () => clearInterval(id);
  }, []);

  if (nowSeconds === null) return null;
  const minutes = Math.max(0, Math.floor((nowSeconds - generatedAt) / 60));
  return (
    <p className="text-xs text-muted-foreground">
      {minutes < 1 ? t('updatedJustNow') : t('updatedAgo', { count: minutes })}
    </p>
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
