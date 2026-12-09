import { describe, expect, it } from 'vitest'
import type { PricingAnalyticsPoint } from '@/lib/whatsapp/meta-api'
import {
  aggregateDaily,
  buildLineAnalytics,
  buildOverview,
  extractTierProgress,
  stripCosts,
  totalsByCategory,
  totalsByCountry,
} from './aggregate'
import type { LineBillingResult } from './types'

const DAY = 86400
// Fixed "now" so day-bucket tests are deterministic: 2026-12-08T12:53:20Z
const NOW = 1765294400
const TODAY_FLOOR = Math.floor(NOW / DAY) * DAY

function point(overrides: Partial<PricingAnalyticsPoint>): PricingAnalyticsPoint {
  return {
    start: TODAY_FLOOR,
    end: TODAY_FLOOR + DAY,
    volume: 0,
    cost: 0,
    ...overrides,
  }
}

describe('aggregateDaily', () => {
  it('buckets points into their UTC day and sums cost/volume per category', () => {
    const points = [
      point({ pricingCategory: 'UTILITY', volume: 10, cost: 1.5 }),
      point({ pricingCategory: 'UTILITY', volume: 5, cost: 0.5 }),
      point({ pricingCategory: 'MARKETING', volume: 3, cost: 2.0 }),
    ]
    const series = aggregateDaily(points, 7, NOW)
    const today = series[series.length - 1]
    expect(today.totalVolume).toBe(18)
    expect(today.totalCost).toBeCloseTo(4.0)
    expect(today.categories.UTILITY.volume).toBe(15)
    expect(today.categories.UTILITY.cost).toBeCloseTo(2.0)
    expect(today.categories.MARKETING.volume).toBe(3)
  })

  it('backfills missing days so the series is continuous', () => {
    const series = aggregateDaily([], 7, NOW)
    expect(series).toHaveLength(7)
    expect(series.every((d) => d.totalVolume === 0)).toBe(true)
    // Days ascend, ending today.
    for (let i = 1; i < series.length; i++) {
      expect(series[i].day > series[i - 1].day).toBe(true)
    }
    expect(series[series.length - 1].day).toBe(
      new Date(TODAY_FLOOR * 1000).toISOString().slice(0, 10),
    )
  })

  it('puts older points in their own day bucket', () => {
    const points = [
      point({ start: TODAY_FLOOR - 2 * DAY, pricingCategory: 'SERVICE', volume: 7 }),
    ]
    const series = aggregateDaily(points, 7, NOW)
    const target = series[series.length - 3]
    expect(target.totalVolume).toBe(7)
    expect(series[series.length - 1].totalVolume).toBe(0)
  })
})

describe('totalsByCategory / totalsByCountry', () => {
  const points = [
    point({ pricingCategory: 'UTILITY', country: 'IN', volume: 10, cost: 1 }),
    point({ pricingCategory: 'MARKETING', country: 'IN', volume: 4, cost: 3 }),
    point({ pricingCategory: 'UTILITY', country: 'US', volume: 2, cost: 0.5 }),
    point({ pricingCategory: 'SERVICE', country: 'IN', volume: 20, cost: 0 }),
  ]

  it('aggregates cost+volume per category, most expensive first', () => {
    const rows = totalsByCategory(points)
    const utility = rows.find((r) => r.category === 'UTILITY')
    expect(utility?.volume).toBe(12)
    expect(utility?.cost).toBeCloseTo(1.5)
    // MARKETING cost 3 > UTILITY cost 1.5, so marketing leads.
    expect(rows[0].category).toBe('MARKETING')
    // Free service conversations still count as usage with zero cost.
    const service = rows.find((r) => r.category === 'SERVICE')
    expect(service?.volume).toBe(20)
    expect(service?.cost).toBe(0)
  })

  it('aggregates per country', () => {
    const rows = totalsByCountry(points)
    const india = rows.find((r) => r.country === 'IN')
    expect(india?.volume).toBe(34)
    expect(india?.cost).toBeCloseTo(4)
    expect(rows.find((r) => r.country === 'US')?.volume).toBe(2)
  })

  it('falls back to UNKNOWN buckets when dimensions are absent', () => {
    const rows = totalsByCountry([point({ volume: 1 })])
    expect(rows[0].country).toBe('UNKNOWN')
    expect(totalsByCategory([point({ volume: 1 })])[0].category).toBe('UNKNOWN')
  })
})

describe('extractTierProgress', () => {
  it('reads tier bounds and computes remaining volume to the next tier', () => {
    const rows = extractTierProgress([
      point({
        country: 'IN',
        pricingCategory: 'UTILITY',
        tier: '0:750000',
        volume: 100000,
      }),
    ])
    expect(rows).toHaveLength(1)
    expect(rows[0].tierLower).toBe(0)
    expect(rows[0].tierUpper).toBe(750000)
    expect(rows[0].volume).toBe(100000)
    expect(rows[0].remainingToNextTier).toBe(650000)
  })

  it('sums volume across tier-crossing rows and reports the highest tier', () => {
    const rows = extractTierProgress([
      point({ country: 'IN', pricingCategory: 'UTILITY', tier: '0:750000', volume: 700000 }),
      point({ country: 'IN', pricingCategory: 'UTILITY', tier: '750000:1500000', volume: 100000 }),
    ])
    expect(rows[0].volume).toBe(800000)
    expect(rows[0].tierLower).toBe(750000)
    expect(rows[0].tierUpper).toBe(1500000)
    expect(rows[0].remainingToNextTier).toBe(700000)
  })

  it('drops 0:MAX rows entirely — marketing never tiers, nothing to progress toward', () => {
    const rows = extractTierProgress([
      point({ country: 'IN', pricingCategory: 'MARKETING', tier: '0:MAX', volume: 42 }),
    ])
    expect(rows).toHaveLength(0)
  })

  it('treats a genuine top tier like 1500000:MAX as unbounded with null remaining', () => {
    const rows = extractTierProgress([
      point({ country: 'IN', pricingCategory: 'UTILITY', tier: '1500000:MAX', volume: 1600000 }),
    ])
    expect(rows).toHaveLength(1)
    expect(rows[0].tierUpper).toBeNull()
    expect(rows[0].remainingToNextTier).toBeNull()
  })

  it('skips rows without a tier or with a malformed tier', () => {
    const rows = extractTierProgress([
      point({ country: 'IN', pricingCategory: 'SERVICE', volume: 5 }),
      point({ country: 'IN', pricingCategory: 'UTILITY', tier: 'garbage', volume: 5 }),
    ])
    expect(rows).toHaveLength(0)
  })
})

describe('buildLineAnalytics', () => {
  it('combines daily series, breakdowns, and totals', () => {
    const analytics = buildLineAnalytics(
      [point({ pricingCategory: 'UTILITY', country: 'IN', volume: 10, cost: 2 })],
      30,
      NOW,
    )
    expect(analytics.daily).toHaveLength(30)
    expect(analytics.totalVolume).toBe(10)
    expect(analytics.totalCost).toBeCloseTo(2)
    expect(analytics.byCategory[0].category).toBe('UTILITY')
    expect(analytics.byCountry[0].country).toBe('IN')
  })
})

describe('buildOverview', () => {
  it('groups totals by currency and never cross-sums', () => {
    const rows = buildOverview([
      { currency: 'INR', totalCost: 100, totalVolume: 1000 },
      { currency: 'USD', totalCost: 10, totalVolume: 100 },
      { currency: 'INR', totalCost: 50, totalVolume: 500 },
    ])
    expect(rows).toHaveLength(2)
    const inr = rows.find((r) => r.currency === 'INR')
    expect(inr?.cost).toBeCloseTo(150)
    expect(inr?.volume).toBe(1500)
    // USD stays its own row — no FX math, no merging.
    expect(rows.find((r) => r.currency === 'USD')?.cost).toBeCloseTo(10)
  })
})

describe('stripCosts', () => {
  function adminResult(): LineBillingResult {
    return {
      line: {
        id: 'line-1',
        phoneNumberId: '123',
        wabaId: '456',
        displayPhoneNumber: '919999999999',
        verifiedName: 'Test Co',
        isDefault: true,
        status: 'connected',
      },
      waba: {
        name: 'WABA',
        currency: 'INR',
        hasPaymentMethod: true,
        ownerBusinessName: 'Portfolio',
        ownerBusinessId: 'biz-1',
      },
      analytics: {
        daily: [
          {
            day: '2026-12-08',
            categories: { UTILITY: { volume: 10, cost: 2 } },
            totalVolume: 10,
            totalCost: 2,
          },
        ],
        byCategory: [{ category: 'UTILITY', volume: 10, cost: 2 }],
        byCountry: [{ country: 'IN', volume: 10, cost: 2 }],
        totalVolume: 10,
        totalCost: 2,
      },
      tiers: [
        {
          country: 'IN',
          category: 'UTILITY',
          tierLower: 0,
          tierUpper: 750000,
          volume: 10,
          remainingToNextTier: 749990,
        },
      ],
    }
  }

  it('removes every cost key anywhere in the structure', () => {
    const stripped = stripCosts(adminResult())
    const serialized = JSON.stringify(stripped)
    expect(serialized).not.toContain('cost')
    expect(serialized).not.toContain('Cost')
  })

  it('drops admin-only waba metadata and tier rows entirely', () => {
    const stripped = stripCosts(adminResult())
    expect(stripped.waba).toBeUndefined()
    expect(stripped.tiers).toBeUndefined()
  })

  it('keeps usage volume intact', () => {
    const stripped = stripCosts(adminResult())
    expect(stripped.analytics?.totalVolume).toBe(10)
    expect(stripped.analytics?.daily[0].totalVolume).toBe(10)
    expect(stripped.analytics?.daily[0].categories.UTILITY.volume).toBe(10)
    expect(stripped.analytics?.byCategory[0].volume).toBe(10)
    expect(stripped.analytics?.byCountry[0].volume).toBe(10)
  })

  it('preserves line info and error state', () => {
    const input = adminResult()
    input.error = { reason: 'meta_error', message: 'Meta unavailable' }
    const stripped = stripCosts(input)
    expect(stripped.line.id).toBe('line-1')
    expect(stripped.error?.reason).toBe('meta_error')
  })

  it('handles results without analytics', () => {
    const input = adminResult()
    delete input.analytics
    const stripped = stripCosts(input)
    expect(stripped.analytics).toBeUndefined()
    expect(JSON.stringify(stripped)).not.toContain('cost')
  })
})
