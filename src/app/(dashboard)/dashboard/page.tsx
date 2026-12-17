"use client"

import { useCallback, useEffect, useMemo, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { useAuth } from '@/hooks/use-auth'
import { useWhatsAppNumber } from '@/hooks/use-whatsapp-number'
import { formatCurrency } from '@/lib/currency'
import {
  MessageSquare,
  UserPlus,
  DollarSign,
  Send,
  RefreshCw,
} from 'lucide-react'

import {
  loadActivity,
  loadConversationsSeries,
  loadDashboardOverview,
  loadPipelineDonut,
} from '@/lib/dashboard/queries'
import {
  readDashboardCache,
  writeDashboardCacheSection,
} from '@/lib/dashboard/dashboard-cache'
import type {
  ActivityItem,
  ConversationsSeriesPoint,
  DashboardOverview,
  PeakHourPoint,
  PipelineDonutData,
} from '@/lib/dashboard/types'

import { MetricCard } from '@/components/dashboard/metric-card'
import { SkeletonCard } from '@/components/dashboard/skeleton'
import { QuickActions } from '@/components/dashboard/quick-actions'
import { ConversationsChart } from '@/components/dashboard/conversations-chart'
import { PipelineDonut } from '@/components/dashboard/pipeline-donut'
import { ResponseTimeChart } from '@/components/dashboard/response-time-chart'
import { ActivityFeed } from '@/components/dashboard/activity-feed'
import {
  InboxAndDeliveryPanels,
  SmartAlertsBanner,
  TeamAndLinesPanels,
} from '@/components/dashboard/operations-panels'
import { cn } from '@/lib/utils'

import { useTranslations } from 'next-intl'

type RangeDays = 7 | 30 | 90
type LineScope = 'all' | 'selected'

export default function DashboardPage() {
  const t = useTranslations('Dashboard.page')
  const { defaultCurrency, accountId } = useAuth()
  const {
    selectedId: sidebarLineId,
    numbers: whatsappNumbers,
    selectNumber,
  } = useWhatsAppNumber()

  const [lineScope, setLineScope] = useState<LineScope>('all')
  const activeLineId = lineScope === 'selected' ? sidebarLineId : null
  const cacheKey = useMemo(
    () => (accountId ? `${accountId}:${activeLineId ?? 'all'}` : null),
    [accountId, activeLineId],
  )
  const selectedLineLabel = useMemo(() => {
    const match = whatsappNumbers.find((n) => n.id === sidebarLineId)
    return match?.display_phone_number || match?.verified_name || 'Selected line'
  }, [whatsappNumbers, sidebarLineId])

  const [overview, setOverview] = useState<DashboardOverview | null>(null)
  const [overviewLoading, setOverviewLoading] = useState(true)

  const [range, setRange] = useState<RangeDays>(30)
  const [series, setSeries] = useState<
    Record<RangeDays, ConversationsSeriesPoint[] | null>
  >({ 7: null, 30: null, 90: null })
  const [peakHours, setPeakHours] = useState<
    Record<RangeDays, PeakHourPoint[] | null>
  >({ 7: null, 30: null, 90: null })
  const [seriesLoading, setSeriesLoading] = useState(true)
  const [seriesError, setSeriesError] = useState<string | null>(null)

  const [pipeline, setPipeline] = useState<PipelineDonutData | null>(null)
  const [pipelineLoading, setPipelineLoading] = useState(true)

  const [activity, setActivity] = useState<ActivityItem[] | null>(null)
  const [activityLoading, setActivityLoading] = useState(true)

  const cacheSeries = useCallback(
    (r: RangeDays, s: ConversationsSeriesPoint[], p: PeakHourPoint[]) => {
      if (!cacheKey) return
      const existing = readDashboardCache(cacheKey)
      writeDashboardCacheSection(cacheKey, 'series', {
        ...(existing?.series ?? {}),
        [r]: s,
      })
      writeDashboardCacheSection(cacheKey, 'peakHours', {
        ...(existing?.peakHours ?? {}),
        [r]: p,
      })
    },
    [cacheKey],
  )

  const fetchSeries = useCallback(
    (r: RangeDays) => {
      const db = createClient()
      void loadConversationsSeries(db, r, activeLineId)
        .then((res) => {
          setSeries((prev) => ({ ...prev, [r]: res.data }))
          setPeakHours((prev) => ({ ...prev, [r]: res.peakHours }))
          setSeriesError(null)
          cacheSeries(r, res.data, res.peakHours)
        })
        .catch((err) => {
          const msg = err?.message ?? 'Could not load conversations chart'
          console.error('[dashboard] series failed:', msg)
          setSeriesError(msg)
        })
        .finally(() => setSeriesLoading(false))
    },
    [activeLineId, cacheSeries],
  )

  const loadAll = useCallback(() => {
    const db = createClient()

    void loadDashboardOverview(activeLineId)
      .then((ov) => {
        setOverview(ov)
        if (cacheKey) writeDashboardCacheSection(cacheKey, 'overview', ov)
      })
      .catch((err) =>
        console.error('[dashboard] overview failed:', err?.message ?? String(err)),
      )
      .finally(() => setOverviewLoading(false))

    fetchSeries(range)

    void loadPipelineDonut(db)
      .then((p) => {
        setPipeline(p)
        if (cacheKey) writeDashboardCacheSection(cacheKey, 'pipeline', p)
      })
      .catch((err) =>
        console.error('[dashboard] pipeline failed:', err?.message ?? String(err)),
      )
      .finally(() => setPipelineLoading(false))

    void loadActivity(db, 50)
      .then((a) => {
        setActivity(a)
        if (cacheKey) writeDashboardCacheSection(cacheKey, 'activity', a)
      })
      .catch((err) =>
        console.error('[dashboard] activity failed:', err?.message ?? String(err)),
      )
      .finally(() => setActivityLoading(false))
  }, [activeLineId, cacheKey, fetchSeries, range])

  useEffect(() => {
    if (!cacheKey) return
    const cached = readDashboardCache(cacheKey)
    /* eslint-disable react-hooks/set-state-in-effect */
    setSeries({
      7: cached?.series?.[7] ?? null,
      30: cached?.series?.[30] ?? null,
      90: cached?.series?.[90] ?? null,
    })
    setPeakHours({
      7: cached?.peakHours?.[7] ?? null,
      30: cached?.peakHours?.[30] ?? null,
      90: cached?.peakHours?.[90] ?? null,
    })
    if (cached?.overview) {
      setOverview(cached.overview)
      setOverviewLoading(false)
    } else {
      setOverview(null)
    }
    if (cached?.pipeline) {
      setPipeline(cached.pipeline)
      setPipelineLoading(false)
    }
    if (cached?.activity) {
      setActivity(cached.activity)
      setActivityLoading(false)
    }
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [cacheKey])

  useEffect(() => {
    loadAll()
  }, [loadAll])

  const handleRangeChange = useCallback(
    (r: RangeDays) => {
      setRange(r)
      if (series[r] !== null) {
        setSeriesError(null)
        return
      }
      fetchSeries(r)
    },
    [series, fetchSeries],
  )

  const handleSelectLineFromTable = useCallback(
    (lineId: string) => {
      selectNumber(lineId)
      setLineScope('selected')
    },
    [selectNumber],
  )

  const metrics = overview?.metrics ?? null

  return (
    <div className="space-y-5">
      {/* Header + Line Scope Toggle + Refresh */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">{t('title')}</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {t('description')}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {whatsappNumbers.length > 0 && (
            <div className="inline-flex items-center rounded-lg border border-border bg-muted/60 p-1 text-xs">
              <button
                type="button"
                onClick={() => setLineScope('all')}
                className={cn(
                  'rounded-md px-2.5 py-1 font-medium transition-colors',
                  lineScope === 'all'
                    ? 'bg-background text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                All numbers
              </button>
              <button
                type="button"
                disabled={!sidebarLineId}
                onClick={() => setLineScope('selected')}
                className={cn(
                  'max-w-[180px] truncate rounded-md px-2.5 py-1 font-medium transition-colors disabled:opacity-50',
                  lineScope === 'selected'
                    ? 'bg-background text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground',
                )}
                title={selectedLineLabel}
              >
                {selectedLineLabel}
              </button>
            </div>
          )}
          <button
            type="button"
            onClick={() => {
              setOverviewLoading(true)
              setSeriesLoading(true)
              setSeriesError(null)
              loadAll()
            }}
            disabled={overviewLoading || seriesLoading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-muted disabled:opacity-60"
          >
            <RefreshCw
              className={cn(
                'h-3.5 w-3.5',
                (overviewLoading || seriesLoading) && 'animate-spin',
              )}
            />
            Refresh
          </button>
        </div>
      </div>

      {/* Smart Alerts */}
      {overview && overview.alerts.length > 0 && (
        <SmartAlertsBanner alerts={overview.alerts} />
      )}

      {/* Business Overview KPIs */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {overviewLoading && !metrics ? (
          Array.from({ length: 4 }).map((_, i) => <SkeletonCard key={i} />)
        ) : metrics ? (
          <>
            <MetricCard
              title={t('activeConversations')}
              value={metrics.activeConversations.current.toLocaleString()}
              icon={MessageSquare}
              delta={{
                sign: metrics.activeConversations.previous,
                label: deltaLabel(
                  metrics.activeConversations.previous,
                  t('newTodayVsYesterday'),
                  t('noChange', { suffix: t('newTodayVsYesterday') }),
                ),
              }}
            />
            <MetricCard
              title={t('newContactsToday')}
              value={metrics.newContactsToday.current.toLocaleString()}
              icon={UserPlus}
              delta={{
                sign:
                  metrics.newContactsToday.current -
                  metrics.newContactsToday.previous,
                label: deltaLabel(
                  metrics.newContactsToday.current -
                    metrics.newContactsToday.previous,
                  t('vsYesterday'),
                  t('noChange', { suffix: t('vsYesterday') }),
                ),
              }}
            />
            <MetricCard
              title={t('openDealsValue')}
              value={formatCurrency(metrics.openDealsValue, defaultCurrency)}
              icon={DollarSign}
              subtitle={t('openDeals', { count: metrics.openDealsCount })}
            />
            <MetricCard
              title={t('messagesSentToday')}
              value={metrics.messagesSentToday.current.toLocaleString()}
              icon={Send}
              delta={{
                sign:
                  metrics.messagesSentToday.current -
                  metrics.messagesSentToday.previous,
                label: deltaLabel(
                  metrics.messagesSentToday.current -
                    metrics.messagesSentToday.previous,
                  t('vsYesterday'),
                  t('noChange', { suffix: t('vsYesterday') }),
                ),
              }}
            />
          </>
        ) : null}
      </div>

      {/* Quick actions */}
      <QuickActions />

      {/* Inbox Health + Message Delivery Health */}
      <InboxAndDeliveryPanels
        inboxHealth={overview?.inboxHealth ?? null}
        deliveryHealth={overview?.deliveryHealth ?? null}
        loading={overviewLoading && !overview}
      />

      {/* Charts row */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-5">
        <div className="h-full lg:col-span-3">
          <ConversationsChart
            series={series}
            peakHours={peakHours}
            loading={seriesLoading}
            error={seriesError}
            onRetry={() => fetchSeries(range)}
            range={range}
            onRangeChange={handleRangeChange}
          />
        </div>
        <div className="h-full lg:col-span-2">
          <PipelineDonut
            data={pipeline}
            loading={pipelineLoading}
            currency={defaultCurrency}
          />
        </div>
      </div>

      {/* Response time + SLA Monitoring */}
      <ResponseTimeChart
        data={overview?.responseTime ?? null}
        sla={overview?.sla ?? null}
        loading={overviewLoading && !overview}
      />

      {/* Team Performance + WhatsApp Line Comparison */}
      <TeamAndLinesPanels
        team={overview?.teamPerformance ?? []}
        lines={overview?.lineComparison ?? []}
        loading={overviewLoading && !overview}
        onSelectLine={handleSelectLineFromTable}
      />

      {/* Activity feed */}
      <ActivityFeed items={activity} loading={activityLoading} />
    </div>
  )
}

function deltaLabel(delta: number, suffix: string, noChangeLabel: string): string {
  if (delta === 0) return noChangeLabel
  const sign = delta > 0 ? '+' : ''
  return `${sign}${delta.toLocaleString()} ${suffix}`
}
