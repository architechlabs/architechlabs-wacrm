'use client'

import { useCallback, useEffect, useState } from 'react'
import {
  Check,
  Copy,
  CreditCard,
  ExternalLink,
  Loader2,
  PauseCircle,
  PlayCircle,
  Plus,
} from 'lucide-react'
import { toast } from 'sonner'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Separator } from '@/components/ui/separator'
import { Switch } from '@/components/ui/switch'
import type {
  BillingLineInfo,
  LinePaymentLink,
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

function formatInrPaise(paise: number): string {
  return `₹${(paise / 100).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`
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

  const [links, setLinks] = useState<LinePaymentLink[]>([])
  const [loadingLinks, setLoadingLinks] = useState(false)
  const [amountInr, setAmountInr] = useState('')
  const [description, setDescription] = useState('')
  const [customerName, setCustomerName] = useState('')
  const [customerPhone, setCustomerPhone] = useState('')
  const [creatingLink, setCreatingLink] = useState(false)
  const [copiedId, setCopiedId] = useState<string | null>(null)

  useEffect(() => {
    setPaused(billingPaused)
    setPauseReason(billingPauseReason ?? '')
  }, [billingPaused, billingPauseReason])

  const loadLinks = useCallback(async () => {
    setLoadingLinks(true)
    try {
      const res = await fetch(`/api/whatsapp/billing/lines/${line.id}/payment-links`)
      if (!res.ok) return
      const data = await res.json()
      setLinks(data.links ?? [])
    } finally {
      setLoadingLinks(false)
    }
  }, [line.id])

  useEffect(() => {
    if (open) {
      void loadLinks()
    }
  }, [open, loadLinks])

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
      onBillingStatusChanged(Boolean(data.billingPaused), data.billingPauseReason ?? null)
      toast.success(
        data.billingPaused
          ? 'Outbound messaging paused for this line'
          : 'Outbound messaging resumed for this line'
      )
    } finally {
      setToggling(false)
    }
  }

  const handleCreatePaymentLink = async (e: React.FormEvent) => {
    e.preventDefault()
    const num = Number(amountInr)
    if (!Number.isFinite(num) || num < 1) {
      toast.error('Enter an amount of at least ₹1')
      return
    }
    setCreatingLink(true)
    try {
      const res = await fetch(`/api/whatsapp/billing/lines/${line.id}/payment-links`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          amount_inr: num,
          description: description.trim() || undefined,
          customer_name: customerName.trim() || undefined,
          customer_phone: customerPhone.trim() || undefined,
        }),
      })
      const data = await res.json()
      if (!res.ok) {
        toast.error(data.error || 'Failed to create Razorpay payment link')
        return
      }
      const created = data.link as LinePaymentLink
      setLinks((prev) => [created, ...prev])
      setAmountInr('')
      setDescription('')
      toast.success('Razorpay payment link created')
    } finally {
      setCreatingLink(false)
    }
  }

  const handleCopy = async (link: LinePaymentLink) => {
    try {
      await navigator.clipboard.writeText(link.short_url)
      setCopiedId(link.id)
      toast.success('Payment link copied')
      setTimeout(() => setCopiedId(null), 2000)
    } catch {
      toast.error('Could not copy payment link')
    }
  }

  const metaBillingUrl = waba?.ownerBusinessId
    ? `https://business.facebook.com/billing_hub/accounts?business_id=${encodeURIComponent(waba.ownerBusinessId)}`
    : 'https://business.facebook.com/billing_hub/accounts'

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full sm:max-w-md overflow-y-auto">
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2">
            <CreditCard className="h-4 w-4" />
            Manage Payments
          </SheetTitle>
          <SheetDescription>
            Admin &amp; Platform Owner controls for {lineDisplayTitle}.
          </SheetDescription>
        </SheetHeader>

        <div className="mt-6 space-y-6">
          {/* 1. Meta Business Suite Billing deep link */}
          <div className="space-y-2">
            <h3 className="text-sm font-medium">1. Meta Billing &amp; Payment Method</h3>
            <p className="text-xs text-muted-foreground">
              Add or update credit cards, view Meta invoices, and manage WABA billing directly in Meta Business Suite.
            </p>
            <a
              href={metaBillingUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-8 w-full items-center justify-between rounded-md border border-input bg-background px-3 text-xs font-medium shadow-xs transition-colors hover:bg-accent hover:text-accent-foreground"
            >
              <span>Open Meta Billing &amp; Payments</span>
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          </div>

          <Separator />

          {/* 2. Per-line Outbound Messaging Toggle */}
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-medium">2. Pause Outbound Messaging</h3>
                <p className="text-xs text-muted-foreground">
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

            <div className="flex items-center gap-2 text-xs">
              {paused ? (
                <Badge variant="destructive" className="gap-1">
                  <PauseCircle className="h-3 w-3" />
                  Sending Paused
                </Badge>
              ) : (
                <Badge variant="secondary" className="gap-1">
                  <PlayCircle className="h-3 w-3" />
                  Sending Active
                </Badge>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="billing-pause-reason" className="text-xs">
                Pause reason (optional)
              </Label>
              <Input
                id="billing-pause-reason"
                value={pauseReason}
                onChange={(e) => setPauseReason(e.target.value)}
                placeholder="e.g. Monthly invoice overdue"
                className="h-8 text-xs"
                disabled={toggling}
              />
            </div>
          </div>

          <Separator />

          {/* 3. Razorpay Payment Links */}
          <div className="space-y-3">
            <div>
              <h3 className="text-sm font-medium">3. Razorpay Payment Links</h3>
              <p className="text-xs text-muted-foreground">
                Generate a Razorpay payment link to collect WhatsApp billing from this client.
              </p>
            </div>

            <form onSubmit={handleCreatePaymentLink} className="space-y-2.5">
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <Label htmlFor="rzp-amount" className="text-xs">
                    Amount (INR)
                  </Label>
                  <Input
                    id="rzp-amount"
                    type="number"
                    min="1"
                    step="0.01"
                    value={amountInr}
                    onChange={(e) => setAmountInr(e.target.value)}
                    placeholder="500"
                    className="h-8 text-xs"
                    required
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="rzp-phone" className="text-xs">
                    Client Phone (opt.)
                  </Label>
                  <Input
                    id="rzp-phone"
                    value={customerPhone}
                    onChange={(e) => setCustomerPhone(e.target.value)}
                    placeholder="+919876543210"
                    className="h-8 text-xs"
                  />
                </div>
              </div>
              <div className="space-y-1">
                <Label htmlFor="rzp-name" className="text-xs">
                  Client Name (optional)
                </Label>
                <Input
                  id="rzp-name"
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  placeholder="Acme Corp"
                  className="h-8 text-xs"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="rzp-desc" className="text-xs">
                  Description (optional)
                </Label>
                <Input
                  id="rzp-desc"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="WhatsApp messaging top-up"
                  className="h-8 text-xs"
                />
              </div>
              <Button
                type="submit"
                size="sm"
                className="w-full"
                disabled={creatingLink || !amountInr}
              >
                {creatingLink ? (
                  <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Plus className="mr-2 h-3.5 w-3.5" />
                )}
                Create Payment Link
              </Button>
            </form>

            <div className="space-y-1.5 pt-2">
              <div className="flex items-center justify-between text-xs font-medium text-muted-foreground">
                <span>Recent Payment Links</span>
                {loadingLinks && <Loader2 className="h-3 w-3 animate-spin" />}
              </div>
              {links.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  No payment links generated for this line yet.
                </p>
              ) : (
                <div className="space-y-1.5">
                  {links.map((link) => (
                    <div
                      key={link.id}
                      className="flex items-center justify-between gap-2 rounded-md border px-2.5 py-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="font-semibold">
                            {formatInrPaise(link.amount_paise)}
                          </span>
                          <Badge
                            variant={link.status === 'paid' ? 'default' : 'secondary'}
                            className="h-4 px-1.5 text-[10px] capitalize"
                          >
                            {link.status}
                          </Badge>
                        </div>
                        {link.description && (
                          <div className="truncate text-[11px] text-muted-foreground">
                            {link.description}
                          </div>
                        )}
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        size="icon"
                        className="h-7 w-7 shrink-0"
                        onClick={() => handleCopy(link)}
                        title="Copy payment link"
                      >
                        {copiedId === link.id ? (
                          <Check className="h-3.5 w-3.5 text-emerald-600" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  )
}
