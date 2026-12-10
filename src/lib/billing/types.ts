/**
 * Payment & Billing domain types — shared between the API route
 * (`src/app/api/whatsapp/billing/route.ts`) and the page components.
 *
 * SECURITY MODEL: every cost field is optional. Owner/admin responses
 * populate them; member responses omit them entirely via stripCosts().
 * The client branches on `viewerRole` for rendering, but the type shape
 * is one family so member and admin views can share components.
 */

export type BillingViewerRole = 'admin' | 'member'

export interface BillingLineInfo {
  id: string
  phoneNumberId: string
  wabaId: string | null
  displayPhoneNumber: string | null
  verifiedName: string | null
  isDefault: boolean
  status: string
}

/**
 * Admin-tier-only WABA metadata. `hasPaymentMethod` is deliberately a
 * boolean — Meta's primary_funding_id is a payment-instrument
 * identifier and never leaves the server.
 */
export interface WabaBillingSummary {
  name?: string
  /** ISO-4217 currency the WABA is charged in. */
  currency?: string
  timezoneId?: string
  accountReviewStatus?: string
  businessVerificationStatus?: string
  hasPaymentMethod?: boolean
  ownerBusinessName?: string
  ownerBusinessId?: string
}

export interface DailyBillingPoint {
  /** YYYY-MM-DD, UTC bucket (Meta buckets daily analytics in UTC). */
  day: string
  /** Keyed by pricing category (MARKETING / UTILITY / AUTHENTICATION / SERVICE). */
  categories: Record<string, { volume: number; cost?: number }>
  totalVolume: number
  totalCost?: number
}

export interface CategoryBreakdownRow {
  category: string
  volume: number
  cost?: number
}

export interface CountryBreakdownRow {
  country: string
  volume: number
  cost?: number
}

export interface TierProgressRow {
  country: string
  category: string
  tierLower: number
  /** Null when the current tier is unbounded ("MAX"). */
  tierUpper: number | null
  /** Cumulative volume this month across all tiers for the pair. */
  volume: number
  /** Volume remaining before the next tier; null when already unbounded. */
  remainingToNextTier: number | null
}

export interface LineBillingAnalytics {
  daily: DailyBillingPoint[]
  byCategory: CategoryBreakdownRow[]
  byCountry: CountryBreakdownRow[]
  totalVolume: number
  totalCost?: number
}

export type BillingErrorReason = 'no_waba' | 'token_error' | 'meta_error'

export interface LineBillingError {
  reason: BillingErrorReason
  message: string
}

export interface LineBillingResult {
  line: BillingLineInfo
  /** Present for admin tier only. */
  waba?: WabaBillingSummary
  analytics?: LineBillingAnalytics
  /** True when Meta rejected COST (code 10, Tech Provider) and we fell back to VOLUME-only. */
  costUnavailable?: boolean
  /** Present for admin tier only. */
  tiers?: TierProgressRow[]
  error?: LineBillingError
}

export interface BillingOverviewTotals {
  currency: string
  cost: number
  volume: number
}

export interface BillingResponse {
  viewerRole: BillingViewerRole
  range: number
  generatedAt: number
  /**
   * Admin tier only: spend grouped by currency. Costs are NEVER summed
   * across currencies — each row is a independent total in its own
   * currency.
   */
  overview?: BillingOverviewTotals[]
  lines: LineBillingResult[]
}
