'use client'

import { useState } from 'react'
import { useTranslations } from 'next-intl'
import {
  AlertTriangle,
  BadgeCheck,
  Building2,
  CreditCard,
  Phone,
} from 'lucide-react'
import type { BillingViewerRole, LineBillingResult } from '@/lib/billing/types'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { formatDisplayPhone } from '@/lib/whatsapp/phone-utils'
import { UsageChart } from './usage-chart'
import { CategoryBreakdown } from './category-breakdown'
import { TierProgress } from './tier-progress'
import { ManagePaymentsSheet } from './manage-payments-sheet'

function lineTitle(result: LineBillingResult): string {
  const { line } = result
  return line.displayPhoneNumber
    ? formatDisplayPhone(line.displayPhoneNumber)
    : line.verifiedName || line.phoneNumberId
}

/**
 * One line's billing drill-down. The header carries identity plus the
 * admin-tier account-health pills (payment method, verification,
 * review status); the body stacks the usage chart, the breakdown
 * tables, and tier progress. Per-line failures render inline so one
 * broken line never blanks the page.
 */
export function LineBillingSection({
  result,
  viewerRole,
}: {
  result: LineBillingResult
  viewerRole: BillingViewerRole
}) {
  const t = useTranslations('Billing.line')
  const isAdmin = viewerRole === 'admin'
  const showCost = isAdmin && !result.costUnavailable
  // Cost is the admin default when Meta permits it — otherwise fall back
  // to volume (members, or Tech Provider apps where Meta restricts COST).
  const [metric, setMetric] = useState<'cost' | 'volume'>(
    showCost ? 'cost' : 'volume',
  )

  const { line, waba, analytics, tiers, error } = result
  const [manageOpen, setManageOpen] = useState(false)
  const [billingPaused, setBillingPaused] = useState(Boolean(line.billingPaused))
  const [billingPauseReason, setBillingPauseReason] = useState<string | null>(
    line.billingPauseReason ?? null,
  )

  return (
    <section className="flex flex-col gap-4">
      {/* Line header */}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 min-w-0">
          <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <Phone className="h-4 w-4" aria-hidden />
          </span>
          <div className="min-w-0">
            <h2 className="truncate text-base font-semibold text-foreground">
              {lineTitle(result)}
            </h2>
            {line.verifiedName && line.displayPhoneNumber ? (
              <p className="truncate text-xs text-muted-foreground">{line.verifiedName}</p>
            ) : null}
          </div>
          {line.isDefault ? (
            <Badge variant="secondary">{t('defaultBadge')}</Badge>
          ) : null}
          {billingPaused ? (
            <Badge variant="destructive">Sending Paused</Badge>
          ) : null}
        </div>

        {isAdmin ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setManageOpen(true)}
            className="gap-1.5"
          >
            <CreditCard className="h-3.5 w-3.5" aria-hidden />
            Manage Payments
          </Button>
        ) : null}
      </div>

      {isAdmin ? (
        <ManagePaymentsSheet
          open={manageOpen}
          onOpenChange={setManageOpen}
          line={line}
          waba={waba}
          lineDisplayTitle={lineTitle(result)}
          billingPaused={billingPaused}
          billingPauseReason={billingPauseReason}
          onBillingStatusChanged={(nextPaused, nextReason) => {
            setBillingPaused(nextPaused)
            setBillingPauseReason(nextReason)
          }}
        />
      ) : null}

      {error ? (
        <div className="flex items-start gap-3 rounded-xl border border-amber-500/30 bg-amber-500/5 px-5 py-4">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" aria-hidden />
          <div>
            <p className="text-sm font-medium text-foreground">
              {error.reason === 'no_waba'
                ? t('errorNoWabaTitle')
                : error.reason === 'token_error'
                  ? t('errorTokenTitle')
                  : t('errorMetaTitle')}
            </p>
            <p className="mt-0.5 text-sm text-muted-foreground">{error.message}</p>
          </div>
        </div>
      ) : (
        <>
          {/* Admin-tier portfolio + account health card */}
          {isAdmin && waba ? (
            <div className="flex flex-wrap items-center gap-x-6 gap-y-3 rounded-xl border border-border bg-card px-5 py-4">
              {waba.ownerBusinessName ? (
                <span className="flex items-center gap-2 text-sm">
                  <Building2 className="h-4 w-4 text-muted-foreground" aria-hidden />
                  <span className="text-muted-foreground">{t('portfolio')}</span>
                  <span className="font-medium text-foreground">{waba.ownerBusinessName}</span>
                  {waba.ownerBusinessId ? (
                    <span className="text-xs tabular-nums text-muted-foreground">
                      ({waba.ownerBusinessId})
                    </span>
                  ) : null}
                </span>
              ) : null}
              {waba.name ? (
                <span className="text-sm">
                  <span className="text-muted-foreground">{t('wabaName')} </span>
                  <span className="text-foreground">{waba.name}</span>
                </span>
              ) : null}
              {typeof waba.hasPaymentMethod === 'boolean' ? (
                <span className="flex items-center gap-2 text-sm">
                  <CreditCard className="h-4 w-4 text-muted-foreground" aria-hidden />
                  <span
                    className={cn(
                      'inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium',
                      waba.hasPaymentMethod
                        ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-400'
                        : 'border-red-500/40 bg-red-500/10 text-red-400',
                    )}
                  >
                    {waba.hasPaymentMethod ? t('paymentAttached') : t('paymentMissing')}
                  </span>
                </span>
              ) : null}
              {waba.businessVerificationStatus ? (
                <span className="flex items-center gap-1.5 text-sm">
                  <BadgeCheck className="h-4 w-4 text-muted-foreground" aria-hidden />
                  <span className="text-xs text-muted-foreground">
                    {t('verification', { status: waba.businessVerificationStatus })}
                  </span>
                </span>
              ) : null}
              {waba.accountReviewStatus ? (
                <span className="text-xs text-muted-foreground">
                  {t('reviewStatus', { status: waba.accountReviewStatus })}
                </span>
              ) : null}
              {waba.currency ? (
                <span className="ml-auto text-xs text-muted-foreground">
                  {t('billedIn', { currency: waba.currency })}
                </span>
              ) : null}
            </div>
          ) : null}

          {analytics ? (
            <>
              <UsageChart
                daily={analytics.daily}
                metric={showCost ? metric : 'volume'}
                onMetricChange={showCost ? setMetric : undefined}
                currency={waba?.currency}
                title={
                  showCost && metric === 'cost' ? t('chartCostTitle') : t('chartVolumeTitle')
                }
                description={t('chartDescription')}
              />
              <CategoryBreakdown
                byCategory={analytics.byCategory}
                byCountry={analytics.byCountry}
                showCost={showCost}
                currency={waba?.currency}
              />
            </>
          ) : null}

          {isAdmin && tiers ? <TierProgress tiers={tiers} /> : null}
        </>
      )}
    </section>
  )
}
