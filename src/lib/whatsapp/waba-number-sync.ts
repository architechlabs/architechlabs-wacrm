/**
 * WABA number auto-provisioning.
 *
 * Once a WABA is subscribed to this app (`POST /{waba}/subscribed_apps`),
 * Meta delivers webhook events for EVERY phone number on that WABA —
 * including numbers added later in WhatsApp Manager / Meta Business
 * Suite, which never pass through Embedded Signup. This module detects
 * those numbers and writes the missing `whatsapp_config` rows, so a new
 * line appears in the inbox switcher with zero manual ID entry.
 *
 * Token model: one WABA-scoped token covers every number on the WABA
 * (system-user tokens and embedded-signup business tokens alike), so a
 * sibling row's stored ciphertext is copied verbatim onto new rows —
 * no decrypt/re-encrypt round trip for storage.
 *
 * Two WABA context sources, tried in order:
 *   1. `whatsapp_config` rows with the same `waba_id` (any number already
 *      connected in the CRM — covers client WABAs and Architech's own).
 *   2. `waba_onboarding_requests` (partner-initiated onboarding, migration
 *      086) — a WABA accepted in Meta Business Suite but not yet holding
 *      any number. Uses the platform `META_SYSTEM_USER_TOKEN`.
 *
 * The function never throws into the webhook path: every failure mode
 * returns a structured result and logs.
 */

import { syncCrmVoice } from '../simson/sync-line'
import type { SupabaseClient } from '@supabase/supabase-js'

import { isUniqueViolation } from '@/lib/contacts/dedupe'
import { decrypt, encrypt } from './encryption'
import {
  listWabaPhoneNumbers,
  registerPhoneNumber,
  requestSmbAppData,
  subscribeWabaToApp,
  type WabaPhoneNumber,
} from './meta-api'
import { shouldRegisterPhone } from './coexistence'

export type WabaSyncStatus =
  | 'synced'
  | 'unknown_waba'
  | 'unassigned'
  | 'cooldown'
  | 'error'

export interface WabaSyncResult {
  voice?: Array<{ number: string; status: string }>
  status: WabaSyncStatus
  provisioned: Array<{
    phone_number_id: string
    display_phone_number?: string
  }>
  /** Existing rows whose Meta metadata drifted and was refreshed. */
  refreshed: number
  failed?: number
  error?: string
}

// ------------------------------------------------------------
// Rate guard — webhook events for an unprovisionable WABA (token
// revoked, wrong scope) would otherwise cost one Graph API call per
// inbound event. Module state is per-isolate on Workers: best-effort,
// which is the right trade for a guard whose only job is damping.
// ------------------------------------------------------------

const SYNC_COOLDOWN_MS = 5 * 60 * 1000
const lastSyncAttempt = new Map<string, number>()

export function wabaSyncAttemptAllowed(wabaId: string, now = Date.now()) {
  const last = lastSyncAttempt.get(wabaId)
  return last === undefined || now - last >= SYNC_COOLDOWN_MS
}

export function markWabaSyncAttempt(wabaId: string, now = Date.now()) {
  lastSyncAttempt.set(wabaId, now)
  // Bound the map — WABA ids are few, but never let it grow unbounded.
  if (lastSyncAttempt.size > 500) {
    const cutoff = now - SYNC_COOLDOWN_MS
    for (const [key, ts] of lastSyncAttempt) {
      if (ts < cutoff) lastSyncAttempt.delete(key)
    }
  }
}

/**
 * Cooldown-guarded entry point for webhook-driven syncs. Manual syncs
 * (the Settings button, platform console) call `syncWabaNumbers`
 * directly — an explicit user action should never be throttled.
 */
export async function trySyncWabaNumbers(
  db: SupabaseClient,
  wabaId: string,
): Promise<WabaSyncResult> {
  if (!wabaSyncAttemptAllowed(wabaId)) {
    return { status: 'cooldown', provisioned: [], refreshed: 0 }
  }
  markWabaSyncAttempt(wabaId)
  return syncWabaNumbers(db, wabaId)
}

// ------------------------------------------------------------
// WABA context resolution
// ------------------------------------------------------------

interface WabaContext {
  accountId: string
  /** user_id stamped on new rows — the NOT NULL audit column. */
  userId: string
  /** Decrypted tokens to try, in order. */
  tokens: string[]
  /** Ciphertext copied verbatim onto new rows. */
  accessTokenCiphertext: string
  verifyTokenCiphertext: string | null
  source: 'auto' | 'partner_onboarding'
  /** True when the token came from META_SYSTEM_USER_TOKEN (env). */
  systemToken: boolean
}

interface ConfigSibling {
  id: string
  account_id: string
  user_id: string
  access_token: string
  verify_token: string | null
  status: string | null
  is_default: boolean | null
}

function decryptSafely(value: string) {
  try { return decrypt(value) } catch { return undefined }
}

async function resolveFromConfigRows(
  db: SupabaseClient,
  wabaId: string,
): Promise<
  | { kind: 'context'; ctx: WabaContext }
  | { kind: 'none' }
  | { kind: 'error'; message: string }
> {
  const { data: rows, error } = await db
    .from('whatsapp_config')
    .select(
      'id, account_id, user_id, access_token, verify_token, status, is_default',
    )
    .eq('waba_id', wabaId)

  if (error) {
    return { kind: 'error', message: `config lookup failed: ${error.message}` }
  }
  const siblings = (rows ?? []) as ConfigSibling[]
  if (siblings.length === 0) return { kind: 'none' }

  const accountIds = new Set(siblings.map((row) => row.account_id))
  if (accountIds.size > 1) {
    // One WABA must live in exactly one organization. Rows spanning
    // accounts mean manual data corruption — provisioning would
    // silently pick a side, so refuse and let a human resolve it.
    return {
      kind: 'error',
      message: `WABA ${wabaId} is linked to ${accountIds.size} accounts`,
    }
  }

  // Prefer a connected, default row as the token/donor source; any
  // sibling works since the token is WABA-scoped.
  const donor =
    siblings.find((row) => row.status === 'connected' && row.is_default) ??
    siblings.find((row) => row.status === 'connected') ??
    siblings[0]

  const tokens: string[] = []
  for (const row of [donor, ...siblings.filter(row => row !== donor)]) {
    try {
      const token = decrypt(row.access_token).trim()
      if (!token) continue
      if (!tokens.includes(token)) tokens.push(token)
    } catch {
      // Undecryptable row (key rotation) — skip it; other siblings may work.
    }
  }
  if (tokens.length === 0) {
    return { kind: 'error', message: `no decryptable token for WABA ${wabaId}` }
  }

  const verifyToken = process.env.META_WEBHOOK_VERIFY_TOKEN
  return {
    kind: 'context',
    ctx: {
      accountId: donor.account_id,
      userId: donor.user_id,
      tokens,
      accessTokenCiphertext: donor.access_token,
      verifyTokenCiphertext:
        donor.verify_token ?? (verifyToken ? encrypt(verifyToken) : null),
      source: 'auto',
      systemToken: false,
    },
  }
}

interface OnboardingRequestRow {
  id: string
  account_id: string | null
  created_by: string | null
  status: string
}

const PROVISIONABLE_REQUEST_STATUSES = [
  'awaiting_meta_acceptance',
  'awaiting_number',
  'provisioned',
]

async function resolveFromOnboardingRequest(
  db: SupabaseClient,
  wabaId: string,
): Promise<
  | { kind: 'context'; ctx: WabaContext }
  | { kind: 'unassigned' }
  | { kind: 'none' }
  | { kind: 'error'; message: string }
> {
  // The table arrives with migration 087. If it isn't there yet the
  // query errors — treat as "no request" rather than failing syncs.
  const { data: rows, error } = await db
    .from('waba_onboarding_requests')
    .select('id, account_id, created_by, status')
    .eq('waba_id', wabaId)
    .in('status', PROVISIONABLE_REQUEST_STATUSES)

  if (error) {
    // Table absent (migration 087 not yet applied) or PostgREST can't
    // resolve it — treat as "no request" rather than failing syncs.
    const missing =
      error.code === '42P01' ||
      error.code === 'PGRST205' ||
      /waba_onboarding_requests/i.test(error.message ?? '')
    if (missing) return { kind: 'none' }
    return { kind: 'error', message: `request lookup failed: ${error.message}` }
  }
  const request = ((rows ?? []) as OnboardingRequestRow[])[0]
  if (!request) return { kind: 'none' }
  if (!request.account_id) return { kind: 'unassigned' }

  const systemToken = process.env.META_SYSTEM_USER_TOKEN?.trim()
  if (!systemToken) {
    return {
      kind: 'error',
      message: 'META_SYSTEM_USER_TOKEN is not configured',
    }
  }

  // user_id is a NOT NULL audit FK. Prefer whoever created the request;
  // fall back to the platform owner for webhook-created rows.
  let userId = request.created_by
  if (!userId) {
    const { data: owner } = await db
      .from('platform_owner')
      .select('user_id')
      .limit(1)
      .maybeSingle()
    userId = (owner as { user_id?: string } | null)?.user_id ?? null
  }
  if (!userId) {
    return {
      kind: 'error',
      message: 'no user available to own provisioned rows',
    }
  }

  const verifyToken = process.env.META_WEBHOOK_VERIFY_TOKEN
  return {
    kind: 'context',
    ctx: {
      accountId: request.account_id,
      userId,
      tokens: [systemToken],
      accessTokenCiphertext: encrypt(systemToken),
      verifyTokenCiphertext: verifyToken ? encrypt(verifyToken) : null,
      source: 'partner_onboarding',
      systemToken: true,
    },
  }
}

// ------------------------------------------------------------
// Core sync
// ------------------------------------------------------------

/**
 * List every phone number Meta reports on `wabaId` and reconcile it
 * with `whatsapp_config`: insert missing rows, refresh drifted
 * metadata on existing ones. Idempotent — safe to call from webhook
 * bursts, the sync button, and the platform console.
 */
export async function syncWabaNumbers(
  db: SupabaseClient,
  wabaId: string,
  expectedAccount?: string,
): Promise<WabaSyncResult> {
  try {
    const fromConfig = await resolveFromConfigRows(db, wabaId)
    if (fromConfig.kind === 'error') {
      return { status: 'error', provisioned: [], refreshed: 0, error: fromConfig.message }
    }

    let ctx = fromConfig.kind === 'context' ? fromConfig.ctx : null
    if (expectedAccount && ctx?.accountId !== expectedAccount) {
      return { status: 'error', provisioned: [], refreshed: 0, error: 'Account ownership changed. Reload settings.' }
    }
    if (!ctx) {
      const fromRequest = await resolveFromOnboardingRequest(db, wabaId)
      if (fromRequest.kind === 'error') {
        return { status: 'error', provisioned: [], refreshed: 0, error: fromRequest.message }
      }
      if (fromRequest.kind === 'unassigned') {
        return { status: 'unassigned', provisioned: [], refreshed: 0 }
      }
      if (fromRequest.kind === 'context') ctx = fromRequest.ctx
    }

    if (!ctx) {
      return { status: 'unknown_waba', provisioned: [], refreshed: 0 }
    }

    // Partner-onboarded WABAs may not be subscribed to our app's
    // webhooks yet — subscribing is idempotent and cheap.
    if (ctx.systemToken) {
      try {
        await subscribeWabaToApp({
          wabaId,
          accessToken: ctx.tokens[0],
        })
      } catch (err) {
        console.warn(
          '[waba-sync] subscribed_apps failed (non-fatal):',
          err instanceof Error ? err.message : err,
        )
      }
    }

    let verifiedToken = ''
    let phones: WabaPhoneNumber[] | null = null
    let lastError: unknown = null
    // Prefer the business grant over a platform credential when both are valid.
    const platform = process.env.META_SYSTEM_USER_TOKEN?.trim()
    for (const token of [...ctx.tokens].sort((a,b) => Number(a === platform) - Number(b === platform))) {
      try {
        const discovered = await listWabaPhoneNumbers({ wabaId, accessToken: token })
        // Registration, storage and voice sync must use the grant that succeeded.
        ctx = { ...ctx, tokens: [token], accessTokenCiphertext:
          token === decryptSafely(ctx.accessTokenCiphertext) ? ctx.accessTokenCiphertext : encrypt(token) }
        verifiedToken = token
        phones = discovered
        break
      } catch (err) {
        lastError = err
      }
    }
    if (!phones) {
      const code = Number((lastError as {code?: number} | null)?.code)
      const error = code === 190 ? 'Meta login expired. Reconnect WhatsApp.'
        : [10, 200, 100].includes(code) ? 'Check the business account ID and WhatsApp management access in Meta.'
        : [4, 17, 32, 613].includes(code) ? 'Meta rate limit. Retry later.'
        : 'Meta number lookup did not finish. Retry sync.'
      return { status: 'error', provisioned: [], refreshed: 0, error: error + (Number.isInteger(code) && code > 0 ? ' (Meta ' + code + ')' : '') }
    }

    const result: WabaSyncResult = {
      status: 'synced',
      provisioned: [],
      refreshed: 0,
    }

    for (const phone of phones) {
      if (!phone.id) continue
      let outcome: ReconcileOutcome
      try { outcome = await reconcilePhoneNumber(db, ctx, wabaId, phone) }
      catch { outcome = 'failed' }
      if (outcome === 'failed') result.failed = (result.failed ?? 0) + 1
      if (process.env.SIMSON_LINE_SYNC === 'yes' && outcome !== 'failed') {
        const status = await syncCrmVoice(db, ctx.accountId, wabaId, phone.id, ctx.systemToken ? '' : verifiedToken)
        if (status) (result.voice ??= []).push({ number: phone.display_phone_number || phone.id, status })
      }
      if (outcome === 'provisioned') {
        result.provisioned.push({
          phone_number_id: phone.id,
          display_phone_number: phone.display_phone_number,
        })
      } else if (outcome === 'refreshed') {
        result.refreshed += 1
      }
    }

    return result
  } catch {
    const message = 'Account sync interrupted. Retry sync.'
    console.error('[waba-sync] unexpected failure:', message)
    return { status: 'error', provisioned: [], refreshed: 0, error: message }
  }
}

type ReconcileOutcome = 'provisioned' | 'refreshed' | 'skipped' | 'failed'

async function reconcilePhoneNumber(
  db: SupabaseClient,
  ctx: WabaContext,
  wabaId: string,
  phone: WabaPhoneNumber,
): Promise<ReconcileOutcome> {
  const { data: existing, error: lookupError } = await db
    .from('whatsapp_config')
    .select(
      'id, account_id, display_phone_number, verified_name, is_on_biz_app',
    )
    .eq('phone_number_id', phone.id)
    .maybeSingle()

  if (lookupError) {
    console.error(
      `[waba-sync] phone lookup failed for ${phone.id}:`,
      lookupError.message,
    )
    return 'failed'
  }

  if (existing) {
    if (existing.account_id !== ctx.accountId) {
      console.error(
        `[waba-sync] phone ${phone.id} already belongs to another account — skipped`,
      )
      return 'failed'
    }
    return refreshExistingRow(db, existing, phone)
  }

  return provisionPhoneNumber(db, ctx, wabaId, phone)
}

interface ExistingConfigRow {
  id: string
  account_id: string
  display_phone_number: string | null
  verified_name: string | null
  is_on_biz_app: boolean | null
}

async function refreshExistingRow(
  db: SupabaseClient,
  current: ExistingConfigRow,
  phone: WabaPhoneNumber,
): Promise<ReconcileOutcome> {
  const updates: Record<string, unknown> = {}
  const display = phone.display_phone_number ?? null
  const verified = phone.verified_name ?? null
  const onBizApp = Boolean(phone.is_on_biz_app)
  if (
    current.display_phone_number !== display ||
    current.verified_name !== verified ||
    Boolean(current.is_on_biz_app) !== onBizApp
  ) {
    updates.display_phone_number = display
    updates.verified_name = verified
    updates.is_on_biz_app = onBizApp
  }
  if (Object.keys(updates).length === 0) return 'skipped'

  updates.updated_at = new Date().toISOString()
  const { error } = await db
    .from('whatsapp_config')
    .update(updates)
    .eq('id', current.id)
  if (error) {
    console.error(`[waba-sync] refresh failed for row ${current.id}:`, error.message)
    return 'failed'
  }
  return 'refreshed'
}

async function provisionPhoneNumber(
  db: SupabaseClient,
  ctx: WabaContext,
  wabaId: string,
  phone: WabaPhoneNumber,
): Promise<ReconcileOutcome> {
  const now = new Date().toISOString()
  const isOnBizApp = Boolean(phone.is_on_biz_app)
  const accessToken = ctx.tokens[0]

  // Coexistence numbers ride the WhatsApp Business app — no /register
  // call, but Meta still needs the smb sync requests (same as the
  // embedded-signup route).
  let registeredAt: string | null = null
  let registrationError: string | null = null
  let status: 'connected' | 'disconnected' = 'connected'
  let connectedAt: string | null = now

  if (isOnBizApp) {
    registeredAt = now
    try {
      await requestSmbAppData({
        phoneNumberId: phone.id,
        accessToken,
        syncType: 'smb_app_state_sync',
      })
      await requestSmbAppData({
        phoneNumberId: phone.id,
        accessToken,
        syncType: 'history',
      })
    } catch (err) {
      console.warn(
        `[waba-sync] smb sync request failed for ${phone.id}:`,
        err instanceof Error ? err.message : err,
      )
    }
  } else if (shouldRegisterPhone(isOnBizApp)) {
    // Best-effort registration without a PIN: succeeds when the number
    // has no 2FA (or is already registered to this app). A 2FA-protected
    // number lands as disconnected + last_registration_error, and the
    // existing PIN UI completes it — same semantics as manual setup.
    try {
      const registration = await registerPhoneNumber({
        phoneNumberId: phone.id,
        accessToken,
      })
      if (registration.success) registeredAt = now
    } catch (err) {
      registrationError =
        err instanceof Error ? err.message : 'Unknown Meta API error'
      status = 'disconnected'
      connectedAt = null
      console.warn(
        `[waba-sync] /register failed for ${phone.id}:`,
        registrationError,
      )
    }
  }

  const { data: defaultRow } = await db
    .from('whatsapp_config')
    .select('id')
    .eq('account_id', ctx.accountId)
    .eq('is_default', true)
    .maybeSingle()
  const isDefault = !defaultRow

  const row = {
    account_id: ctx.accountId,
    user_id: ctx.userId,
    is_default: isDefault,
    phone_number_id: phone.id,
    waba_id: wabaId,
    display_phone_number: phone.display_phone_number ?? null,
    verified_name: phone.verified_name ?? null,
    is_on_biz_app: isOnBizApp,
    source: ctx.source,
    access_token: ctx.accessTokenCiphertext,
    verify_token: ctx.verifyTokenCiphertext,
    status,
    connected_at: connectedAt,
    subscribed_apps_at: now,
    registered_at: registeredAt,
    last_registration_error: registrationError,
    updated_at: now,
  }

  const { error } = await db.from('whatsapp_config').insert(row)
  if (error) {
    if (isUniqueViolation(error)) {
      // Two concurrent syncs raced the same number. If it was the
      // one-default index, retry once without the flag; if it was the
      // phone_number_id key, the other writer won — treat as done.
      if (/one_default|is_default/i.test(error.message ?? '')) {
        const retry = await db
          .from('whatsapp_config')
          .insert({ ...row, is_default: false })
        if (!retry.error) return 'provisioned'
        if (isUniqueViolation(retry.error)) return 'skipped'
        console.error(
          `[waba-sync] insert retry failed for ${phone.id}:`,
          retry.error.message,
        )
        return 'failed'
      }
      return 'skipped'
    }
    console.error(
      `[waba-sync] insert failed for ${phone.id}:`,
      error.message,
    )
    return 'failed'
  }

  console.info(
    `[waba-sync] provisioned ${phone.id} (${phone.display_phone_number ?? 'unknown'}) ` +
      `into account ${ctx.accountId} via ${ctx.source}`,
  )
  return 'provisioned'
}
