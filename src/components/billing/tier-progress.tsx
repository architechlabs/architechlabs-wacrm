'use client'

import { useTranslations } from 'next-intl'
import type { TierProgressRow } from '@/lib/billing/types'
import { categoryColor, categoryLabel, formatVolume } from './billing-utils'

/**
 * Volume-tier progress — admin tier only. Meta prices utility and
 * authentication messages in cumulative monthly volume brackets per
 * country+category; crossing into a higher bracket lowers the marginal
 * rate. Figures come from pricing_analytics and are approximate, which
 * the header copy says out loud.
 */
export function TierProgress({ tiers }: { tiers: TierProgressRow[] }) {
  const t = useTranslations('Billing.tiers')
  const tCat = useTranslations('Billing.categories')

  return (
    <section className="rounded-xl border border-border bg-card">
      <header className="border-b border-border px-5 py-4">
        <h3 className="text-sm font-semibold text-foreground">{t('title')}</h3>
        <p className="mt-0.5 text-xs text-muted-foreground">{t('description')}</p>
      </header>
      <div className="flex flex-col gap-4 px-5 py-4">
        {tiers.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('empty')}</p>
        ) : (
          tiers.map((row) => {
            const progress =
              row.tierUpper !== null && row.tierUpper > 0
                ? Math.min(1, row.volume / row.tierUpper)
                : null
            return (
              <div key={`${row.country}-${row.category}`}>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="flex items-center gap-2 text-sm font-medium text-foreground">
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: categoryColor(row.category) }}
                    />
                    {categoryLabel(tCat, row.category)}
                    <span className="text-xs font-normal text-muted-foreground">
                      {row.country}
                    </span>
                  </span>
                  <span className="text-xs tabular-nums text-muted-foreground">
                    {row.tierUpper === null
                      ? t('volumeUnbounded', { volume: formatVolume(row.volume) })
                      : t('volumeOfTier', {
                          volume: formatVolume(row.volume),
                          upper: formatVolume(row.tierUpper),
                        })}
                  </span>
                </div>
                {progress !== null ? (
                  <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full rounded-full bg-primary transition-all"
                      style={{ width: `${Math.max(2, Math.round(progress * 100))}%` }}
                    />
                  </div>
                ) : null}
                {row.remainingToNextTier !== null ? (
                  <p className="mt-1 text-xs text-muted-foreground">
                    {t('remaining', {
                      remaining: formatVolume(row.remainingToNextTier),
                    })}
                  </p>
                ) : (
                  <p className="mt-1 text-xs text-muted-foreground">{t('highestTier')}</p>
                )}
              </div>
            )
          })
        )}
      </div>
    </section>
  )
}
