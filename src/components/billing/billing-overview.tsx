'use client'

import { useTranslations } from 'next-intl'
import { Coins, MessagesSquare } from 'lucide-react'
import type { BillingOverviewTotals } from '@/lib/billing/types'
import { MetricCard } from '@/components/dashboard/metric-card'
import { formatMoney, formatVolume } from './billing-utils'

/**
 * Admin-tier org overview: one spend card per currency (costs are
 * never merged across currencies) plus a total-volume card spanning
 * every line. Volume is currency-agnostic — delivered messages count
 * the same everywhere — so it gets a single summed card.
 */
export function BillingOverview({
  totals,
  range,
}: {
  totals: BillingOverviewTotals[]
  range: number
}) {
  const t = useTranslations('Billing.overview')
  const totalVolume = totals.reduce((sum, row) => sum + row.volume, 0)

  return (
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
      {totals.map((row) => (
        <MetricCard
          key={row.currency}
          title={t('spendInCurrency', { currency: row.currency })}
          value={formatMoney(row.cost, row.currency)}
          icon={Coins}
          subtitle={t('spendWindow', { days: range })}
        />
      ))}
      {totals.length === 0 ? (
        <MetricCard
          title={t('spendEmpty')}
          value={formatMoney(0, undefined)}
          icon={Coins}
          subtitle={t('spendWindow', { days: range })}
        />
      ) : null}
      <MetricCard
        title={t('volume')}
        value={formatVolume(totalVolume)}
        icon={MessagesSquare}
        subtitle={t('volumeWindow', { days: range })}
      />
    </div>
  )
}
