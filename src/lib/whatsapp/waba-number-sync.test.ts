import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

const h = vi.hoisted(() => ({
  listWabaPhoneNumbers: vi.fn(),
  registerPhoneNumber: vi.fn(),
  requestSmbAppData: vi.fn(),
  subscribeWabaToApp: vi.fn(),
}))

vi.mock('./meta-api', () => ({
  listWabaPhoneNumbers: h.listWabaPhoneNumbers,
  registerPhoneNumber: h.registerPhoneNumber,
  requestSmbAppData: h.requestSmbAppData,
  subscribeWabaToApp: h.subscribeWabaToApp,
}))

vi.mock('./encryption', () => ({
  encrypt: (value: string) => `enc:${value}`,
  decrypt: (value: string) =>
    value.startsWith('enc:') ? value.slice(4) : value,
}))

vi.mock('@/lib/contacts/dedupe', () => ({
  isUniqueViolation: (error: unknown) =>
    (error as { code?: string } | null)?.code === '23505',
}))

import {
  syncWabaNumbers,
  trySyncWabaNumbers,
} from './waba-number-sync'

type Row = Record<string, unknown>
type FakeError = { message: string; code?: string }

interface FakeDbState {
  configByWaba?: Row[]
  configSelectError?: FakeError | null
  phoneRow?: Row | null
  defaultConfig?: Row | null
  insertError?: FakeError | null
  updateError?: FakeError | null
  requests?: Row[]
  requestsMissing?: boolean
  requestInsertError?: FakeError | null
  platformOwner?: Row | null
}

interface FakeDb {
  client: SupabaseClient
  whatsappInserts: Row[]
  whatsappUpdates: { row: Row; filters: Record<string, unknown> }[]
  requestInserts: Row[]
}

/**
 * Minimal chainable/thenable Supabase stand-in. Every builder method
 * returns the same proxy; awaiting it resolves through `resolve`, which
 * dispatches on table + recorded calls. Insert/update payloads are
 * captured for assertions.
 */
function makeDb(state: FakeDbState): FakeDb {
  const whatsappInserts: Row[] = []
  const whatsappUpdates: { row: Row; filters: Record<string, unknown> }[] = []
  const requestInserts: Row[] = []

  function resolve(
    table: string,
    calls: { m: string; args: unknown[] }[],
  ): { data?: unknown; error?: FakeError | null } {
    const op = calls.find((c) =>
      ['select', 'insert', 'update', 'upsert', 'delete'].includes(c.m),
    )?.m
    const filters: Record<string, unknown> = {}
    const inFilters: Record<string, unknown[]> = {}
    const isFilters: Record<string, unknown> = {}
    let payload: unknown
    let maybeSingle = false
    for (const c of calls) {
      if (c.m === 'eq') filters[String(c.args[0])] = c.args[1]
      else if (c.m === 'in') inFilters[String(c.args[0])] = c.args[1] as unknown[]
      else if (c.m === 'is') isFilters[String(c.args[0])] = c.args[1]
      else if (['insert', 'update', 'upsert'].includes(c.m)) payload = c.args[0]
      else if (c.m === 'maybeSingle' || c.m === 'single') maybeSingle = true
    }

    if (table === 'whatsapp_config') {
      if (op === 'insert') {
        whatsappInserts.push(payload as Row)
        return { data: null, error: state.insertError ?? null }
      }
      if (op === 'update') {
        whatsappUpdates.push({
          row: payload as Row,
          filters: { ...filters, ...inFilters },
        })
        return { data: null, error: state.updateError ?? null }
      }
      if (state.configSelectError) {
        return { data: null, error: state.configSelectError }
      }
      if ('waba_id' in filters) {
        return { data: state.configByWaba ?? [], error: null }
      }
      if ('phone_number_id' in filters) {
        return {
          data: maybeSingle
            ? (state.phoneRow ?? null)
            : state.phoneRow
              ? [state.phoneRow]
              : [],
          error: null,
        }
      }
      if ('account_id' in filters) {
        return {
          data: maybeSingle ? (state.defaultConfig ?? null) : [],
          error: null,
        }
      }
      return { data: [], error: null }
    }

    if (table === 'waba_onboarding_requests') {
      if (op === 'insert') {
        requestInserts.push(payload as Row)
        return { data: null, error: state.requestInsertError ?? null }
      }
      if (op === 'update') return { data: null, error: null }
      if (state.requestsMissing) {
        return {
          data: null,
          error: {
            code: '42P01',
            message:
              'relation "public.waba_onboarding_requests" does not exist',
          },
        }
      }
      let rows = [...(state.requests ?? [])]
      for (const [key, value] of Object.entries(filters)) {
        rows = rows.filter((row) => row[key] === value)
      }
      for (const [key, value] of Object.entries(isFilters)) {
        rows = rows.filter((row) =>
          value === null ? row[key] == null : row[key] === value,
        )
      }
      for (const [key, values] of Object.entries(inFilters)) {
        rows = rows.filter((row) => values.includes(row[key]))
      }
      return {
        data: maybeSingle ? (rows[0] ?? null) : rows,
        error: null,
      }
    }

    if (table === 'platform_owner') {
      return {
        data: maybeSingle
          ? (state.platformOwner ?? null)
          : state.platformOwner
            ? [state.platformOwner]
            : [],
        error: null,
      }
    }

    return { data: [], error: null }
  }

  const client = {
    from(table: string) {
      const calls: { m: string; args: unknown[] }[] = []
      const proxy = new Proxy(
        {},
        {
          get(_target, prop) {
            if (prop === 'then') {
              return (
                onFulfilled?: ((value: unknown) => unknown) | null,
                onRejected?: ((reason: unknown) => unknown) | null,
              ) =>
                Promise.resolve(resolve(table, calls)).then(
                  onFulfilled,
                  onRejected,
                )
            }
            if (typeof prop !== 'string') return undefined
            return (...args: unknown[]) => {
              calls.push({ m: prop, args })
              return proxy
            }
          },
        },
      )
      return proxy
    },
  } as unknown as SupabaseClient

  return { client, whatsappInserts, whatsappUpdates, requestInserts }
}

const SIBLING: Row = {
  id: 'cfg-1',
  account_id: 'acc-1',
  user_id: 'user-1',
  access_token: 'enc:tok-1',
  verify_token: 'enc:verify-1',
  status: 'connected',
  is_default: true,
}

const PHONES = [
  {
    id: 'pn-old',
    display_phone_number: '+15550001111',
    verified_name: 'Old Line',
    is_on_biz_app: false,
  },
  {
    id: 'pn-new',
    display_phone_number: '+15550002222',
    verified_name: 'New Line',
    is_on_biz_app: false,
  },
]

describe('syncWabaNumbers', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    delete process.env.META_SYSTEM_USER_TOKEN
    h.listWabaPhoneNumbers.mockResolvedValue(PHONES)
    h.registerPhoneNumber.mockResolvedValue({
      success: true,
      alreadyRegistered: false,
    })
    h.requestSmbAppData.mockResolvedValue(undefined)
    h.subscribeWabaToApp.mockResolvedValue(undefined)
  })

  afterEach(() => {
    delete process.env.META_SYSTEM_USER_TOKEN
  })

  it('never syncs a WABA after its account changes', async () => {
    const db = makeDb({configByWaba: [SIBLING]})
    const result = await syncWabaNumbers(db.client, 'waba-cfg', 'another')
    expect(result.status).toBe('error')
    expect(h.listWabaPhoneNumbers).not.toHaveBeenCalled()
  })

  it('uses the working sibling grant after the default grant expires', async () => {
    const db = makeDb({configByWaba: [SIBLING, {...SIBLING, id:'second', access_token:'enc:tok-2'}]})
    h.listWabaPhoneNumbers.mockRejectedValueOnce({code:190})
    const result = await syncWabaNumbers(db.client, 'waba-cfg')
    expect(result.status).toBe('synced')
    expect(h.registerPhoneNumber).toHaveBeenCalledWith(expect.objectContaining({accessToken:'tok-2'}))
  })

  it('returns unknown_waba when no config row or onboarding request claims the WABA', async () => {
    const db = makeDb({})
    const result = await syncWabaNumbers(db.client, 'waba-unknown')
    expect(result.status).toBe('unknown_waba')
    expect(h.listWabaPhoneNumbers).not.toHaveBeenCalled()
  })

  it('provisions missing numbers from a sibling config row, copying ciphertext verbatim', async () => {
    const db = makeDb({
      configByWaba: [SIBLING],
      // No existing rows — both Meta numbers are new to whatsapp_config.
      phoneRow: null,
    })
    const result = await syncWabaNumbers(db.client, 'waba-1')

    expect(result.status).toBe('synced')
    expect(result.provisioned.map((p) => p.phone_number_id)).toEqual([
      'pn-old',
      'pn-new',
    ])
    expect(db.whatsappInserts).toHaveLength(2)
    const inserted = db.whatsappInserts[0]
    expect(inserted).toMatchObject({
      account_id: 'acc-1',
      user_id: 'user-1',
      phone_number_id: 'pn-old',
      waba_id: 'waba-1',
      access_token: 'enc:tok-1',
      verify_token: 'enc:verify-1',
      source: 'auto',
      status: 'connected',
      is_default: true,
    })
    // The WABA-scoped token is reused — decrypted sibling token passed to Meta.
    expect(h.listWabaPhoneNumbers).toHaveBeenCalledWith({
      wabaId: 'waba-1',
      accessToken: 'tok-1',
    })
    // Non-biz-app numbers go through /register (PIN now optional).
    expect(h.registerPhoneNumber).toHaveBeenCalledWith({
      phoneNumberId: 'pn-old',
      accessToken: 'tok-1',
    })
    expect(h.registerPhoneNumber).toHaveBeenCalledWith({
      phoneNumberId: 'pn-new',
      accessToken: 'tok-1',
    })
  })

  it('skips subscribeWabaToApp for config-row contexts (already subscribed)', async () => {
    const db = makeDb({ configByWaba: [SIBLING] })
    await syncWabaNumbers(db.client, 'waba-cfg')
    expect(h.subscribeWabaToApp).not.toHaveBeenCalled()
  })

  it('refreshes drifted metadata on an existing row instead of inserting', async () => {
    const db = makeDb({
      configByWaba: [SIBLING],
      phoneRow: {
        id: 'cfg-x',
        account_id: 'acc-1',
        display_phone_number: 'OLD-NUMBER',
        verified_name: 'Old Name',
        is_on_biz_app: false,
      },
    })
    h.listWabaPhoneNumbers.mockResolvedValue([PHONES[0]])
    const result = await syncWabaNumbers(db.client, 'waba-refresh')
    expect(result.status).toBe('synced')
    expect(result.provisioned).toHaveLength(0)
    expect(result.refreshed).toBe(1)
    expect(db.whatsappInserts).toHaveLength(0)
    expect(db.whatsappUpdates).toHaveLength(1)
    expect(db.whatsappUpdates[0].row).toMatchObject({
      display_phone_number: '+15550001111',
      verified_name: 'Old Line',
    })
  })

  it('refuses to provision when sibling rows span multiple accounts', async () => {
    const db = makeDb({
      configByWaba: [SIBLING, { ...SIBLING, account_id: 'acc-2' }],
    })
    const result = await syncWabaNumbers(db.client, 'waba-split')
    expect(result.status).toBe('error')
    expect(result.error).toMatch(/accounts/)
    expect(h.listWabaPhoneNumbers).not.toHaveBeenCalled()
  })

  it('returns unassigned when a provisionable request has no account yet', async () => {
    const db = makeDb({
      requests: [
        {
          id: 'req-1',
          account_id: null,
          created_by: 'user-1',
          status: 'awaiting_number',
          waba_id: 'waba-unassigned',
        },
      ],
    })
    const result = await syncWabaNumbers(db.client, 'waba-unassigned')
    expect(result.status).toBe('unassigned')
    expect(h.listWabaPhoneNumbers).not.toHaveBeenCalled()
  })

  it('errors when a partner request exists but META_SYSTEM_USER_TOKEN is unset', async () => {
    const db = makeDb({
      requests: [
        {
          id: 'req-2',
          account_id: 'acc-9',
          created_by: 'user-9',
          status: 'awaiting_number',
          waba_id: 'waba-partner',
        },
      ],
      platformOwner: { user_id: 'owner-1' },
    })
    const result = await syncWabaNumbers(db.client, 'waba-partner')
    expect(result.status).toBe('error')
    expect(result.error).toMatch(/META_SYSTEM_USER_TOKEN/)
  })

  it('provisions partner-onboarded numbers with the system token and partner_onboarding source', async () => {
    process.env.META_SYSTEM_USER_TOKEN = 'sys-token'
    const db = makeDb({
      requests: [
        {
          id: 'req-3',
          account_id: 'acc-9',
          created_by: null,
          status: 'awaiting_number',
          waba_id: 'waba-partner-ok',
        },
      ],
      platformOwner: { user_id: 'owner-1' },
    })
    h.listWabaPhoneNumbers.mockResolvedValue([PHONES[1]])

    const result = await syncWabaNumbers(db.client, 'waba-partner-ok')

    expect(result.status).toBe('synced')
    expect(result.provisioned).toHaveLength(1)
    // Partner WABAs get subscribed to our app before listing.
    expect(h.subscribeWabaToApp).toHaveBeenCalledWith({
      wabaId: 'waba-partner-ok',
      accessToken: 'sys-token',
    })
    expect(h.listWabaPhoneNumbers).toHaveBeenCalledWith({
      wabaId: 'waba-partner-ok',
      accessToken: 'sys-token',
    })
    expect(db.whatsappInserts[0]).toMatchObject({
      account_id: 'acc-9',
      // created_by was null → platform owner becomes the audit user.
      user_id: 'owner-1',
      source: 'partner_onboarding',
      access_token: 'enc:sys-token',
    })
  })

  it('treats a missing waba_onboarding_requests table as no request', async () => {
    const db = makeDb({ requestsMissing: true })
    const result = await syncWabaNumbers(db.client, 'waba-no-table')
    expect(result.status).toBe('unknown_waba')
  })

  it('marks a 2FA-protected number disconnected with the registration error', async () => {
    const db = makeDb({ configByWaba: [SIBLING] })
    h.listWabaPhoneNumbers.mockResolvedValue([PHONES[0]])
    h.registerPhoneNumber.mockRejectedValue(new Error('pin required'))

    const result = await syncWabaNumbers(db.client, 'waba-2fa')

    expect(result.status).toBe('synced')
    expect(db.whatsappInserts[0]).toMatchObject({
      phone_number_id: 'pn-old',
      status: 'disconnected',
      connected_at: null,
      last_registration_error: 'pin required',
    })
  })
})

describe('trySyncWabaNumbers cooldown', () => {
  it('damps repeated webhook-driven syncs for the same WABA', async () => {
    const db = makeDb({ configByWaba: [SIBLING] })
    const first = await trySyncWabaNumbers(db.client, 'waba-cooldown')
    expect(first.status).toBe('synced')

    const second = await trySyncWabaNumbers(db.client, 'waba-cooldown')
    expect(second.status).toBe('cooldown')

    // A different WABA is unaffected.
    const other = makeDb({ configByWaba: [SIBLING] })
    const third = await trySyncWabaNumbers(other.client, 'waba-other')
    expect(third.status).toBe('synced')
  })
})
