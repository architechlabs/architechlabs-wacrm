'use client'

import { useEffect, useState } from 'react'
import {
  Check,
  Copy,
  CreditCard,
  ExternalLink,
  PauseCircle,
  PlayCircle,
} from 'lucide-react'
import { toast } from 'sonner'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Switch } from '@/components/ui/switch'
import type {
  BillingLineInfo,
  WabaBillingSummary,
} from '@/lib/billing/types'

interface ManagePaymentsSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  line: BillingLineInfo
  waba?: WabaBillingSummary
  lineDisplayTitle: string
  billingPaused: boolean
  billingPauseReason: string | null
  onBillingStatusChanged: (paused: boolean, reason: string | null) => void
}

export function ManagePaymentsSheet({
  open,
  onOpenChange,
  line,
  waba,
  lineDisplayTitle,
  billingPaused,
  billingPauseReason,
  onBillingStatusChanged,
}: ManagePaymentsSheetProps) {
  const [paused, setPaused] = useState(billingPaused)
  const [pauseReason, setPauseReason] = useState(billingPauseReason ?? '')
  const [toggling, setToggling] = useState(false)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    setPaused(billingPaused)
    setPauseReason(billingPauseReason ?? '')
  }, [billingPaused, billingPauseReason])

  const handleTogglePaused = async (nextPaused: boolean) => {
    setToggling(true)
    try {
      const res = await fetch(`/api/whatsapp/billing/lines/${line.id}/toggle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          paused: nextPaused,
          reason: nextPaused ? pauseReason.trim() || undefined : undefined,
        }),
      })
      const data = await res.json()
      if (!res.ok) {
        toast.error(data.error || 'Failed to update line billing status')
        return
      }
      setPaused(Boolean(data.billingPaused))
      setPauseReason(data.billingPauseReason ?? '')
      onBillingStatusChanged(
        Boolean(data.billingPaused),
        data.billingPauseReason ?? null,
      )
      toast.success(
        data.billingPaused
          ? 'Outbound messaging paused for this line'
          : 'Outbound messaging resumed for this line',
      )
    } finally {
      setToggling(false)
    }
  }

  const metaBillingUrl = waba?.ownerBusinessId
    ? `https://business.facebook.com/billing_hub/accounts?business_id=${encodeURIComponent(waba.ownerBusinessId)}`
    : 'https://business.facebook.com/billing_hub/accounts'

  const handleCopyBillingLink = async () => {
    try {
      await navigator.clipboard.writeText(metaBillingUrl)
      setCopied(true)
      toast.success('Billing link copied — send it to the portfolio owner')
      setTimeout(() => setCopied(false), 2000)
    } catch {
      toast.error('Failed to copy link')
    }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="flex w-full flex-col gap-0 p-0 sm:max-w-md">
        <SheetHeader className="border-b px-6 py-5 text-left">
          <SheetTitle className="flex items-center gap-2 text-base">
            <CreditCard className="h-4 w-4 text-primary" />
            Manage Payments
          </SheetTitle>
          <SheetDescription className="text-xs">
            Admin &amp; Platform Owner controls for {lineDisplayTitle}.
          </SheetDescription>
        </SheetHeader>

        <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
          {/* 1. Meta Business Suite Billing deep link */}
          <div className="space-y-3 rounded-xl border border-border bg-card p-4">
            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-foreground">
                Meta Billing &amp; Payment Method
              </h3>
              <p className="text-xs leading-relaxed text-muted-foreground">
                Add or update credit cards, view Meta invoices, and manage WABA billing directly in Meta Business Suite.
              </p>
            </div>
            <div className="flex flex-col gap-2">
              <a
                href={metaBillingUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-9 w-full items-center justify-between rounded-lg border border-input bg-background px-3.5 text-xs font-medium text-foreground shadow-xs transition-colors hover:bg-accent hover:text-accent-foreground"
              >
                <span>Open Meta Billing &amp; Payments</span>
                <ExternalLink className="h-3.5 w-3.5 text-muted-foreground" />
              </a>
              <button
                type="button"
                onClick={handleCopyBillingLink}
                className="inline-flex h-9 w-full items-center justify-between rounded-lg border border-input bg-background px-3.5 text-xs font-medium text-foreground shadow-xs transition-colors hover:bg-accent hover:text-accent-foreground"
              >
                <span>{copied ? 'Copied!' : 'Copy Client Billing Link'}</span>
                {copied ? (
                  <Check className="h-3.5 w-3.5 text-green-600" />
                ) : (
                  <Copy className="h-3.5 w-3.5 text-muted-foreground" />
                )}
              </button>
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                If the link shows &quot;content isn&apos;t available&quot;, this line&apos;s WABA belongs to a different Meta Business Portfolio — copy the link and send it to that portfolio&apos;s admin so they can update the payment method.
              </p>
            </div>
          </div>

          {/* 2. Per-line Outbound Messaging Toggle */}
          <div className="space-y-4 rounded-xl border border-border bg-card p-4">
            <div className="flex items-start justify-between gap-4">
              <div className="space-y-1">
                <h3 className="text-sm font-semibold text-foreground">
                  Pause Outbound Messaging
                </h3>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Block outbound messages on this line while payment is overdue.
                </p>
              </div>
              <Switch
                checked={paused}
                onCheckedChange={handleTogglePaused}
                disabled={toggling}
                aria-label="Pause outbound messaging for this line"
              />
            </div>

            <div className="flex items-center gap-2">
              {paused ? (
                <Badge variant="destructive" className="gap-1.5 px-2.5 py-0.5 text-xs">
                  <PauseCircle className="h-3.5 w-3.5" />
                  Sending Paused
                </Badge>
              ) : (
                <Badge variant="secondary" className="gap-1.5 px-2.5 py-0.5 text-xs">
                  <PlayCircle className="h-3.5 w-3.5" />
                  Sending Active
                </Badge>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="billing-pause-reason" className="text-xs font-medium">
                Pause reason (optional)
              </Label>
              <Input
                id="billing-pause-reason"
                value={pauseReason}
                onChange={(e) => setPauseReason(e.target.value)}
                placeholder="e.g. Monthly invoice overdue"
                className="h-9 text-xs"
                disabled={toggling}
              />
            </div>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  )
}
