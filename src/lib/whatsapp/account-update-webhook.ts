/**
 * Handler for Meta's `account_update` webhook field — WABA lifecycle
 * events delivered to the app's single callback once a WABA is
 * subscribed.
 *
 * Events handled:
 *   - PARTNER_ADDED / PARTNER_APP_INSTALLED — a client accepted an
 *     Embedded Signup or a partner-initiated WABA request. Carries
 *     `waba_info.{waba_id, owner_business_id}`. Triggers a number sync
 *     (idempotent — embedded-signup rows already exist) and advances
 *     the matching `waba_onboarding_requests` row.
 *   - PARTNER_REMOVED — the client revoked the partner's access. Every
 *     config row on that WABA is marked disconnected (never deleted —
 *     conversations/contacts hold FK references).
 *   - PHONE_NUMBER_ADDED / PHONE_NUMBER_REMOVED — observed by BSPs but
 *     not in Meta's official field reference, so parsing is defensive
 *     and every path degrades to a logged no-op.
 *
 * NOTE: for `account_update` changes, `entry[].id` is the PARTNER
 * business portfolio id — NOT the WABA id. The WABA id always comes
 * from `value.waba_info.waba_id` (or, for the undocumented phone
 * events, from candidate fields we probe defensively).
 *
 * Requires the `account_update` field to be subscribed in the Meta App
 * Dashboard (one-time manual step — same as the template fields). Until
 * then, number discovery still works via the messaging-path rescue in
 * the webhook route; this handler just makes it immediate and adds
 * removal events.
 */

import type { SupabaseClient } from '@supabase/supabase-js'

import { trySyncWabaNumbers } from './waba-number-sync'
import { disconnectWhatsAppNumber } from './numbers'

interface WabaInfo {
  waba_id?: string
  owner_business_id?: string
}

interface AccountUpdateValue {
  event?: string
  waba_info?: WabaInfo
  waba_id?: string
  phone_number_id?: string
  phone_number?: unknown
  details?: { phone_number_id?: string }
}

function asRecord(value: unknown): AccountUpdateValue {
  return (value ?? {}) as AccountUpdateValue
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

/** `entry.id` is the partner portfolio id for account_update — kept
 *  only for logging; never used as a WABA id here. */
export async function handleAccountUpdateChange(
  entryId: string,
  value: unknown,
  db: SupabaseClient,
): Promise<void> {
  const payload = asRecord(value)
  const event = text(payload.event)
  const wabaId = text(payload.waba_info?.waba_id) ?? text(payload.waba_id)
  const ownerBusinessId = text(payload.waba_info?.owner_business_id)

  try {
    switch (event) {
      case 'PARTNER_ADDED':
      case 'PARTNER_APP_INSTALLED':
        if (!wabaId) {
          console.warn('[account-update] partner event without waba_id:', payload)
          return
        }
        await handlePartnerAdded(db, wabaId, ownerBusinessId)
        return
      case 'PARTNER_REMOVED':
        if (!wabaId) {
          console.warn('[account-update] PARTNER_REMOVED without waba_id:', payload)
          return
        }
        await handlePartnerRemoved(db, wabaId)
        return
      case 'PHONE_NUMBER_ADDED':
        await handlePhoneNumberEvent(db, entryId, payload, true)
        return
      case 'PHONE_NUMBER_REMOVED':
        await handlePhoneNumberEvent(db, entryId, payload, false)
        return
      default:
        // account_review_update-style lifecycle noise and undocumented
        // events land here — log at debug level and move on.
        console.debug('[account-update] unhandled event:', event, entryId)
    }
  } catch (err) {
    // Never let a lifecycle event break the webhook's 200 ack path.
    console.error(
      `[account-update] handler failed for ${event ?? 'unknown'}:`,
      err instanceof Error ? err.message : err,
    )
  }
}

// ------------------------------------------------------------
// Partner lifecycle
// ------------------------------------------------------------

async function handlePartnerAdded(
  db: SupabaseClient,
  wabaId: string,
  ownerBusinessId: string | null,
): Promise<void> {
  // Stamp the WABA onto any pending console request FIRST — even if
  // the sync below fails, the request is now matchable by later events.
  const request = await findOnboardingRequest(db, wabaId, ownerBusinessId)
  if (request) {
    const updates: Record<string, unknown> = {
      waba_id: wabaId,
      owner_business_id: ownerBusinessId,
      updated_at: new Date().toISOString(),
    }
    // 'awaiting_meta_acceptance' means the client just accepted —
    // advance to awaiting_number. Never downgrade provisioned/failed.
    if (request.status === 'awaiting_meta_acceptance') {
      updates.status = 'awaiting_number'
    }
    await safeUpdateRequest(db, request.id, updates)
  }

  const result = await trySyncWabaNumbers(db, wabaId)
  await applySyncOutcomeToRequest(db, request?.id ?? null, wabaId, ownerBusinessId, result)
}

async function handlePartnerRemoved(
  db: SupabaseClient,
  wabaId: string,
): Promise<void> {
  console.warn(`[account-update] PARTNER_REMOVED for WABA ${wabaId} — disconnecting lines`)

  const { error } = await db
    .from('whatsapp_config')
    .update({ status: 'disconnected', updated_at: new Date().toISOString() })
    .eq('waba_id', wabaId)
    .neq('status', 'disconnected')
  if (error) {
    console.error('[account-update] failed to disconnect WABA rows:', error.message)
  }

  await db
    .from('waba_onboarding_requests')
    .update({ status: 'failed', resolved_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq('waba_id', wabaId)
    .in('status', ['awaiting_meta_acceptance', 'awaiting_number', 'unassigned', 'provisioned'])
}

// ------------------------------------------------------------
// Phone number add/remove (undocumented events — defensive)
// ------------------------------------------------------------

function extractPhoneNumberId(payload: AccountUpdateValue): string | null {
  const direct =
    text(payload.phone_number_id) ?? text(payload.details?.phone_number_id)
  if (direct) return direct
  const phone = payload.phone_number
  if (typeof phone === 'string') return text(phone)
  if (phone && typeof phone === 'object') {
    const record = phone as Record<string, unknown>
    return text(record.id) ?? text(record.phone_number_id)
  }
  return null
}

async function handlePhoneNumberEvent(
  db: SupabaseClient,
  entryId: string,
  payload: AccountUpdateValue,
  added: boolean,
): Promise<void> {
  if (!added) {
    const phoneNumberId = extractPhoneNumberId(payload)
    if (!phoneNumberId) {
      console.warn('[account-update] PHONE_NUMBER_REMOVED without phone id:', payload)
      return
    }
    const { data: row } = await db
      .from('whatsapp_config')
      .select('id, account_id')
      .eq('phone_number_id', phoneNumberId)
      .maybeSingle()
    if (!row) return
    try {
      await disconnectWhatsAppNumber(db, row.account_id, row.id)
      console.info(`[account-update] disconnected removed number ${phoneNumberId}`)
    } catch (err) {
      console.error(
        `[account-update] disconnect failed for ${phoneNumberId}:`,
        err instanceof Error ? err.message : err,
      )
    }
    return
  }

  // PHONE_NUMBER_ADDED: the WABA id may sit in several places depending
  // on which payload variant Meta sent. Probe each candidate — unknown
  // WABAs return cheaply from the sync's context lookup.
  const candidates = [
    text(payload.waba_info?.waba_id),
    text(payload.waba_id),
    text(entryId),
  ].filter((id): id is string => Boolean(id))

  const seen = new Set<string>()
  let synced = false
  for (const candidate of candidates) {
    if (seen.has(candidate)) continue
    seen.add(candidate)
    const result = await trySyncWabaNumbers(db, candidate)
    if (result.status === 'synced' || result.status === 'unassigned') {
      synced = true
      if (result.status === 'synced' && result.provisioned.length > 0) {
        await markRequestProvisioned(db, candidate)
      }
      break
    }
    // 'unknown_waba' / 'error' / 'cooldown' → try the next candidate.
  }
  if (!synced) {
    console.debug(
      '[account-update] PHONE_NUMBER_ADDED matched no known WABA:',
      candidates,
    )
  }
}

// ------------------------------------------------------------
// waba_onboarding_requests bookkeeping (migration 087)
// ------------------------------------------------------------

interface RequestRow {
  id: string
  account_id: string | null
  status: string
}

function isMissingTable(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false
  return (
    error.code === '42P01' ||
    error.code === 'PGRST205' ||
    /waba_onboarding_requests/i.test(error.message ?? '')
  )
}

/**
 * Find the console request this WABA belongs to: by waba_id first,
 * then by the client's business portfolio id while the request is
 * still awaiting Meta acceptance (the waba_id isn't known until the
 * webhook fires).
 */
async function findOnboardingRequest(
  db: SupabaseClient,
  wabaId: string,
  ownerBusinessId: string | null,
): Promise<RequestRow | null> {
  const { data: byWaba, error: wabaError } = await db
    .from('waba_onboarding_requests')
    .select('id, account_id, status')
    .eq('waba_id', wabaId)
    .limit(1)
    .maybeSingle()
  if (wabaError && !isMissingTable(wabaError)) {
    console.error('[account-update] request lookup failed:', wabaError.message)
    return null
  }
  if (byWaba) return byWaba as RequestRow
  if (!ownerBusinessId) return null

  const { data: byBusiness, error: bizError } = await db
    .from('waba_onboarding_requests')
    .select('id, account_id, status')
    .eq('client_business_id', ownerBusinessId)
    .eq('status', 'awaiting_meta_acceptance')
    .is('waba_id', null)
    .limit(1)
    .maybeSingle()
  if (bizError && !isMissingTable(bizError)) {
    console.error('[account-update] request lookup failed:', bizError.message)
  }
  return (byBusiness as RequestRow | null) ?? null
}

async function safeUpdateRequest(
  db: SupabaseClient,
  requestId: string,
  updates: Record<string, unknown>,
): Promise<void> {
  const { error } = await db
    .from('waba_onboarding_requests')
    .update(updates)
    .eq('id', requestId)
  if (error && !isMissingTable(error)) {
    console.error('[account-update] request update failed:', error.message)
  }
}

async function applySyncOutcomeToRequest(
  db: SupabaseClient,
  requestId: string | null,
  wabaId: string,
  ownerBusinessId: string | null,
  result: Awaited<ReturnType<typeof trySyncWabaNumbers>>,
): Promise<void> {
  const now = new Date().toISOString()

  if (result.status === 'synced' && result.provisioned.length > 0) {
    if (requestId) {
      await safeUpdateRequest(db, requestId, {
        status: 'provisioned',
        resolved_at: now,
        updated_at: now,
      })
    }
    return
  }

  if (result.status === 'synced') {
    // WABA accepted but holds no numbers yet — the client adds one in
    // WhatsApp Manager later; PHONE_NUMBER_ADDED / message events
    // bootstrap it through the same registry path.
    if (requestId) {
      await safeUpdateRequest(db, requestId, {
        status: 'awaiting_number',
        updated_at: now,
      })
    }
    return
  }

  if (result.status === 'unassigned' || result.status === 'unknown_waba') {
    // No org claimed this WABA — park it as unassigned so the platform
    // console can assign it later. Idempotent: a row with this waba_id
    // already means "seen but unclaimed".
    await ensureUnassignedRequest(db, wabaId, ownerBusinessId)
    return
  }

  // 'error' / 'cooldown' — leave request state alone; later events retry.
}

async function ensureUnassignedRequest(
  db: SupabaseClient,
  wabaId: string,
  ownerBusinessId: string | null,
): Promise<void> {
  const { data: existing, error: lookupError } = await db
    .from('waba_onboarding_requests')
    .select('id')
    .eq('waba_id', wabaId)
    .limit(1)
    .maybeSingle()
  if (lookupError) {
    if (!isMissingTable(lookupError)) {
      console.error('[account-update] unassigned lookup failed:', lookupError.message)
    }
    return
  }
  if (existing) return

  const { error } = await db.from('waba_onboarding_requests').insert({
    account_id: null,
    client_business_id: ownerBusinessId,
    waba_name: null,
    status: 'unassigned',
    waba_id: wabaId,
    owner_business_id: ownerBusinessId,
    created_by: null,
  })
  if (error) {
    if (isMissingTable(error) || error.code === '23505') return
    console.error('[account-update] failed to record unassigned WABA:', error.message)
    return
  }
  console.warn(
    `[account-update] WABA ${wabaId} accepted but unassigned — assign it in the platform console`,
  )
}

async function markRequestProvisioned(
  db: SupabaseClient,
  wabaId: string,
): Promise<void> {
  const { data: request } = await db
    .from('waba_onboarding_requests')
    .select('id, status')
    .eq('waba_id', wabaId)
    .in('status', ['awaiting_number', 'awaiting_meta_acceptance'])
    .limit(1)
    .maybeSingle()
  if (!request) return
  const now = new Date().toISOString()
  await safeUpdateRequest(db, request.id, {
    status: 'provisioned',
    resolved_at: now,
    updated_at: now,
  })
}
