import { describe, it, expect, vi, beforeEach } from 'vitest'

// Shared, hoisted state the module mocks close over. Reset per test.
const h = vi.hoisted(() => ({
  runAutomationsForTrigger: vi.fn(),
  dispatchInboundToFlows: vi.fn(),
  dispatchInboundToAiReply: vi.fn(),
  dispatchWebhookEvent: vi.fn(),
  handleAccountUpdateChange: vi.fn(),
  trySyncWabaNumbers: vi.fn(),
  backfillInboundCallIdentity: vi.fn(),
  backfillInboundCallSource: vi.fn(),
  state: {
    // Result the message upsert's .select() resolves to. A genuine insert
    // returns the row; a replayed delivery conflicts and returns [].
    messageUpsertResult: [{ id: 'msg-1' }] as { id: string }[],
    priorCustomerMsgCount: 0,
    /** Row `lookupInternalIdByMetaId` resolves for a `context.id`. */
    replyContextParent: null as { id: string } | null,
    conversation: { id: 'conv-1', unread_count: 0, account_id: 'acc-1' },
    upsertCalls: [] as { row: Record<string, unknown>; options: unknown }[],
    rpcCalls: [] as { name: string; args: Record<string, unknown> }[],
    afterCallbacks: [] as (() => Promise<void> | void)[],
    automationStarted: 0,
    automationCompleted: 0,
    /** whatsapp_config.mirror_inbound_media for the matched row (#466). */
    mirrorInboundMedia: true as boolean | undefined,
    configId: undefined as string | undefined,
    /** Rows loadConfigByPhoneNumberId resolves; null → default single row. */
    configRows: null as Record<string, unknown>[] | null,
    /** Objects the inbound-media mirror pushed into chat-media. */
    storageUploads: [] as {
      bucket: string
      path: string
      options: { contentType?: string }
    }[],
    /** Error the next storage upload resolves with, if any. */
    storageUploadError: null as { message: string } | null,
    messageStatusUpdates: [] as Record<string, unknown>[],
    recipientStatus: null as { id: string; status: string; broadcast_id: string } | null,
    recipientUpdates: [] as Record<string, unknown>[],
    broadcastUpdates: [] as Record<string, unknown>[],
    messageStatusLookup: {
      conversation_id: 'conv-1',
      conversations: { account_id: 'acc-1' },
    } as {
      conversation_id: string
      conversations: { account_id: string }
    } | null,
    existingContact: {
      id: 'contact-1',
      name: 'Ada',
      phone: '15551230000',
    } as { id: string; name: string; phone: string; manual_name?: string | null },
    contactUpdates: [] as Record<string, unknown>[],
  },
}))

vi.mock('next/server', () => ({
  after: (cb: () => Promise<void> | void) => {
    h.state.afterCallbacks.push(cb)
  },
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({ body, init }),
  },
}))

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from(table: string) {
      switch (table) {
        case 'whatsapp_config':
          return {
            select: () => ({
              eq: () =>
                Promise.resolve({
                  data:
                    h.state.configRows ??
                    [
                      {
                        id: h.state.configId,
                        account_id: 'acc-1',
                        user_id: 'user-1',
                        access_token: 'enc',
                        mirror_inbound_media: h.state.mirrorInboundMedia,
                      },
                    ],
                  error: null,
                }),
            }),
          }
        case 'conversations':
          // findOrCreateConversation: select().eq().eq().order().limit()
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  eq: () => ({
                    order: () => ({ limit: () => Promise.resolve({ data: [h.state.conversation], error: null }) }),
                  }),
                  order: () => ({
                    limit: () =>
                      Promise.resolve({
                        data: [h.state.conversation],
                        error: null,
                      }),
                  }),
                }),
              }),
            }),
            update: () => ({ eq: () => ({ or: () => Promise.resolve({ error: null }) }) }),
          }
        case 'broadcast_recipients':
          // flagBroadcastReplyIfAny: select().eq().eq().in().order().limit()
          return {
            select: (columns: string) =>
              columns === 'id, status, broadcast_id'
                ? {
                    eq: () => ({
                      maybeSingle: () =>
                        Promise.resolve({ data: h.state.recipientStatus, error: null }),
                    }),
                  }
                : {
                    eq: () => ({
                      eq: () => ({
                        in: () => ({
                          order: () => ({
                            limit: () =>
                              Promise.resolve({ data: [], error: null }),
                          }),
                        }),
                      }),
                    }),
                  },
            update: (row: Record<string, unknown>) => {
              h.state.recipientUpdates.push(row)
              return { eq: () => Promise.resolve({ error: null }) }
            },
          }
        case 'broadcasts':
          return { update: (row: Record<string, unknown>) => {
            h.state.broadcastUpdates.push(row)
            return { eq: () => Promise.resolve({ error: null }) }
          } }
        case 'messages':
          return {
            update: (row: Record<string, unknown>) => {
              h.state.messageStatusUpdates.push(row)
              return {
                eq: () => Promise.resolve({ error: null }),
              }
            },
            // Two different chains land here, told apart by the count
            // option: the prior-message count (head request) and the
            // reply-context parent lookup.
            select: (columns: string, options?: { head?: boolean }) =>
              options?.head
                ? // priorCustomerMsgCount: select('id',{count,head}).eq().eq()
                  {
                    eq: () => ({
                      eq: () =>
                        Promise.resolve({
                          count: h.state.priorCustomerMsgCount,
                          error: null,
                        }),
                    }),
                  }
                : columns === 'message_id'
                  ? { eq: () => ({ in: () => Promise.resolve({ data: [], error: null }) }) }
                : columns ===
                    'conversation_id, conversations(account_id)'
                  ? {
                      eq: () => ({
                        limit: () => ({
                          maybeSingle: () =>
                            Promise.resolve({
                              data: h.state.messageStatusLookup,
                              error: null,
                            }),
                        }),
                      }),
                    }
                : // lookupInternalIdByMetaId: select('id').eq().eq().maybeSingle()
                  {
                    eq: () => ({
                      eq: () => ({
                        maybeSingle: () =>
                          Promise.resolve({
                            data: h.state.replyContextParent,
                            error: null,
                          }),
                      }),
                    }),
                  },
            // Idempotent insert: upsert(...).select('id')
            upsert: (row: Record<string, unknown>, options: unknown) => {
              h.state.upsertCalls.push({ row, options })
              return {
                select: () =>
                  Promise.resolve({
                    data: h.state.messageUpsertResult,
                    error: null,
                  }),
              }
            },
          }
        case 'contacts':
          return {
            update: (row: Record<string, unknown>) => {
              h.state.contactUpdates.push(row)
              return { eq: () => Promise.resolve({ error: null }) }
            },
          }
        default:
          throw new Error(`unexpected table: ${table}`)
      }
    },
    rpc: (name: string, args: Record<string, unknown>) => {
      h.state.rpcCalls.push({ name, args })
      return Promise.resolve({ data: null, error: null })
    },
    // Service-role Storage, used by the inbound-media mirror (#466).
    storage: {
      from(bucket: string) {
        return {
          upload: (
            path: string,
            _body: unknown,
            options: { contentType?: string },
          ) => {
            h.state.storageUploads.push({ bucket, path, options })
            return Promise.resolve({ error: h.state.storageUploadError })
          },
          getPublicUrl: (path: string) => ({
            data: { publicUrl: `https://cdn.test/${bucket}/${path}` },
          }),
        }
      },
    },
  }),
}))

vi.mock('@/lib/whatsapp/encryption', () => ({
  decrypt: () => 'plain-token',
  encrypt: (v: string) => v,
  isLegacyFormat: () => false,
}))
vi.mock('@/lib/whatsapp/meta-api', () => ({
  getMediaUrl: vi.fn(),
  downloadMedia: vi.fn(),
}))
vi.mock('@/lib/contacts/dedupe', () => ({
  findExistingContact: vi.fn(async () => h.state.existingContact),
  isUniqueViolation: () => false,
}))
vi.mock('@/lib/whatsapp/webhook-signature', () => ({
  verifyMetaWebhookSignature: () => true,
}))
vi.mock('@/lib/whatsapp/template-webhook', () => ({
  isTemplateWebhookField: () => false,
  handleTemplateWebhookChange: vi.fn(),
}))
vi.mock('@/lib/automations/engine', () => ({
  runAutomationsForTrigger: h.runAutomationsForTrigger,
}))
vi.mock('@/lib/flows/engine', () => ({
  dispatchInboundToFlows: h.dispatchInboundToFlows,
}))
vi.mock('@/lib/ai/auto-reply', () => ({
  dispatchInboundToAiReply: h.dispatchInboundToAiReply,
}))
vi.mock('@/lib/webhooks/deliver', () => ({
  dispatchWebhookEvent: h.dispatchWebhookEvent,
}))
vi.mock('@/lib/whatsapp/account-update-webhook', () => ({
  handleAccountUpdateChange: h.handleAccountUpdateChange,
}))
vi.mock('@/lib/whatsapp/inbound-call-identity', async (importActual) => {
  const actual = await importActual<typeof import('@/lib/whatsapp/inbound-call-identity')>()
  return {
    ...actual,
    backfillInboundCallIdentity: h.backfillInboundCallIdentity,
    backfillInboundCallSource: h.backfillInboundCallSource,
  }
})

vi.mock('@/lib/whatsapp/waba-number-sync', () => ({
  trySyncWabaNumbers: h.trySyncWabaNumbers,
}))

import { POST } from './route'
import { getMediaUrl, downloadMedia } from '@/lib/whatsapp/meta-api'

const mockGetMediaUrl = vi.mocked(getMediaUrl)
const mockDownloadMedia = vi.mocked(downloadMedia)

const TEXT_MESSAGE = {
  id: 'wamid.TEST1',
  from: '15551230000',
  timestamp: '1700000000',
  type: 'text',
  text: { body: 'hello' },
}

function inboundRequest(message: Record<string, unknown> = TEXT_MESSAGE) {
  const body = {
    entry: [
      {
        changes: [
          {
            field: 'messages',
            value: {
              metadata: { phone_number_id: 'pn-1' },
              contacts: [{ wa_id: '15551230000', profile: { name: 'Ada' } }],
              messages: [message],
            },
          },
        ],
      },
    ],
  }
  return {
    text: async () => JSON.stringify(body),
    headers: { get: () => 'sha256=stub' },
  } as unknown as Request
}

describe('phone-app outgoing echoes', () => {
  it('stores an outgoing text message in the sender number conversation', async () => {
    h.state.configId = 'line-1'
    const body = { entry: [{ changes: [{ field: 'smb_message_echoes', value: {
      metadata: { phone_number_id: 'pn-1' },
      message_echoes: [{ id: 'wamid.echo', to: '15551230000', timestamp: '1700000000', type: 'text', text: { body: 'Hello from the phone' } }],
    } }] }] }
    const req = { text: async () => JSON.stringify(body), headers: { get: () => 'sha256=stub' } } as unknown as Request
    await POST(req)
    for (const callback of h.state.afterCallbacks) await callback()
    expect(h.state.upsertCalls).toContainEqual(expect.objectContaining({ row: expect.objectContaining({ conversation_id: 'conv-1', sender_type: 'agent', content_text: 'Hello from the phone', message_id: 'wamid.echo' }) }))
  })
})

function statusRequest(
  status = 'delivered',
  errors?: Array<Record<string, unknown>>,
) {
  const body = {
    entry: [
      {
        changes: [
          {
            field: 'messages',
            value: {
              metadata: { phone_number_id: 'pn-1' },
              statuses: [
                {
                  id: 'wamid.INITIATED',
                  status,
                  timestamp: '1700000000',
                  recipient_id: '15551230000',
                  ...(errors ? { errors } : {}),
                },
              ],
            },
          },
        ],
      },
    ],
  }
  return {
    text: async () => JSON.stringify(body),
    headers: { get: () => 'sha256=stub' },
  } as unknown as Request
}

async function runStatusWebhook(
  status = 'delivered',
  errors?: Array<Record<string, unknown>>,
) {
  const response = await POST(statusRequest(status, errors))
  for (const callback of h.state.afterCallbacks) await callback()
  return response
}

async function runWebhook(message?: Record<string, unknown>) {
  const res = await POST(inboundRequest(message))
  // Drain the after() callback exactly as the runtime would.
  for (const cb of h.state.afterCallbacks) await cb()
  return res
}

beforeEach(() => {
  vi.clearAllMocks()
  h.state.messageUpsertResult = [{ id: 'msg-1' }]
  h.state.priorCustomerMsgCount = 0
  h.state.replyContextParent = null
  h.state.conversation = { id: 'conv-1', unread_count: 0, account_id: 'acc-1' }
  h.state.upsertCalls = []
  h.state.rpcCalls = []
  h.state.afterCallbacks = []
  h.state.automationStarted = 0
  h.state.automationCompleted = 0
  h.state.mirrorInboundMedia = true
  h.state.configId = undefined
  h.state.configRows = null
  h.state.storageUploads = []
  h.state.storageUploadError = null
  h.state.messageStatusUpdates = []
  h.state.recipientStatus = null
  h.state.recipientUpdates = []
  h.state.broadcastUpdates = []
  h.state.messageStatusLookup = {
    conversation_id: 'conv-1',
    conversations: { account_id: 'acc-1' },
  }
  h.state.existingContact = {
    id: 'contact-1',
    name: 'Ada',
    phone: '15551230000',
  }
  h.state.contactUpdates = []
  mockGetMediaUrl.mockResolvedValue({
    url: 'https://lookaside.fbsbx.com/whatsapp/abc',
    mimeType: 'image/jpeg',
    fileSize: 2048,
  })
  mockDownloadMedia.mockResolvedValue({
    buffer: Buffer.alloc(2048),
    contentType: 'image/jpeg',
  })
  h.dispatchInboundToFlows.mockResolvedValue({ consumed: false })
  h.backfillInboundCallIdentity.mockResolvedValue('no-row')
  h.backfillInboundCallSource.mockResolvedValue('no-payload')
  h.dispatchInboundToAiReply.mockResolvedValue(undefined)
  h.dispatchWebhookEvent.mockResolvedValue(undefined)
  h.handleAccountUpdateChange.mockResolvedValue(undefined)
  h.trySyncWabaNumbers.mockResolvedValue({
    status: 'unknown_waba',
    provisioned: [],
    refreshed: 0,
  })
  h.runAutomationsForTrigger.mockImplementation(() => {
    h.state.automationStarted++
    return new Promise<void>((resolve) => {
      setTimeout(() => {
        h.state.automationCompleted++
        resolve()
      }, 0)
    })
  })
})

describe('inbound webhook: idempotent insert (#367)', () => {
  it('a genuine first delivery persists once and fans out downstream', async () => {
    await runWebhook()

    // Inserted via upsert with the (conversation_id, message_id) conflict
    // target — not a bare insert.
    expect(h.state.upsertCalls).toHaveLength(1)
    expect(h.state.upsertCalls[0].options).toMatchObject({
      onConflict: 'conversation_id,message_id',
      ignoreDuplicates: true,
    })
    // Downstream side effects ran exactly once.
    expect(h.state.rpcCalls).toHaveLength(1)
    expect(h.dispatchInboundToFlows).toHaveBeenCalledTimes(1)
    expect(h.dispatchWebhookEvent).toHaveBeenCalledTimes(1)
  })

  it('a replayed delivery is a no-op: no unread bump, no fan-out', async () => {
    // Upsert hits the unique index and returns no row.
    h.state.messageUpsertResult = []

    await runWebhook()

    expect(h.state.upsertCalls).toHaveLength(1)
    // None of the downstream side effects fire on a replay.
    expect(h.state.rpcCalls).toHaveLength(0)
    expect(h.dispatchInboundToFlows).not.toHaveBeenCalled()
    expect(h.runAutomationsForTrigger).not.toHaveBeenCalled()
    expect(h.dispatchInboundToAiReply).not.toHaveBeenCalled()
    expect(h.dispatchWebhookEvent).not.toHaveBeenCalled()
  })
})

describe('inbound webhook: atomic unread bump (#369)', () => {
  it('increments unread through the DB-side RPC, not a read-modify-write', async () => {
    await runWebhook()

    expect(h.state.rpcCalls).toHaveLength(1)
    expect(h.state.rpcCalls[0]).toMatchObject({
      name: 'bump_conversation_on_inbound',
      args: { p_conversation_id: 'conv-1' },
    })
  })
})

describe('initiated-template webhook integration', () => {
  it.each([[131049, false], [131048, true], [130429, true]])('records failure %s and pauses only account errors', async (code, pauses) => {
    h.state.recipientStatus = { id: 'recipient-1', status: 'sent', broadcast_id: 'broadcast-1' }
    await runStatusWebhook('failed', [{ code, title: 'Meta delivery error' }])
    expect(h.state.recipientUpdates).toContainEqual(expect.objectContaining({ status: 'failed', error_code: code }))
    expect(h.state.broadcastUpdates.length > 0).toBe(pauses)
  })
  it.each(['sent', 'delivered', 'read'])(
    'locates the persisted wamid and applies a %s status update',
    async (status) => {
      const response = await runStatusWebhook(status)

      expect(response).toMatchObject({ init: { status: 200 } })
      expect(h.state.messageStatusUpdates).toContainEqual({ status })
      expect(h.dispatchWebhookEvent).toHaveBeenCalledWith(
        expect.anything(),
        'acc-1',
        'message.status_updated',
        {
          whatsapp_message_id: 'wamid.INITIATED',
          conversation_id: 'conv-1',
          status,
        },
      )
    },
  )

  it('persists only sanitized diagnostics from a failed status', async () => {
    const response = await runStatusWebhook('failed', [
      {
        code: 131026,
        title: 'Message undeliverable',
        message: 'Authorization: Bearer secret-token-value',
        error_data: {
          details:
            'Recipient +1 415 555 0123; see https://example.test/private',
        },
        href: 'https://example.test/raw-error',
        raw_payload_marker: 'must-not-be-retained',
      },
    ])

    expect(response).toMatchObject({ init: { status: 200 } })
    expect(h.state.messageStatusUpdates).toHaveLength(1)
    expect(h.state.messageStatusUpdates[0]).toMatchObject({
      status: 'failed',
      failure_code: 131026,
    })

    const persisted = JSON.stringify(h.state.messageStatusUpdates[0])
    expect(persisted).toContain('Message undeliverable')
    expect(persisted).toContain('[redacted]')
    expect(persisted).not.toContain('secret-token-value')
    expect(persisted).not.toContain('415 555 0123')
    expect(persisted).not.toContain('example.test')
    expect(persisted).not.toContain('must-not-be-retained')
  })

  it('keeps failed status handling compatible when Meta sends no errors', async () => {
    await runStatusWebhook('failed')

    expect(h.state.messageStatusUpdates).toEqual([{ status: 'failed' }])
  })

  it('joins a customer reply to the already-existing initiated conversation', async () => {
    h.state.conversation = {
      id: 'conv-initiated',
      unread_count: 0,
      account_id: 'acc-1',
    }

    await runWebhook()

    expect(h.state.upsertCalls[0].row).toMatchObject({
      conversation_id: 'conv-initiated',
      sender_type: 'customer',
      message_id: 'wamid.TEST1',
    })
  })
})

describe('inbound webhook: template quick-reply buttons (#478)', () => {
  // A customer tapping a QUICK_REPLY button on a broadcast template.
  // `context.id` points at the template message we sent — which the
  // broadcast path never wrote to `messages`, so the parent lookup
  // legitimately misses and the reply is stored unquoted.
  const templateButtonTap = {
    id: 'wamid.BTN1',
    from: '15551230000',
    timestamp: '1700000000',
    type: 'button',
    button: { text: 'Yes, interested', payload: 'YES_INTERESTED' },
    context: { id: 'wamid.BROADCAST1' },
  }

  it('stores the tap as an interactive reply, not an unsupported message', async () => {
    await runWebhook(templateButtonTap)

    expect(h.state.upsertCalls).toHaveLength(1)
    expect(h.state.upsertCalls[0].row).toMatchObject({
      content_type: 'interactive',
      content_text: 'Yes, interested',
      interactive_reply_id: 'YES_INTERESTED',
      reply_to_message_id: null,
    })
  })

  it('routes the tap to flows and fires the interactive_reply trigger', async () => {
    await runWebhook(templateButtonTap)

    expect(h.dispatchInboundToFlows).toHaveBeenCalledWith(
      expect.objectContaining({
        message: {
          kind: 'interactive_reply',
          reply_id: 'YES_INTERESTED',
          reply_title: 'Yes, interested',
          meta_message_id: 'wamid.BTN1',
        },
      }),
    )
    const triggers = h.runAutomationsForTrigger.mock.calls.map(
      (call) => (call[0] as { triggerType: string }).triggerType,
    )
    expect(triggers).toContain('interactive_reply')
    // The AI auto-reply must stay out of it — a button tap is not a
    // free-text question.
    expect(h.dispatchInboundToAiReply).not.toHaveBeenCalled()
  })

  it('falls back to the label when the template button carries no payload', async () => {
    await runWebhook({
      ...templateButtonTap,
      button: { text: 'Track my order' },
    })

    expect(h.state.upsertCalls[0].row).toMatchObject({
      content_type: 'interactive',
      content_text: 'Track my order',
      interactive_reply_id: 'Track my order',
    })
  })
})

describe('inbound webhook: inbound media is mirrored (#466)', () => {
  const IMAGE_MESSAGE = {
    id: 'wamid.IMG1',
    from: '15551230000',
    timestamp: '1700000000',
    type: 'image',
    image: { id: '1234567890123456', mime_type: 'image/jpeg', caption: 'hi' },
  }

  it('stores a durable bucket URL instead of the expiring proxy path', async () => {
    await runWebhook(IMAGE_MESSAGE)

    expect(h.state.storageUploads).toHaveLength(1)
    expect(h.state.storageUploads[0].bucket).toBe('chat-media')
    expect(h.state.storageUploads[0].path).toBe(
      'account-acc-1/inbound/1234567890123456-image-1700000000.jpg',
    )
    expect(h.state.upsertCalls[0].row).toMatchObject({
      media_url:
        'https://cdn.test/chat-media/account-acc-1/inbound/1234567890123456-image-1700000000.jpg',
      // Meta's MIME type used to be discarded outright (`void mediaType`).
      media_type: 'image/jpeg',
    })
  })

  it('falls back to the proxy URL when the upload is refused', async () => {
    h.state.storageUploadError = { message: 'mime type not supported' }

    await runWebhook(IMAGE_MESSAGE)

    // The message still lands, and it still lands with a usable URL —
    // the mirror failing must never cost us the message.
    expect(h.state.upsertCalls).toHaveLength(1)
    expect(h.state.upsertCalls[0].row).toMatchObject({
      media_url: '/api/whatsapp/media/1234567890123456',
      media_type: 'image/jpeg',
    })
  })

  it('falls back to the proxy URL when the download from Meta throws', async () => {
    mockDownloadMedia.mockRejectedValueOnce(new Error('Media download failed: 404'))

    await runWebhook(IMAGE_MESSAGE)

    expect(h.state.upsertCalls[0].row).toMatchObject({
      media_url: '/api/whatsapp/media/1234567890123456',
    })
  })

  it('skips media larger than the bucket accepts, without downloading it', async () => {
    mockGetMediaUrl.mockResolvedValue({
      url: 'https://lookaside.fbsbx.com/whatsapp/big',
      mimeType: 'application/pdf',
      fileSize: 40 * 1024 * 1024,
    })

    await runWebhook({
      id: 'wamid.DOC1',
      from: '15551230000',
      timestamp: '1700000000',
      type: 'document',
      document: {
        id: '999',
        mime_type: 'application/pdf',
        filename: 'huge.pdf',
      },
    })

    expect(mockDownloadMedia).not.toHaveBeenCalled()
    expect(h.state.storageUploads).toHaveLength(0)
    expect(h.state.upsertCalls[0].row).toMatchObject({
      media_url: '/api/whatsapp/media/999',
      media_type: 'application/pdf',
    })
  })

  it("names the object after a document's own filename", async () => {
    mockGetMediaUrl.mockResolvedValue({
      url: 'https://lookaside.fbsbx.com/whatsapp/doc',
      mimeType: 'application/pdf',
      fileSize: 4096,
    })
    mockDownloadMedia.mockResolvedValue({
      buffer: Buffer.alloc(4096),
      contentType: 'application/pdf',
    })

    await runWebhook({
      id: 'wamid.DOC2',
      from: '15551230000',
      timestamp: '1700000000',
      type: 'document',
      document: {
        id: '1234567890123456',
        mime_type: 'application/pdf',
        filename: 'invoice.pdf',
        caption: 'have a look',
      },
    })

    expect(h.state.storageUploads[0].path).toBe(
      'account-acc-1/inbound/1234567890123456-invoice.pdf',
    )
  })

  it('does not mirror when the account has opted out', async () => {
    h.state.mirrorInboundMedia = false

    await runWebhook(IMAGE_MESSAGE)

    expect(mockDownloadMedia).not.toHaveBeenCalled()
    expect(h.state.storageUploads).toHaveLength(0)
    expect(h.state.upsertCalls[0].row).toMatchObject({
      media_url: '/api/whatsapp/media/1234567890123456',
      // Still recorded — the MIME type costs nothing and makes the
      // download name right even for proxied media.
      media_type: 'image/jpeg',
    })
  })

  it('mirrors when the column is absent, e.g. a row read before migration 039', async () => {
    h.state.mirrorInboundMedia = undefined

    await runWebhook(IMAGE_MESSAGE)

    expect(h.state.storageUploads).toHaveLength(1)
  })

  it('leaves text messages alone', async () => {
    await runWebhook()

    expect(mockGetMediaUrl).not.toHaveBeenCalled()
    expect(h.state.storageUploads).toHaveLength(0)
    expect(h.state.upsertCalls[0].row).toMatchObject({ media_type: null })
  })
})

describe('inbound webhook: after() awaits automations (#368)', () => {
  it('every triggered automation settles before the after() callback resolves', async () => {
    await runWebhook()

    // first_inbound_message + new_message_received + keyword_match.
    expect(h.state.automationStarted).toBe(3)
    // If the dispatches were fire-and-forget, completed would still be 0
    // here — the callback would have resolved before the timers fired.
    expect(h.state.automationCompleted).toBe(3)
  })
})

describe('inbound webhook: account_update lifecycle field', () => {
  function accountUpdateRequest(value: Record<string, unknown>) {
    const body = {
      entry: [
        {
          id: 'partner-portfolio-1',
          changes: [{ field: 'account_update', value }],
        },
      ],
    }
    return {
      text: async () => JSON.stringify(body),
      headers: { get: () => 'sha256=stub' },
    } as unknown as Request
  }

  it('routes account_update changes to the lifecycle handler', async () => {
    const value = {
      event: 'PARTNER_ADDED',
      waba_info: { waba_id: 'waba-42', owner_business_id: 'biz-1' },
    }
    await POST(accountUpdateRequest(value))
    for (const cb of h.state.afterCallbacks) await cb()

    expect(h.handleAccountUpdateChange).toHaveBeenCalledWith(
      'partner-portfolio-1',
      value,
      expect.anything(),
    )
    // Lifecycle events never touch the messaging pipeline.
    expect(h.state.upsertCalls).toHaveLength(0)
    expect(h.dispatchInboundToFlows).not.toHaveBeenCalled()
  })
})

describe('inbound webhook: unknown-number auto-provisioning', () => {
  function unknownNumberRequest(entryId: string) {
    const body = {
      entry: [
        {
          id: entryId,
          changes: [
            {
              field: 'messages',
              value: {
                metadata: { phone_number_id: 'pn-brand-new' },
                contacts: [{ wa_id: '15551230000', profile: { name: 'Ada' } }],
                messages: [TEXT_MESSAGE],
              },
            },
          ],
        },
      ],
    }
    return {
      text: async () => JSON.stringify(body),
      headers: { get: () => 'sha256=stub' },
    } as unknown as Request
  }

  it('syncs the WABA once when the first event arrives for an unknown number', async () => {
    h.state.configRows = [] // no config row for pn-brand-new
    h.trySyncWabaNumbers.mockResolvedValue({
      status: 'synced',
      provisioned: [{ phone_number_id: 'pn-brand-new' }],
      refreshed: 0,
    })

    await POST(unknownNumberRequest('waba-9'))
    for (const cb of h.state.afterCallbacks) await cb()

    expect(h.trySyncWabaNumbers).toHaveBeenCalledTimes(1)
    expect(h.trySyncWabaNumbers).toHaveBeenCalledWith(
      expect.anything(),
      'waba-9',
    )
    // The retry still finds no config (mock is static) → event dropped,
    // but the sync already ran — that's the provisioning side effect.
    expect(h.state.upsertCalls).toHaveLength(0)
  })

  it('does not sync when the number is already known', async () => {
    await runWebhook()
    expect(h.trySyncWabaNumbers).not.toHaveBeenCalled()
  })
})

describe('inbound webhook: contact entry without profile', () => {
  // Production crash (2026-12-19): Meta delivered a message whose contacts
  // entry had user_id/parent_user_id but no `profile` object. The contact
  // fallback only fired when the whole entry was absent, so
  // `contact.profile.name` threw "Cannot read properties of undefined
  // (reading 'name')" before anything was persisted — the message was lost.
  function profilelessContactRequest() {
    const body = {
      entry: [
        {
          changes: [
            {
              field: 'messages',
              value: {
                metadata: { phone_number_id: 'pn-1' },
                contacts: [
                  { wa_id: '15551230000', user_id: 'BSUID-1', parent_user_id: 'BSUID-0' },
                ],
                messages: [TEXT_MESSAGE],
              },
            },
          ],
        },
      ],
    }
    return {
      text: async () => JSON.stringify(body),
      headers: { get: () => 'sha256=stub' },
    } as unknown as Request
  }

  it('persists the message instead of crashing on contact.profile.name', async () => {
    await POST(profilelessContactRequest())
    for (const cb of h.state.afterCallbacks) await cb()

    expect(h.state.upsertCalls).toHaveLength(1)
  })
})

describe('inbound webhook: profile name sync with optional manual name', () => {
  function namedContactRequest(profileName: string) {
    const body = {
      entry: [
        {
          changes: [
            {
              field: 'messages',
              value: {
                metadata: { phone_number_id: 'pn-1' },
                contacts: [{ wa_id: '15551230000', profile: { name: profileName } }],
                messages: [TEXT_MESSAGE],
              },
            },
          ],
        },
      ],
    }
    return {
      text: async () => JSON.stringify(body),
      headers: { get: () => 'sha256=stub' },
    } as unknown as Request
  }

  it('keeps the optional name in brackets when the profile name syncs', async () => {
    h.state.existingContact = {
      id: 'contact-1',
      name: 'Rahul',
      phone: '15551230000',
      manual_name: 'Rahul',
    }
    await POST(namedContactRequest('Rahul Sharma'))
    for (const cb of h.state.afterCallbacks) await cb()

    expect(h.state.contactUpdates).toEqual([
      expect.objectContaining({ name: 'Rahul Sharma (Rahul)' }),
    ])
  })

  it('does not rewrite the name when it already matches the composed value', async () => {
    h.state.existingContact = {
      id: 'contact-1',
      name: 'Rahul Sharma (Rahul)',
      phone: '15551230000',
      manual_name: 'Rahul',
    }
    await POST(namedContactRequest('Rahul Sharma'))
    for (const cb of h.state.afterCallbacks) await cb()

    expect(h.state.contactUpdates).toEqual([])
  })

  it('replaces the name with the profile name when there is no manual name', async () => {
    h.state.existingContact = {
      id: 'contact-1',
      name: 'Old Name',
      phone: '15551230000',
      manual_name: null,
    }
    await POST(namedContactRequest('Rahul Sharma'))
    for (const cb of h.state.afterCallbacks) await cb()

    expect(h.state.contactUpdates).toEqual([
      expect.objectContaining({ name: 'Rahul Sharma' }),
    ])
  })
})

describe('calling webhook events', () => {
  function callsRequest(call: Record<string, unknown>) {
    const body = {
      entry: [
        {
          changes: [
            {
              field: 'calls',
              value: {
                metadata: { phone_number_id: 'pn-1' },
                calls: [call],
              },
            },
          ],
        },
      ],
    }
    return {
      text: async () => JSON.stringify(body),
      headers: { get: () => 'sha256=stub' },
    } as unknown as Request
  }

  it('runs identity + source backfills for USER_INITIATED call events', async () => {
    const res = await POST(
      callsRequest({
        id: 'wacid.CALL1',
        from: '919876543210',
        to: '917428222333',
        event: 'connect',
        timestamp: '1700000000',
        direction: 'USER_INITIATED',
        deeplink_payload: 'sales',
      })
    )
    for (const callback of h.state.afterCallbacks) await callback()
    expect(res).toBeTruthy()
    expect(h.backfillInboundCallIdentity).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ account_id: 'acc-1' }),
      expect.objectContaining({ from: '919876543210', deeplink_payload: 'sales' })
    )
    expect(h.backfillInboundCallSource).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ account_id: 'acc-1' }),
      expect.objectContaining({ deeplink_payload: 'sales' })
    )
  })

  it('skips BUSINESS_INITIATED call events entirely', async () => {
    await POST(
      callsRequest({
        id: 'wacid.CALL2',
        from: '917428222333',
        to: '919876543210',
        event: 'connect',
        timestamp: '1700000000',
        direction: 'BUSINESS_INITIATED',
      })
    )
    for (const callback of h.state.afterCallbacks) await callback()
    expect(h.backfillInboundCallIdentity).not.toHaveBeenCalled()
    expect(h.backfillInboundCallSource).not.toHaveBeenCalled()
  })
})
