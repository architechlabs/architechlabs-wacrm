'use client'

import { useTranslations } from 'next-intl'
import type {
  CategoryBreakdownRow,
  CountryBreakdownRow,
} from '@/lib/billing/types'
import {
  categoryColor,
  categoryLabel,
  formatMoney,
  formatVolumeExact,
} from './billing-utils'

interface CategoryBreakdownProps {
  byCategory: CategoryBreakdownRow[]
  byCountry: CountryBreakdownRow[]
  /** Admin tier shows cost columns; member tier is volume-only. */
  showCost: boolean
  currency?: string
}

/**
 * Side-by-side breakdown tables: messaging category and destination
 * country. Rows arrive pre-sorted from the API (biggest slice first).
 */
export function CategoryBreakdown({
  byCategory,
  byCountry,
  showCost,
  currency,
}: CategoryBreakdownProps) {
  const t = useTranslations('Billing.breakdown')
  const tCat = useTranslations('Billing.categories')

  return (
    <div className="grid gap-4 md:grid-cols-2">
      <BreakdownTable
        title={t('byCategory')}
        rows={byCategory.map((row) => ({
          key: row.category,
          label: categoryLabel(tCat, row.category),
          color: categoryColor(row.category),
          volume: row.volume,
          cost: row.cost,
        }))}
        showCost={showCost}
        currency={currency}
        emptyLabel={t('empty')}
      />
      <BreakdownTable
        title={t('byCountry')}
        rows={byCountry.map((row) => ({
          key: row.country,
          label: row.country,
          volume: row.volume,
          cost: row.cost,
        }))}
        showCost={showCost}
        currency={currency}
        emptyLabel={t('empty')}
      />
    </div>
  )
}

interface BreakdownTableRow {
  key: string
  label: string
  color?: string
  volume: number
  cost?: number
}

function BreakdownTable({
  title,
  rows,
  showCost,
  currency,
  emptyLabel,
}: {
  title: string
  rows: BreakdownTableRow[]
  showCost: boolean
  currency?: string
  emptyLabel: string
}) {
  const t = useTranslations('Billing.breakdown')
  const totalVolume = rows.reduce((sum, row) => sum + row.volume, 0)

  return (
    <section className="rounded-xl border border-border bg-card">
      <header className="border-b border-border px-5 py-4">
        <h3 className="text-sm font-semibold text-foreground">{title}</h3>
      </header>
      {rows.length === 0 || totalVolume === 0 ? (
        <p className="px-5 py-6 text-sm text-muted-foreground">{emptyLabel}</p>
      ) : (
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border text-xs text-muted-foreground">
              <th className="px-5 py-2.5 text-left font-medium">{t('colName')}</th>
              <th className="px-3 py-2.5 text-right font-medium">{t('colVolume')}</th>
              {showCost ? (
                <th className="px-5 py-2.5 text-right font-medium">{t('colCost')}</th>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              // Proportion bar under the label — a cheap visual for
              // "how big is this slice" without a separate chart.
              const share = totalVolume > 0 ? row.volume / totalVolume : 0
              return (
                <tr key={row.key} className="border-b border-border/50 last:border-0">
                  <td className="px-5 py-2.5">
                    <span className="flex items-center gap-2">
                      {row.color ? (
                        <span
                          className="h-2 w-2 shrink-0 rounded-full"
                          style={{ backgroundColor: row.color }}
                        />
                      ) : null}
                      <span className="text-foreground">{row.label}</span>
                    </span>
                    <span className="mt-1.5 block h-1 w-full max-w-32 overflow-hidden rounded-full bg-muted">
                      <span
                        className="block h-full rounded-full bg-primary/60"
                        style={{ width: `${Math.round(share * 100)}%` }}
                      />
                    </span>
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums text-muted-foreground">
                    {formatVolumeExact(row.volume)}
                  </td>
                  {showCost ? (
                    <td className="px-5 py-2.5 text-right tabular-nums text-foreground">
                      {formatMoney(row.cost ?? 0, currency)}
                    </td>
                  ) : null}
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
    </section>
  )
}
