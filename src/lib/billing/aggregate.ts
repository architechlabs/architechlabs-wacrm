/**
 * Pure aggregation helpers for Payment & Billing.
 *
 * Everything here is side-effect free so it can be unit-tested against
 * canned Meta payloads. The API route wires the inputs (raw pricing
 * analytics points) and the page consumes the outputs; nothing in this
 * file knows about fetch, tokens, or Supabase.
 */

import type { PricingAnalyticsPoint } from '@/lib/whatsapp/meta-api'
import type {
  BillingOverviewTotals,
  CategoryBreakdownRow,
  CountryBreakdownRow,
  DailyBillingPoint,
  LineBillingAnalytics,
  LineBillingResult,
  TierProgressRow,
} from './types'

const DAY_SECONDS = 86400

function dayLabel(unixSeconds: number): string {
  return new Date(unixSeconds * 1000).toISOString().slice(0, 10)
}

/** Prices/volumes bucket by pricing category; unknown/missing → SERVICE-free rows still count as usage. */
function categoryOf(point: PricingAnalyticsPoint): string {
  return point.pricingCategory || 'UNKNOWN'
}

/**
 * Bucket pricing points into a continuous per-day series.
 *
 * Meta omits zero-activity days entirely, so days without rows are
 * backfilled with empty buckets — the chart renders a continuous axis
 * either way. `rangeDays` counts back from today (UTC), matching how
 * the route computes its start/end window.
 */
export function aggregateDaily(
  points: PricingAnalyticsPoint[],
  rangeDays: number,
  nowSeconds: number,
): DailyBillingPoint[] {
  const byDay = new Map<string, DailyBillingPoint>()
  for (const point of points) {
    const day = dayLabel(point.start)
    let bucket = byDay.get(day)
    if (!bucket) {
      bucket = { day, categories: {}, totalVolume: 0, totalCost: 0 }
      byDay.set(day, bucket)
    }
    const category = categoryOf(point)
    const entry = bucket.categories[category] ?? { volume: 0, cost: 0 }
    entry.volume += point.volume
    entry.cost = (entry.cost ?? 0) + point.cost
    bucket.categories[category] = entry
    bucket.totalVolume += point.volume
    bucket.totalCost = (bucket.totalCost ?? 0) + point.cost
  }

  // Backfill a continuous day axis ending today (UTC floor).
  const out: DailyBillingPoint[] = []
  const todayFloor = Math.floor(nowSeconds / DAY_SECONDS) * DAY_SECONDS
  for (let i = rangeDays - 1; i >= 0; i--) {
    const day = dayLabel(todayFloor - i * DAY_SECONDS)
    out.push(
      byDay.get(day) ?? { day, categories: {}, totalVolume: 0, totalCost: 0 },
    )
  }
  return out
}

function sortedDesc<T extends { volume: number; cost?: number }>(rows: T[]): T[] {
  // Cost-bearing rows sort by cost when present, otherwise by volume —
  // the most expensive slice is the one a billing viewer wants first.
  return rows.sort((a, b) => (b.cost ?? b.volume) - (a.cost ?? a.volume))
}

export function totalsByCategory(
  points: PricingAnalyticsPoint[],
): CategoryBreakdownRow[] {
  const totals = new Map<string, CategoryBreakdownRow>()
  for (const point of points) {
    const category = categoryOf(point)
    const row = totals.get(category) ?? { category, volume: 0, cost: 0 }
    row.volume += point.volume
    row.cost = (row.cost ?? 0) + point.cost
    totals.set(category, row)
  }
  return sortedDesc([...totals.values()])
}

export function totalsByCountry(
  points: PricingAnalyticsPoint[],
): CountryBreakdownRow[] {
  const totals = new Map<string, CountryBreakdownRow>()
  for (const point of points) {
    const country = point.country || 'UNKNOWN'
    const row = totals.get(country) ?? { country, volume: 0, cost: 0 }
    row.volume += point.volume
    row.cost = (row.cost ?? 0) + point.cost
    totals.set(country, row)
  }
  return sortedDesc([...totals.values()])
}

/** Convenience bundle: everything the line section renders, one call. */
export function buildLineAnalytics(
  points: PricingAnalyticsPoint[],
  rangeDays: number,
  nowSeconds: number,
): LineBillingAnalytics {
  const totalVolume = points.reduce((sum, p) => sum + p.volume, 0)
  const totalCost = points.reduce((sum, p) => sum + p.cost, 0)
  return {
    daily: aggregateDaily(points, rangeDays, nowSeconds),
    byCategory: totalsByCategory(points),
    byCountry: totalsByCountry(points),
    totalVolume,
    totalCost,
  }
}

/**
 * Distill monthly TIER-dimensioned points into per country+category
 * progress rows.
 *
 * Meta's tier strings are "<lower>:<upper>" with absolute cumulative
 * bounds ("MAX" when unbounded — marketing never tiers). A month that
 * crosses a tier boundary yields multiple rows for the same pair, so
 * cumulative volume is the sum across rows and the current tier is the
 * highest lower bound seen. Meta documents these figures as
 * approximate; the UI labels them accordingly.
 */
export function extractTierProgress(
  monthlyPoints: PricingAnalyticsPoint[],
): TierProgressRow[] {
  interface Acc {
    country: string
    category: string
    volume: number
    bestLower: number
    bestUpper: number | null
  }
  const groups = new Map<string, Acc>()
  for (const point of monthlyPoints) {
    if (!point.tier) continue
    const country = point.country || 'UNKNOWN'
    const category = categoryOf(point)
    const key = `${country}|${category}`
    const [lowerRaw, upperRaw] = point.tier.split(':')
    const lower = Number(lowerRaw)
    if (!Number.isFinite(lower)) continue
    const upper = upperRaw === 'MAX' ? null : Number(upperRaw)
    // A 0:MAX bracket means "no tier applies" — marketing messages never
    // tier. That's not progress information, so those rows are dropped;
    // a genuine top tier like "2000000:MAX" (lower > 0) still counts.
    if (upper === null && lower === 0) continue

    let acc = groups.get(key)
    if (!acc) {
      acc = { country, category, volume: 0, bestLower: lower, bestUpper: upper }
      groups.set(key, acc)
    }
    acc.volume += point.volume
    if (lower >= acc.bestLower) {
      acc.bestLower = lower
      acc.bestUpper = upper
    }
  }

  return [...groups.values()]
    .map((acc) => ({
      country: acc.country,
      category: acc.category,
      tierLower: acc.bestLower,
      tierUpper: acc.bestUpper,
      volume: acc.volume,
      remainingToNextTier:
        acc.bestUpper === null
          ? null
          : Math.max(0, acc.bestUpper - acc.volume),
    }))
    .sort((a, b) => b.volume - a.volume)
}

/**
 * Org overview totals grouped by currency. Costs are never summed
 * across currencies — mixing client WABAs in INR with ones in USD
 * would produce a meaningless number.
 */
export function buildOverview(
  lines: {
    currency?: string
    totalCost: number
    totalVolume: number
  }[],
): BillingOverviewTotals[] {
  const byCurrency = new Map<string, BillingOverviewTotals>()
  for (const line of lines) {
    const currency = line.currency || 'UNKNOWN'
    const row = byCurrency.get(currency) ?? { currency, cost: 0, volume: 0 }
    row.cost += line.totalCost
    row.volume += line.totalVolume
    byCurrency.set(currency, row)
  }
  return [...byCurrency.values()].sort((a, b) => b.cost - a.cost)
}

/**
 * Produce the member-safe copy of a line result.
 *
 * This is THE single choke point for the two-tier access model: every
 * cost field is dropped, plus the admin-only waba metadata and tier
 * rows (both pricing-adjacent). The route's leak test asserts no `cost`
 * key survives anywhere in the output. Anything admin-only added to
 * LineBillingResult in the future must be stripped here — the test
 * will catch a miss as long as fixtures include the new field.
 */
export function stripCosts(result: LineBillingResult): LineBillingResult {
  const stripped: LineBillingResult = {
    line: { ...result.line },
    error: result.error ? { ...result.error } : undefined,
  }
  if (!result.analytics) return stripped

  const daily: DailyBillingPoint[] = result.analytics.daily.map((point) => {
    const categories: DailyBillingPoint['categories'] = {}
    for (const [category, entry] of Object.entries(point.categories)) {
      categories[category] = { volume: entry.volume }
    }
    return { day: point.day, categories, totalVolume: point.totalVolume }
  })

  stripped.analytics = {
    daily,
    byCategory: result.analytics.byCategory.map((row) => ({
      category: row.category,
      volume: row.volume,
    })),
    byCountry: result.analytics.byCountry.map((row) => ({
      country: row.country,
      volume: row.volume,
    })),
    totalVolume: result.analytics.totalVolume,
  }
  return stripped
}
