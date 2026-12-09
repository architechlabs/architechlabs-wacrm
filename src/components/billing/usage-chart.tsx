'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { BarChart3 } from 'lucide-react'
import type { DailyBillingPoint } from '@/lib/billing/types'
import { EmptyState } from '@/components/dashboard/empty-state'
import { Skeleton } from '@/components/dashboard/skeleton'
import { cn } from '@/lib/utils'
import {
  categoryColor,
  categoryLabel,
  formatMoney,
  formatVolumeExact,
  orderedCategories,
} from './billing-utils'

// Same viewBox framing as the dashboard conversations chart — the SVG
// scales with CSS, so all drawing math stays in viewBox coordinates.
const VB_W = 760
const VB_H = 240
const PADDING = { top: 16, right: 16, bottom: 28, left: 44 }

interface UsageChartProps {
  daily: DailyBillingPoint[]
  /** What the bars measure. Admins can toggle; members are always volume. */
  metric: 'cost' | 'volume'
  onMetricChange?: (metric: 'cost' | 'volume') => void
  /** ISO currency for cost tooltips/axis — the WABA's own, never the account default. */
  currency?: string
  loading?: boolean
  /** Category translation helper is passed down so the tooltip/legend share it. */
  title: string
  description?: string
}

function niceCeil(value: number): number {
  if (value <= 0) return 1
  const exponent = Math.floor(Math.log10(value))
  const fraction = value / 10 ** exponent
  const niceFraction = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10
  return niceFraction * 10 ** exponent
}

export function UsageChart({
  daily,
  metric,
  onMetricChange,
  currency,
  loading,
  title,
  description,
}: UsageChartProps) {
  const t = useTranslations('Billing.chart')
  const tCat = useTranslations('Billing.categories')

  const categories = useMemo(() => {
    const found = new Set<string>()
    for (const point of daily) {
      for (const category of Object.keys(point.categories)) found.add(category)
    }
    return orderedCategories([...found])
  }, [daily])

  const totalFor = (point: DailyBillingPoint): number =>
    metric === 'cost' ? (point.totalCost ?? 0) : point.totalVolume

  const { maxY, ticks } = useMemo(() => {
    const max = daily.reduce((m, p) => Math.max(m, totalFor(p)), 0)
    const ceil = niceCeil(max)
    const rawTicks = [0, ceil / 4, ceil / 2, (3 * ceil) / 4, ceil]
    return { maxY: ceil, ticks: Array.from(new Set(rawTicks)) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [daily, metric])

  const hasData = daily.some((p) => totalFor(p) > 0)

  return (
    <section className="rounded-xl border border-border bg-card">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-5 py-4">
        <div>
          <h3 className="text-sm font-semibold text-foreground">{title}</h3>
          {description ? (
            <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>
          ) : null}
        </div>
        {onMetricChange ? (
          <div className="flex items-center gap-1 rounded-lg bg-muted/60 p-1">
            {(['cost', 'volume'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => onMetricChange(m)}
                className={cn(
                  'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                  metric === m
                    ? 'bg-secondary text-secondary-foreground'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {t(m === 'cost' ? 'metricCost' : 'metricVolume')}
              </button>
            ))}
          </div>
        ) : null}
      </header>

      <div className="p-5">
        {loading ? (
          <Skeleton className="h-[240px] w-full" />
        ) : !hasData ? (
          <EmptyState
            icon={BarChart3}
            title={t('noUsage')}
            hint={t('noUsageHint')}
          />
        ) : (
          <StackedBars
            daily={daily}
            categories={categories}
            metric={metric}
            currency={currency}
            maxY={maxY}
            ticks={ticks}
          />
        )}
      </div>

      {categories.length > 0 && hasData ? (
        <footer className="flex flex-wrap items-center gap-4 border-t border-border px-5 py-3 text-xs text-muted-foreground">
          {categories.map((category) => (
            <span key={category} className="flex items-center gap-1.5">
              <span
                className="h-2.5 w-2.5 rounded-full"
                style={{ backgroundColor: categoryColor(category) }}
              />
              {categoryLabel(tCat, category)}
            </span>
          ))}
        </footer>
      ) : null}
    </section>
  )
}

function StackedBars({
  daily,
  categories,
  metric,
  currency,
  maxY,
  ticks,
}: {
  daily: DailyBillingPoint[]
  categories: string[]
  metric: 'cost' | 'volume'
  currency?: string
  maxY: number
  ticks: number[]
}) {
  const t = useTranslations('Billing.chart')
  const tCat = useTranslations('Billing.categories')
  const [hover, setHover] = useState<{ idx: number; tooltipLeftPx: number } | null>(null)
  const svgRef = useRef<SVGSVGElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)

  const chartW = VB_W - PADDING.left - PADDING.right
  const chartH = VB_H - PADDING.top - PADDING.bottom
  const slotW = daily.length > 0 ? chartW / daily.length : 0
  // Bars breathe within their slot: narrow ranges look chunky, 90-day
  // views compress to thin strips rather than overlapping.
  const barW = Math.max(2, Math.min(28, slotW * 0.6))

  const yFor = (v: number) =>
    maxY === 0 ? PADDING.top + chartH : PADDING.top + chartH - (v / maxY) * chartH
  const xCenter = (i: number) => PADDING.left + i * slotW + slotW / 2

  const totalFor = (point: DailyBillingPoint): number =>
    metric === 'cost' ? (point.totalCost ?? 0) : point.totalVolume

  const formatValue = (v: number) =>
    metric === 'cost' ? formatMoney(v, currency) : formatVolumeExact(v)

  // Same CTM-inverse hover math as the dashboard line chart —
  // preserveAspectRatio letterboxing breaks naive rect math on wide
  // layouts. See conversations-chart.tsx for the full explanation.
  useEffect(() => {
    const svg = svgRef.current
    const wrap = wrapRef.current
    if (!svg || !wrap) return
    const onMove = (e: MouseEvent) => {
      const ctm = svg.getScreenCTM()
      if (!ctm) return
      const pt = svg.createSVGPoint()
      pt.x = e.clientX
      pt.y = e.clientY
      const local = pt.matrixTransform(ctm.inverse())
      if (local.x < PADDING.left - 8 || local.x > VB_W - PADDING.right + 8) {
        setHover(null)
        return
      }
      const idx = Math.max(
        0,
        Math.min(daily.length - 1, Math.floor((local.x - PADDING.left) / slotW)),
      )
      const dataPointPt = svg.createSVGPoint()
      dataPointPt.x = xCenter(idx)
      dataPointPt.y = 0
      const screen = dataPointPt.matrixTransform(ctm)
      const wrapRect = wrap.getBoundingClientRect()
      setHover({ idx, tooltipLeftPx: screen.x - wrapRect.left })
    }
    const onLeave = () => setHover(null)
    svg.addEventListener('mousemove', onMove)
    svg.addEventListener('mouseleave', onLeave)
    return () => {
      svg.removeEventListener('mousemove', onMove)
      svg.removeEventListener('mouseleave', onLeave)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [daily, slotW])

  const hovered = hover !== null ? daily[hover.idx] : null
  const labelStride = Math.max(1, Math.ceil(daily.length / 6))

  return (
    <div ref={wrapRef} className="relative w-full">
      <svg
        ref={svgRef}
        viewBox={`0 0 ${VB_W} ${VB_H}`}
        className="block h-auto w-full"
        role="img"
        aria-label={t('ariaUsage')}
      >
        {/* Horizontal gridlines + y ticks */}
        {ticks.map((tick) => (
          <g key={tick}>
            <line
              x1={PADDING.left}
              x2={VB_W - PADDING.right}
              y1={yFor(tick)}
              y2={yFor(tick)}
              className="stroke-border"
              strokeWidth={1}
              strokeDasharray={tick === 0 ? undefined : '3 4'}
            />
            <text
              x={PADDING.left - 8}
              y={yFor(tick) + 4}
              textAnchor="end"
              className="fill-muted-foreground"
              fontSize={10}
            >
              {metric === 'volume' ? formatVolumeExact(tick) : tick.toFixed(metric === 'cost' && tick < 10 ? 2 : 0)}
            </text>
          </g>
        ))}

        {/* Stacked bars */}
        {daily.map((point, i) => {
          // Stack upward: each segment starts where the previous ended.
          let accumulated = 0
          const segments = categories
            .map((category) => {
              const entry = point.categories[category]
              const value = entry
                ? metric === 'cost'
                  ? (entry.cost ?? 0)
                  : entry.volume
                : 0
              if (value <= 0) return null
              const yStart = yFor(accumulated + value)
              const height = Math.max(0.5, yFor(accumulated) - yFor(accumulated + value))
              accumulated += value
              return (
                <rect
                  key={category}
                  x={xCenter(i) - barW / 2}
                  y={yStart}
                  width={barW}
                  height={height}
                  fill={categoryColor(category)}
                  opacity={hover === null || hover.idx === i ? 1 : 0.35}
                  rx={1}
                />
              )
            })
            .filter(Boolean)
          return <g key={point.day}>{segments}</g>
        })}

        {/* X-axis labels, ~6 max */}
        {daily.map((point, i) =>
          i % labelStride === 0 || i === daily.length - 1 ? (
            <text
              key={point.day}
              x={xCenter(i)}
              y={VB_H - 8}
              textAnchor="middle"
              className="fill-muted-foreground"
              fontSize={10}
            >
              {point.day.slice(5)}
            </text>
          ) : null,
        )}

        {/* Hover crosshair */}
        {hover !== null ? (
          <line
            x1={xCenter(hover.idx)}
            x2={xCenter(hover.idx)}
            y1={PADDING.top}
            y2={PADDING.top + chartH}
            className="stroke-muted-foreground"
            strokeWidth={1}
            strokeDasharray="2 3"
            opacity={0.5}
          />
        ) : null}
      </svg>

      {/* Tooltip */}
      {hovered && hover ? (
        <div
          className="pointer-events-none absolute top-2 z-10 min-w-40 -translate-x-1/2 rounded-lg border border-border bg-popover px-3 py-2 text-xs shadow-lg"
          style={{ left: hover.tooltipLeftPx }}
        >
          <p className="mb-1.5 font-medium text-foreground">{hovered.day}</p>
          {categories.map((category) => {
            const entry = hovered.categories[category]
            if (!entry) return null
            const value = metric === 'cost' ? (entry.cost ?? 0) : entry.volume
            if (value <= 0) return null
            return (
              <div key={category} className="flex items-center justify-between gap-4 py-0.5">
                <span className="flex items-center gap-1.5 text-muted-foreground">
                  <span
                    className="h-2 w-2 rounded-full"
                    style={{ backgroundColor: categoryColor(category) }}
                  />
                  {categoryLabel(tCat, category)}
                </span>
                <span className="tabular-nums text-foreground">{formatValue(value)}</span>
              </div>
            )
          })}
          <div className="mt-1.5 flex items-center justify-between gap-4 border-t border-border pt-1.5">
            <span className="text-muted-foreground">{t('total')}</span>
            <span className="font-medium tabular-nums text-foreground">
              {formatValue(totalFor(hovered))}
            </span>
          </div>
        </div>
      ) : null}
    </div>
  )
}
