import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

const h = vi.hoisted(() => ({
  trySyncWabaNumbers: vi.fn(),
  disconnectWhatsAppNumber: vi.fn(),
}))

vi.mock('./waba-number-sync', () => ({
  trySyncWabaNumbers: h.trySyncWabaNumbers,
}))

vi.mock('./numbers', () => ({
  disconnectWhatsAppNumber: h.disconnectWhatsAppNumber,
}))

import { handleAccountUpdateChange } from './account-update-webhook'

type Row = Record<string, unknown>
type FakeError = { message: string; code?: string }

interface FakeDbState {
  /** waba_onboarding_requests rows visible to selects. */
  requests?: Row[]
  requestsMissing?: boolean
  /** whatsapp_config row for the PHONE_NUMBER_REMOVED lookup. */
  configRow?: Row | null
}

interface FakeDb {
  client: SupabaseClient
  requestUpdates: { row: Row; filters: Record<string, unknown> }[]
  requestInserts: Row[]
  configUpdates: { row: Row; filters: Record<string, unknown> }[]
}

/**
 * Chainable/thenable Supabase stand-in covering the queries this handler
 * makes: request lookups by waba_id / client_business_id, request
 * updates/inserts, the partner-removal config sweep, and the
 * phone_number_id config lookup.
 */
function makeDb(state: FakeDbState): FakeDb {
  const requestUpdates: FakeDb['requestUpdates'] = []
  const requestInserts: Row[] = []
  const configUpdates: FakeDb['configUpdates'] = []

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
      else if (c.m === 'neq') filters[`!${String(c.args[0])}`] = c.args[1]
      else if (['insert', 'update', 'upsert'].includes(c.m)) payload = c.args[0]
      else if (c.m === 'maybeSingle' || c.m === 'single') maybeSingle = true
    }

    if (table === 'waba_onboarding_requests') {
      if (op === 'insert') {
        requestInserts.push(payload as Row)
        return { data: null, error: null }
      }
      if (op === 'update') {
        requestUpdates.push({
          row: payload as Row,
          filters: { ...filters, ...inFilters },
        })
        return { data: null, error: null }
      }
      if (state.requestsMissing) {
        return {
          data: null,
          error: { code: '42P01', message: 'relation does not exist' },
        }
      }
      let rows = [...(state.requests ?? [])]
      for (const [key, value] of Object.entries(filters)) {
        if (key.startsWith('!')) continue // neq — sweep updates don't filter selects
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

    if (table === 'whatsapp_config') {
      if (op === 'update') {
        configUpdates.push({
          row: payload as Row,
          filters: { ...filters, ...inFilters },
        })
        return { data: null, error: null }
      }
      if ('phone_number_id' in filters) {
        return {
          data: maybeSingle ? (state.configRow ?? null) : [],
          error: null,
        }
      }
      return { data: [], error: null }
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

  return { client, requestUpdates, requestInserts, configUpdates }
}

const PARTNER_VALUE = {
  event: 'PARTNER_ADDED',
  waba_info: { waba_id: 'waba-42', owner_business_id: 'biz-777' },
}

describe('handleAccountUpdateChange', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    h.trySyncWabaNumbers.mockResolvedValue({
      status: 'synced',
      provisioned: [{ phone_number_id: 'pn-1' }],
      refreshed: 0,
    })
    h.disconnectWhatsAppNumber.mockResolvedValue(undefined)
  })

  it('PARTNER_ADDED stamps the pending request by business id, then syncs', async () => {
    const db = makeDb({
      requests: [
        {
          id: 'req-1',
          account_id: 'acc-1',
          status: 'awaiting_meta_acceptance',
          waba_id: null,
          client_business_id: 'biz-777',
        },
      ],
    })

    await handleAccountUpdateChange('partner-portfolio-1', PARTNER_VALUE, db.client)

    // The request was found by client_business_id and stamped with the WABA.
    const stamp = db.requestUpdates.find((u) => u.row.waba_id === 'waba-42')
    expect(stamp).toBeDefined()
    expect(stamp?.row.status).toBe('awaiting_number')
    expect(stamp?.filters.id).toBe('req-1')

    expect(h.trySyncWabaNumbers).toHaveBeenCalledWith(db.client, 'waba-42')
    // Sync provisioned → request advanced to provisioned.
    const provisioned = db.requestUpdates.find(
      (u) => u.row.status === 'provisioned',
    )
    expect(provisioned?.filters.id).toBe('req-1')
    expect(provisioned?.row.resolved_at).toBeTruthy()
  })

  it('PARTNER_ADDED with no matching request parks an unassigned row', async () => {
    const db = makeDb({ requests: [] })
    h.trySyncWabaNumbers.mockResolvedValue({
      status: 'unassigned',
      provisioned: [],
      refreshed: 0,
    })

    await handleAccountUpdateChange('partner-portfolio-1', PARTNER_VALUE, db.client)

    expect(db.requestInserts).toHaveLength(1)
    expect(db.requestInserts[0]).toMatchObject({
      account_id: null,
      status: 'unassigned',
      waba_id: 'waba-42',
      owner_business_id: 'biz-777',
      client_business_id: 'biz-777',
    })
  })

  it('PARTNER_ADDED without waba_info is a logged no-op', async () => {
    const db = makeDb({})
    await handleAccountUpdateChange(
      'partner-portfolio-1',
      { event: 'PARTNER_ADDED' },
      db.client,
    )
    expect(h.trySyncWabaNumbers).not.toHaveBeenCalled()
    expect(db.requestInserts).toHaveLength(0)
  })

  it('PARTNER_REMOVED disconnects every config row on the WABA and fails pending requests', async () => {
    const db = makeDb({})
    await handleAccountUpdateChange(
      'partner-portfolio-1',
      { event: 'PARTNER_REMOVED', waba_info: { waba_id: 'waba-42' } },
      db.client,
    )

    expect(db.configUpdates).toHaveLength(1)
    expect(db.configUpdates[0].row.status).toBe('disconnected')
    expect(db.configUpdates[0].filters.waba_id).toBe('waba-42')

    const failUpdate = db.requestUpdates.find((u) => u.row.status === 'failed')
    expect(failUpdate?.filters.waba_id).toBe('waba-42')
    expect(h.trySyncWabaNumbers).not.toHaveBeenCalled()
  })

  it('PHONE_NUMBER_REMOVED disconnects the matching config row', async () => {
    const db = makeDb({
      configRow: { id: 'cfg-9', account_id: 'acc-1' },
    })
    await handleAccountUpdateChange(
      'partner-portfolio-1',
      {
        event: 'PHONE_NUMBER_REMOVED',
        phone_number_id: 'pn-gone',
      },
      db.client,
    )
    expect(h.disconnectWhatsAppNumber).toHaveBeenCalledWith(
      db.client,
      'acc-1',
      'cfg-9',
    )
  })

  it('PHONE_NUMBER_REMOVED without a known number is a no-op', async () => {
    const db = makeDb({ configRow: null })
    await handleAccountUpdateChange(
      'partner-portfolio-1',
      { event: 'PHONE_NUMBER_REMOVED', phone_number_id: 'pn-unknown' },
      db.client,
    )
    expect(h.disconnectWhatsAppNumber).not.toHaveBeenCalled()
  })

  it('PHONE_NUMBER_ADDED syncs the WABA from waba_info', async () => {
    const db = makeDb({})
    await handleAccountUpdateChange(
      'partner-portfolio-1',
      {
        event: 'PHONE_NUMBER_ADDED',
        waba_info: { waba_id: 'waba-42' },
        phone_number_id: 'pn-new',
      },
      db.client,
    )
    expect(h.trySyncWabaNumbers).toHaveBeenCalledWith(db.client, 'waba-42')
    // Provisioned → matching request marked provisioned (none here).
    expect(db.requestUpdates).toHaveLength(0)
  })

  it('unhandled account_update events are ignored', async () => {
    const db = makeDb({})
    await handleAccountUpdateChange(
      'partner-portfolio-1',
      { event: 'ACCOUNT_REVIEW_UPDATE' },
      db.client,
    )
    expect(h.trySyncWabaNumbers).not.toHaveBeenCalled()
    expect(db.requestUpdates).toHaveLength(0)
    expect(db.requestInserts).toHaveLength(0)
  })

  it('a failing sync never throws into the webhook path', async () => {
    const db = makeDb({ requests: [] })
    h.trySyncWabaNumbers.mockRejectedValue(new Error('graph down'))
    await expect(
      handleAccountUpdateChange('p', PARTNER_VALUE, db.client),
    ).resolves.toBeUndefined()
  })
})
