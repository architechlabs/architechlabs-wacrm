import { NextResponse, after } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { decrypt, encrypt, isLegacyFormat } from '@/lib/whatsapp/encryption'
import { shouldPauseBroadcast } from '@/lib/whatsapp/delivery-errors'
import { getMediaUrl, downloadMedia } from '@/lib/whatsapp/meta-api'
import { mirrorInboundMedia } from '@/lib/whatsapp/mirror-inbound-media'
import { normalizePhone } from '@/lib/whatsapp/phone-utils'
import { findExistingContact, isUniqueViolation } from '@/lib/contacts/dedupe'
import { composeSyncedContactName } from '@/lib/contacts/name-sync'
import { reopenClosedConversation } from '@/lib/conversations/reopen'
import { resolveAndApplyInboundStickyRoute } from '@/lib/whatsapp/sticky-routing'
import { verifyMetaWebhookSignature } from '@/lib/whatsapp/webhook-signature'
import { runAutomationsForTrigger } from '@/lib/automations/engine'
import { dispatchInboundToFlows } from '@/lib/flows/engine'
import { dispatchInboundToAiReply } from '@/lib/ai/auto-reply'
import { dispatchWebhookEvent } from '@/lib/webhooks/deliver'
import {
  handleTemplateWebhookChange,
  isTemplateWebhookField,
} from '@/lib/whatsapp/template-webhook'
import {
  ensureGroupAndConversation,
  handleGroupWebhookChange,
  isGroupWebhookField,
} from '@/lib/whatsapp/group-webhook'
import { handleAccountUpdateChange } from '@/lib/whatsapp/account-update-webhook'
import {
  backfillInboundCallIdentity,
  backfillInboundCallSource,
  parseMetaCallEvents,
} from '@/lib/whatsapp/inbound-call-identity'
import { trySyncWabaNumbers } from '@/lib/whatsapp/waba-number-sync'
import {
  extractFailureDetails,
  type MetaStatusError,
} from '@/lib/whatsapp/status-failure'
import {
  UNSUPPORTED_MESSAGE_LABEL,
  dedupeIncomingMessages,
  echoCustomerWaId,
  historyDirection,
  historyThreads,
  stateSyncContacts,
} from '@/lib/whatsapp/coexistence'

// The `after()` callback in POST runs within this route's max duration.
// Inbound processing can fan out to per-media Meta verification calls, so
// give it headroom beyond the platform default (Vercel clamps this to the
// plan's ceiling). Tune as needed.
export const maxDuration = 60

// Lazy-initialized to avoid build-time crash when env vars are missing
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _adminClient: any = null
function supabaseAdmin() {
  if (!_adminClient) {
    _adminClient = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    )
  }
  return _adminClient
}

interface WhatsAppMessage {
  id: string
  from: string
  /** Present on inbound WhatsApp Group messages (Meta Groups API). */
  group_id?: string
  timestamp: string
  type: string
  text?: { body: string }
  image?: { id: string; mime_type: string; caption?: string }
  video?: { id: string; mime_type: string; caption?: string }
  document?: { id: string; mime_type: string; filename?: string; caption?: string }
  audio?: { id: string; mime_type: string }
  sticker?: { id: string; mime_type: string }
  location?: { latitude: number; longitude: number; name?: string; address?: string }
  reaction?: { message_id: string; emoji: string }
  /**
   * Set when the customer taps a button or list row on an interactive
   * message we sent. `button_reply.id` / `list_reply.id` is whatever id
   * we put on the button/row when sending — the Flows engine uses this
   * to advance the per-contact run.
   */
  interactive?: {
    type: 'button_reply' | 'list_reply'
    button_reply?: { id: string; title: string }
    list_reply?: { id: string; title: string; description?: string }
  }
  /**
   * Set when the customer taps a QUICK_REPLY button on a *template*
   * message — a broadcast, or any template send. Meta uses a different
   * envelope from `interactive` above: `type: 'button'`, the label in
   * `button.text`, and the payload configured on the template's button
   * in `button.payload` (Meta's own template editor doesn't ask for a
   * payload and mirrors the label into it).
   */
  button?: { text?: string; payload?: string }
  /** Present when the customer swipe-replies to one of our messages. */
  context?: { id: string }
}

interface WhatsAppWebhookEntry {
  id: string
  changes: Array<{
    value: {
      messaging_product: string
      metadata: {
        display_phone_number: string
        phone_number_id: string
      }
      contacts?: Array<{
        profile: { name: string }
        wa_id: string
      }>
      messages?: WhatsAppMessage[]
      statuses?: Array<{
        id: string
        status: string
        timestamp: string
        recipient_id: string
        errors?: MetaStatusError[]
      }>
    }
    field: string
  }>
}

// GET - Webhook verification
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url)
    const mode = searchParams.get('hub.mode')
    const challenge = searchParams.get('hub.challenge')
    const verifyToken = searchParams.get('hub.verify_token')

    if (mode !== 'subscribe' || !challenge || !verifyToken) {
      return NextResponse.json(
        { error: 'Missing verification parameters' },
        { status: 400 }
      )
    }

    // A tech-provider app has one verify token for every onboarded number.
    if (
      process.env.META_WEBHOOK_VERIFY_TOKEN &&
      verifyToken === process.env.META_WEBHOOK_VERIFY_TOKEN
    ) {
      return new Response(challenge, {
        status: 200,
        headers: { 'Content-Type': 'text/plain' },
      })
    }

    // Fetch all whatsapp configs to check verify tokens
    const { data: configs, error: configError } = await supabaseAdmin()
      .from('whatsapp_config')
      .select('id, verify_token')

    if (configError || !configs) {
      console.error('Error fetching configs for verification:', configError)
      return NextResponse.json(
        { error: 'Verification failed' },
        { status: 403 }
      )
    }

    // Check if any config's verify_token matches. Also collect the
    // matching row so we can opportunistically upgrade its token to
    // GCM if it was still in the legacy CBC format.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let matchedConfig: any = null
    for (const config of configs) {
      if (!config.verify_token) continue
      try {
        if (decrypt(config.verify_token) === verifyToken) {
          matchedConfig = config
          break
        }
      } catch {
        // Malformed / wrong-key token row — skip it and keep checking.
      }
    }

    if (matchedConfig) {
      // Fire-and-forget GCM upgrade. Safe to run on every subscribe
      // since it's a no-op once the column is already GCM.
      if (isLegacyFormat(matchedConfig.verify_token)) {
        void supabaseAdmin()
          .from('whatsapp_config')
          .update({ verify_token: encrypt(verifyToken) })
          .eq('id', matchedConfig.id)
          .then(({ error }: { error: unknown }) => {
            if (error) {
              console.warn(
                '[webhook] verify_token GCM upgrade failed:',
                (error as { message?: string })?.message ?? error,
              )
            }
          })
      }
      // Return challenge as plain text
      return new Response(challenge, {
        status: 200,
        headers: { 'Content-Type': 'text/plain' },
      })
    }

    return NextResponse.json(
      { error: 'Verification token mismatch' },
      { status: 403 }
    )
  } catch (error) {
    console.error('Error in webhook GET verification:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}

// POST - Receive messages
export async function POST(request: Request) {
  // Read raw body first so we can HMAC-verify the exact bytes Meta
  // signed. request.json() would re-encode and break the signature.
  const rawBody = await request.text()
  const signature = request.headers.get('x-hub-signature-256')

  if (!verifyMetaWebhookSignature(rawBody, signature)) {
    // 401 (not 200) — we want Meta's delivery dashboard to show failures
    // loudly if a misconfiguration causes signatures to stop matching,
    // rather than silently eating events.
    console.warn('[webhook] rejected request with invalid signature')
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
  }

  let body: { entry?: WhatsAppWebhookEntry[] }
  try {
    body = JSON.parse(rawBody)
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  // Process AFTER the response so we ack Meta within their ~20s timeout
  // (a slow ack triggers Meta retries + duplicate inserts), while still
  // guaranteeing the work runs to completion.
  //
  // This MUST use `after()` rather than a detached `processWebhook(body)`
  // promise: on serverless platforms (we run on Vercel) the function can
  // be frozen or terminated the moment the response is sent, so a floating
  // promise's DB writes are not guaranteed to finish. That dropped a
  // non-deterministic *subset* of inbound messages — contacts/conversations
  // were created but the message insert never landed, leaving conversations
  // that show in the inbox with an empty thread, and no logs to explain it
  // (see issue #301). `after()` hands the callback to the runtime, which
  // keeps the function alive until it resolves (within the route's
  // maxDuration).
  after(async () => {
    try {
      await processWebhook(body)
    } catch (error) {
      console.error('Error processing webhook:', error)
    }
  })

  return NextResponse.json({ status: 'received' }, { status: 200 })
}

async function loadConfigByPhoneNumberId(phoneNumberId: string) {
  const { data: configRows, error: configError } = await supabaseAdmin()
    .from('whatsapp_config')
    .select('*')
    .eq('phone_number_id', phoneNumberId)

  if (configError) {
    console.error(
      'Error fetching whatsapp_config for phone_number_id:',
      phoneNumberId,
      configError
    )
    return null
  }

  if (!configRows || configRows.length === 0) {
    console.error('No config found for phone_number_id:', phoneNumberId)
    return null
  }

  if (configRows.length > 1) {
    console.error(
      `Multiple configs (${configRows.length}) found for phone_number_id:`,
      phoneNumberId,
      '— event dropped. Resolve duplicates so each number maps to a single account.',
    )
    return null
  }

  return configRows[0]
}

async function existingMessageIds(conversationId: string, ids: string[]) {
  if (ids.length === 0) return new Set<string>()
  const { data } = await supabaseAdmin()
    .from('messages')
    .select('message_id')
    .eq('conversation_id', conversationId)
    .in('message_id', ids)
  const known = new Set<string>()
  for (const row of (data ?? []) as Array<{ message_id?: string | null }>) {
    if (row.message_id) known.add(row.message_id)
  }
  return known
}

async function handleCoexistenceChange(
  field: string,
  value: Record<string, unknown>,
  config: {
    id: string
    account_id: string
    user_id: string
    access_token: string
    mirror_inbound_media?: boolean
  },
) {
  const accessToken = decrypt(config.access_token)
  if (field === 'smb_app_state_sync') {
    for (const contact of stateSyncContacts(value as never)) {
      if (contact.action === 'remove') continue
      await findOrCreateContact(
        config.account_id,
        config.user_id,
        contact.phone,
        contact.name,
        config.id,
      )
    }
    return
  }

  if (field === 'smb_message_echoes') {
    const echoes = dedupeIncomingMessages(
      ((value.message_echoes as Array<WhatsAppMessage & { to?: string }>) ?? []),
      [],
    )
    for (const echo of echoes) {
      const customer = echoCustomerWaId(echo)
      if (!customer || !echo.id) continue
      await storeLineMessage({
        config,
        accessToken,
        customerPhone: customer,
        customerName: customer,
        messageId: echo.id,
        timestamp: echo.timestamp,
        type: echo.type || 'text',
        text: echo.text?.body ?? null,
        rawMessage: echo,
        direction: 'outbound',
      })
    }
    return
  }

  if (field === 'history') {
    for (const thread of historyThreads(value as never)) {
      const fresh = dedupeIncomingMessages(thread.messages, [])
      for (const message of fresh) {
        await storeLineMessage({
          config,
          accessToken,
          customerPhone: thread.id,
          customerName: thread.id,
          messageId: message.id,
          timestamp: message.timestamp,
          type: message.type || 'text',
          text: message.text?.body ?? null,
          rawMessage: message as WhatsAppMessage,
          direction: historyDirection(message.from, thread.id),
        })
      }
    }
  }
}

async function storeLineMessage(args: {
  config: { id: string; account_id: string; user_id: string; mirror_inbound_media?: boolean }
  accessToken: string
  customerPhone: string
  customerName: string
  messageId: string
  timestamp?: string
  type: string
  text: string | null
  rawMessage?: WhatsAppMessage
  direction: 'inbound' | 'outbound'
}) {
  const contactOutcome = await findOrCreateContact(
    args.config.account_id,
    args.config.user_id,
    args.customerPhone,
    args.customerName,
    args.config.id,
  )
  if (!contactOutcome) return
  const convResult = await findOrCreateConversation(
    args.config.account_id,
    args.config.user_id,
    contactOutcome.contact.id,
    args.config.id,
  )
  if (!convResult) return

  const known = await existingMessageIds(convResult.conversation.id, [args.messageId])
  const [fresh] = dedupeIncomingMessages([{ id: args.messageId }], known)
  if (!fresh) return

  const allowed = new Set([
    'text', 'image', 'document', 'audio', 'video',
    'location', 'template', 'interactive', 'unsupported',
  ])
  const contentType = args.type === 'sticker'
    ? 'image'
    : args.type === 'button'
      ? 'interactive'
      : allowed.has(args.type)
        ? args.type
        : 'unsupported'
  const parsed = args.rawMessage ? await parseMessageContent(args.rawMessage, args.accessToken, args.config.mirror_inbound_media ? { accountId: args.config.account_id } : null) : null
  const contentText = contentType === 'unsupported'
    ? UNSUPPORTED_MESSAGE_LABEL
    : parsed?.contentText ?? args.text
  const eventTime = Number(args.timestamp) * 1000
  const createdAt = Number.isFinite(eventTime) && eventTime > 0
    ? new Date(eventTime).toISOString() : new Date().toISOString()

  const { error } = await supabaseAdmin()
    .from('messages')
    .upsert(
      {
        conversation_id: convResult.conversation.id,
        sender_type: args.direction === 'inbound' ? 'customer' : 'agent',
        content_type: contentType,
        content_text: contentText,
        media_url: parsed?.mediaUrl ?? null,
        media_type: parsed?.mediaType ?? null,
        message_id: args.messageId,
        status: 'delivered',
        created_at: createdAt,
      },
      { onConflict: 'conversation_id,message_id', ignoreDuplicates: true },
    )
  if (error) {
    console.error('[webhook] coexistence message insert failed:', error.message)
    return
  }

  await supabaseAdmin()
    .from('conversations')
    .update({
      last_message_text: contentText || `[${args.type}]`,
      last_message_at: createdAt,
      updated_at: new Date().toISOString(),
    })
    .eq('id', convResult.conversation.id)
    .or(`last_message_at.is.null,last_message_at.lte.${createdAt}`)
}

/**
 * Resolve the config for a webhook change's phone_number_id. When Meta
 * delivers events for a number we don't know yet — e.g. a line added to
 * a subscribed WABA straight in WhatsApp Manager — the first event
 * triggers `syncWabaNumbers` against the WABA (`entry.id` for per-WABA
 * fields) and retries the lookup once. `syncedWabas` dedupes attempts
 * within one webhook payload.
 */
async function resolveConfigForPhone(
  entryId: string,
  phoneNumberId: string | undefined,
  syncedWabas: Set<string>,
) {
  if (!phoneNumberId) return null
  const config = await loadConfigByPhoneNumberId(phoneNumberId)
  if (config || !entryId || syncedWabas.has(entryId)) return config

  syncedWabas.add(entryId)
  const result = await trySyncWabaNumbers(supabaseAdmin(), entryId)
  if (result.status !== 'synced' || result.provisioned.length === 0) {
    return null
  }
  console.info(
    `[webhook] auto-provisioned ${result.provisioned.length} number(s) on WABA ${entryId}`,
  )
  return loadConfigByPhoneNumberId(phoneNumberId)
}

async function processWebhook(body: { entry?: WhatsAppWebhookEntry[] }) {
  if (!body.entry) return

  // WABAs already synced during this payload — prevents N changes on
  // the same unknown WABA from firing N Graph API list calls.
  const syncedWabas = new Set<string>()

  for (const entry of body.entry) {
    for (const change of entry.changes) {
      // WABA lifecycle events (partner added/removed, phone number
      // added/removed) — different value shape, dedicated handler.
      if (change.field === 'account_update') {
        await handleAccountUpdateChange(
          entry.id,
          change.value,
          supabaseAdmin(),
        )
        continue
      }

      // Template-lifecycle events (status / quality / components
      // updates from Meta) come in on a different change.field and
      // have a different value shape — route them through the
      // dedicated handler. Skip the messaging branches below so we
      // don't try to read message-shaped fields off a template event.
      if (isTemplateWebhookField(change.field)) {
        await handleTemplateWebhookChange(
          { field: change.field, value: change.value as unknown },
          supabaseAdmin(),
        )
        continue
      }

      if (isGroupWebhookField(change.field)) {
        const phoneNumberId = change.value?.metadata?.phone_number_id
        const config = await resolveConfigForPhone(
          entry.id,
          phoneNumberId,
          syncedWabas,
        )
        if (!config) continue
        await handleGroupWebhookChange(
          supabaseAdmin(),
          change.field,
          change.value as unknown as Record<string, unknown>,
          config,
        )
        continue
      }

      // Calling events (connect/terminate). Inbound rows are born with
      // from_number='Unknown' because Simson's media socket carries no
      // caller identity — these events are the one channel that does, so
      // each USER_INITIATED event backfills the matching unidentified
      // row (time-correlated; see inbound-call-identity.ts).
      if (change.field === 'calls') {
        const phoneNumberId = change.value?.metadata?.phone_number_id
        const config = await resolveConfigForPhone(
          entry.id,
          phoneNumberId,
          syncedWabas,
        )
        if (!config) continue
        for (const call of parseMetaCallEvents(change.value)) {
          // BUSINESS_INITIATED events are skipped — though harmless (their
          // rows already carry a real from_number, so the Unknown-guard
          // would no-op anyway). Direction is matched loosely because the
          // exact casing Meta sends is only documented by example.
          if (
            call.direction &&
            call.direction.toUpperCase() !== 'USER_INITIATED'
          ) {
            continue
          }
          const result = await backfillInboundCallIdentity(
            supabaseAdmin(),
            config,
            call,
          )
          if (result !== 'no-caller') {
            console.info(`[webhook] inbound call identity backfill: ${result}`)
          }
          // Deep-link source (`biz_payload` → `deeplink_payload`) rides the
          // same events but keeps its own idempotency guard — the first
          // payload-carrying event wins regardless of identity ordering.
          const sourceResult = await backfillInboundCallSource(
            supabaseAdmin(),
            config,
            call,
          )
          if (sourceResult !== 'no-payload') {
            console.info(`[webhook] inbound call source backfill: ${sourceResult}`)
          }
        }
        continue
      }

      const value = change.value
      const coexistenceField =
        change.field === 'smb_message_echoes' ||
        change.field === 'smb_app_state_sync' ||
        change.field === 'history'
      if (coexistenceField) {
        const phoneNumberId = value?.metadata?.phone_number_id
        const config = await resolveConfigForPhone(
          entry.id,
          phoneNumberId,
          syncedWabas,
        )
        if (!config) continue
        await handleCoexistenceChange(change.field, value as unknown as Record<string, unknown>, config)
        continue
      }

      // Resolve the owning config once — statuses and messages share
      // `metadata.phone_number_id`. A miss here also gives a brand-new
      // number its first chance to auto-provision before we drop the
      // event (covers deployments where account_update isn't subscribed).
      const phoneNumberId = value?.metadata?.phone_number_id
      const config = await resolveConfigForPhone(
        entry.id,
        phoneNumberId,
        syncedWabas,
      )

      // Handle status updates
      if (value.statuses) {
        for (const status of value.statuses) {
          await handleStatusUpdate(status)
        }
      }

      // Handle incoming messages
      if (!value.messages || !config) continue

      const decryptedAccessToken = decrypt(config.access_token)

      for (let i = 0; i < value.messages.length; i++) {
        const message = value.messages[i]
        // Meta can send contact entries without `profile` (newer payloads
        // carry user_id/parent_user_id instead), so a truthy entry alone
        // is not enough — normalize profile.name with the phone fallback
        // or `contact.profile.name` downstream throws and loses the
        // message (production crash, 2026-12-19).
        const rawContact = value.contacts?.[i] || value.contacts?.[0]
        const contact = {
          ...(rawContact ?? {}),
          wa_id: rawContact?.wa_id || message.from,
          profile: {
            ...rawContact?.profile,
            name: rawContact?.profile?.name || message.from,
          },
        }

        if (message.group_id) {
          await processGroupMessage(
            message,
            contact,
            config,
            decryptedAccessToken,
          )
          continue
        }

        if (!value.contacts) continue

        await processMessage(
          message,
          contact,
          // Tenancy — drives every contact / conversation lookup
          // and the engines' active-row dispatch.
          config.account_id,
          // Audit / sender-of-record — used as the user_id on row
          // inserts that need it for NOT NULL FK compliance. Always
          // the admin who saved the WhatsApp config.
          config.user_id,
          decryptedAccessToken,
          // Default ON: the column is NOT NULL DEFAULT TRUE, but a row
          // read before migration 039 lands would have it undefined,
          // and losing attachments is the failure mode worth avoiding.
          config.mirror_inbound_media !== false,
          config.id,
        )
      }
    }
  }
}

async function processGroupMessage(
  message: WhatsAppMessage,
  contact: { profile?: { name?: string }; wa_id?: string },
  config: {
    id: string
    account_id: string
    user_id: string
    mirror_inbound_media?: boolean
  },
  accessToken: string,
) {
  if (!message.group_id) return

  const admin = supabaseAdmin()
  const ensured = await ensureGroupAndConversation(
    admin,
    { id: config.id, account_id: config.account_id, user_id: config.user_id },
    message.group_id,
  )
  if (!ensured) return

  const { conversationId, groupId } = ensured

  // Dedupe by Meta message_id
  if (message.id) {
    const known = await existingMessageIds(conversationId, [message.id])
    if (known.has(message.id)) return
  }

  const senderWaId = message.from
  const senderName = contact?.profile?.name || senderWaId

  // Keep participant record up to date with sender display name
  if (senderWaId) {
    void admin.from('whatsapp_group_participants').upsert(
      {
        group_id: groupId,
        account_id: config.account_id,
        wa_id: senderWaId,
        display_name: senderName,
        role: 'member',
      },
      { onConflict: 'group_id,wa_id' },
    )
  }

  let contentType = message.type || 'text'
  let contentText: string | null = null
  let mediaUrl: string | null = null
  let mediaType: string | null = null

  if (message.type === 'text') {
    contentText = message.text?.body ?? null
  } else if (message.type === 'image' && message.image) {
    contentText = message.image.caption ?? null
    mediaUrl = message.image.id
    mediaType = message.image.mime_type
  } else if (message.type === 'video' && message.video) {
    contentText = message.video.caption ?? null
    mediaUrl = message.video.id
    mediaType = message.video.mime_type
  } else if (message.type === 'document' && message.document) {
    contentText = message.document.caption ?? message.document.filename ?? null
    mediaUrl = message.document.id
    mediaType = message.document.mime_type
  } else if (message.type === 'audio' && message.audio) {
    mediaUrl = message.audio.id
    mediaType = message.audio.mime_type
  } else if (message.type === 'sticker' && message.sticker) {
    mediaUrl = message.sticker.id
    mediaType = message.sticker.mime_type
  } else if (message.type === 'location' && message.location) {
    contentText =
      message.location.name ||
      message.location.address ||
      `${message.location.latitude}, ${message.location.longitude}`
  } else {
    contentType = 'unsupported'
    contentText = UNSUPPORTED_MESSAGE_LABEL
  }

  if (mediaUrl && config.mirror_inbound_media !== false) {
    try {
      const mediaInfo = await getMediaUrl({ mediaId: mediaUrl, accessToken })
      if (mediaInfo?.url) {
        const mirroredUrl = await mirrorInboundMedia({
          storage: admin.storage,
          accountId: config.account_id,
          mediaId: mediaUrl,
          downloadUrl: mediaInfo.url,
          accessToken,
          mimeType: mediaType ?? undefined,
        })
        if (mirroredUrl) {
          mediaUrl = mirroredUrl
        }
      }
    } catch (err) {
      console.warn('[webhook] group inbound media mirror failed:', err)
    }
  }

  const createdAt = message.timestamp
    ? new Date(Number(message.timestamp) * 1000).toISOString()
    : new Date().toISOString()

  const { error: insertErr } = await admin.from('messages').insert({
    conversation_id: conversationId,
    sender_type: 'customer',
    sender_wa_id: senderWaId,
    sender_name: senderName,
    content_type: contentType,
    content_text: contentText,
    media_url: mediaUrl,
    media_type: mediaType,
    message_id: message.id,
    status: 'delivered',
    created_at: createdAt,
  })

  if (insertErr) {
    console.error('[webhook] failed to insert group message:', insertErr)
    return
  }

  const preview = `${senderName}: ${contentText || `[${contentType}]`}`
  const { data: convRow } = await admin
    .from('conversations')
    .select('unread_count, status')
    .eq('id', conversationId)
    .maybeSingle()

  await admin
    .from('conversations')
    .update({
      last_message_text: preview.slice(0, 200),
      last_message_at: createdAt,
      unread_count: ((convRow?.unread_count as number | undefined) ?? 0) + 1,
      status: convRow?.status === 'closed' ? 'open' : (convRow?.status ?? 'open'),
      updated_at: new Date().toISOString(),
    })
    .eq('id', conversationId)
}

// The happy-path status ladder — pending → sent → delivered → read →
// replied. Webhook replays must never regress a recipient back down
// this ladder.
//
// `failed` is NOT on this ladder. It's a terminal side branch that is
// only valid from the early states (pending / sent) — once Meta has
// delivered or the user has read or replied, a later "failed" status
// event is a bug in Meta's pipeline or a spoof attempt and must be
// ignored.
const RECIPIENT_STATUS_LADDER = [
  'pending',
  'sent',
  'delivered',
  'read',
  'replied',
] as const

function ladderLevel(s: string): number {
  const idx = (RECIPIENT_STATUS_LADDER as readonly string[]).indexOf(s)
  return idx < 0 ? -1 : idx
}

/**
 * Can a recipient transition from `current` to `incoming`?
 *   - Along the ladder, only forward moves are allowed.
 *   - `failed` is accepted only from `pending` or `sent`; it's refused
 *     once the recipient has reached any of the success states.
 */
function isValidStatusTransition(current: string, incoming: string): boolean {
  if (incoming === 'failed') {
    return current === 'pending' || current === 'sent'
  }
  if (current === 'failed') {
    return false // failed is terminal
  }
  const ci = ladderLevel(current)
  const ii = ladderLevel(incoming)
  if (ii < 0) return false // unknown incoming status
  if (ci < 0) return true // unknown current — accept anything on the ladder
  return ii > ci
}

async function handleStatusUpdate(status: {
  id: string
  status: string
  timestamp: string
  recipient_id: string
  errors?: MetaStatusError[]
}) {
  // 1) Mirror onto messages (legacy behavior) — Meta's status values
  //    already match the CHECK constraint on messages.status. No
  //    `.select()`: message_id is NOT unique (migration 009 — Meta ids
  //    repeat across numbers), so this updates 0..N rows and must not
  //    assume a single row.
  const messageUpdate: Record<string, unknown> = { status: status.status }
  if (status.status === 'failed') {
    const failure = extractFailureDetails(status.errors)
    if (failure) {
      messageUpdate.failure_code = failure.failureCode
      messageUpdate.failure_reason = failure.failureReason
    }
  }

  const { error: msgErr } = await supabaseAdmin()
    .from('messages')
    .update(messageUpdate)
    .eq('message_id', status.id)

  if (msgErr) {
    console.error('Error updating message status:', msgErr)
  }

  // Webhook fan-out for this status change happens at the END of this
  // handler (after the broadcast mirror below), so a slow subscriber
  // endpoint can't delay the broadcast_recipients update.

  // 2) Mirror onto broadcast_recipients via whatsapp_message_id
  //    (added in migration 003). The aggregate trigger on
  //    broadcast_recipients re-derives the parent broadcast's
  //    sent/delivered/read/failed counts automatically.
  const tsIso = new Date(parseInt(status.timestamp) * 1000).toISOString()

  const { data: recipient, error: recFetchErr } = await supabaseAdmin()
    .from('broadcast_recipients')
    .select('id, status, broadcast_id')
    .eq('whatsapp_message_id', status.id)
    .maybeSingle()

  if (recFetchErr) {
    console.error('Error fetching broadcast recipient:', recFetchErr)
  } else if (
    recipient &&
    // Guard transitions — forward-only on the success ladder, and
    // `failed` only from pre-delivered states.
    isValidStatusTransition(recipient.status, status.status)
  ) {
    const update: Record<string, unknown> = { status: status.status }
    if (status.status === 'failed') {
      const failure = extractFailureDetails(status.errors)
      if (failure) {
        update.error_code = failure.failureCode
        update.error_message = failure.failureReason
      }
    }
    if (status.status === 'sent' && !('sent_at' in update)) update.sent_at = tsIso
    if (status.status === 'delivered') update.delivered_at = tsIso
    if (status.status === 'read') update.read_at = tsIso

    const { error: recUpdateErr } = await supabaseAdmin()
      .from('broadcast_recipients')
      .update(update)
      .eq('id', recipient.id)

    if (recUpdateErr) {
      console.error('Error updating broadcast recipient status:', recUpdateErr)
    }
    if (status.status === 'failed' && recipient.broadcast_id) {
      const code = extractFailureDetails(status.errors)?.failureCode
      if (shouldPauseBroadcast(code)) {
        await supabaseAdmin().from('broadcasts')
          .update({ delivery_paused_at: new Date().toISOString(), delivery_pause_reason: `Meta error ${code}` })
          .eq('id', recipient.broadcast_id)
      }
    }
  }

  // 3) Webhook fan-out for messages we store (inbox / API sends).
  //    Runs last so a slow subscriber can't delay the mirrors above.
  //    Bounded to one row (message_id isn't unique) purely to resolve
  //    the owning account for delivery.
  const { data: msgRow } = await supabaseAdmin()
    .from('messages')
    .select('conversation_id, conversations(account_id)')
    .eq('message_id', status.id)
    .limit(1)
    .maybeSingle()

  if (msgRow) {
    const conv = msgRow.conversations as { account_id: string } | null
    const accountId = conv?.account_id
    if (accountId) {
      await dispatchWebhookEvent(
        supabaseAdmin(),
        accountId,
        'message.status_updated',
        {
          whatsapp_message_id: status.id,
          conversation_id: msgRow.conversation_id,
          status: status.status,
        }
      )
    }
  }
}

/**
 * If an inbound message's sender is on a still-unreplied
 * broadcast_recipients row, flip it to `replied` so the reply count
 * advances on the parent broadcast.
 *
 * Runs on a best-effort basis — failures here must not break the
 * main inbound-message flow, so errors are swallowed with a log.
 */
async function flagBroadcastReplyIfAny(accountId: string, contactId: string) {
  try {
    // Most recent outbound broadcast in this account that hasn't
    // been replied to yet. Account-scoped so a shared inbox reply
    // marks the broadcast as replied regardless of which teammate
    // sent it.
    const { data: recs, error } = await supabaseAdmin()
      .from('broadcast_recipients')
      .select('id, status, broadcast_id, broadcasts!inner(account_id)')
      .eq('contact_id', contactId)
      .eq('broadcasts.account_id', accountId)
      .in('status', ['sent', 'delivered', 'read'])
      .order('created_at', { ascending: false })
      .limit(1)

    if (error || !recs || recs.length === 0) return

    const row = recs[0]
    const { error: updErr } = await supabaseAdmin()
      .from('broadcast_recipients')
      .update({ status: 'replied', replied_at: new Date().toISOString() })
      .eq('id', row.id)

    if (updErr) {
      console.error('Error marking broadcast recipient replied:', updErr)
    }
  } catch (err) {
    console.error('flagBroadcastReplyIfAny failed:', err)
  }
}

/**
 * Resolve a Meta-side message_id into the matching internal UUID, scoped
 * to one conversation. Returns null when we never received the parent
 * (e.g. a swipe-reply to a message older than this CRM install).
 */
async function lookupInternalIdByMetaId(
  metaId: string,
  conversationId: string
): Promise<string | null> {
  const { data, error } = await supabaseAdmin()
    .from('messages')
    .select('id')
    .eq('message_id', metaId)
    .eq('conversation_id', conversationId)
    .maybeSingle()
  if (error) {
    console.error('[webhook] lookupInternalIdByMetaId failed:', error.message)
    return null
  }
  return data?.id ?? null
}

/**
 * Persist an inbound reaction. WhatsApp reactions are not new messages —
 * they're per-(target, actor) state. We upsert / delete on
 * `message_reactions`, never write a row into `messages`.
 *
 * Best-effort: a missing parent (we never received it) is logged and
 * skipped so the webhook still acks 200 to Meta.
 */
async function handleReaction(
  message: WhatsAppMessage,
  conversationId: string,
  contactId: string
) {
  const reaction = message.reaction
  if (!reaction?.message_id) return

  const targetInternalId = await lookupInternalIdByMetaId(
    reaction.message_id,
    conversationId
  )
  if (!targetInternalId) {
    console.warn(
      '[webhook] reaction target message not found; skipping',
      reaction.message_id
    )
    return
  }

  // Empty emoji = removal (per Meta's Cloud API spec).
  if (!reaction.emoji) {
    const { error: delError } = await supabaseAdmin()
      .from('message_reactions')
      .delete()
      .eq('message_id', targetInternalId)
      .eq('actor_type', 'customer')
      .eq('actor_id', contactId)
    if (delError) {
      console.error('[webhook] reaction delete failed:', delError.message)
    }
    return
  }

  const { error: upsertError } = await supabaseAdmin()
    .from('message_reactions')
    .upsert(
      {
        message_id: targetInternalId,
        conversation_id: conversationId,
        actor_type: 'customer',
        actor_id: contactId,
        emoji: reaction.emoji,
      },
      { onConflict: 'message_id,actor_type,actor_id' }
    )
  if (upsertError) {
    console.error('[webhook] reaction upsert failed:', upsertError.message)
  }
}

async function processMessage(
  message: WhatsAppMessage,
  contact: { profile: { name: string }; wa_id: string },
  // Tenancy. Resolved from the matched whatsapp_config row; every
  // contact / conversation / message row created downstream is
  // stamped with this so any member of the account can see it.
  accountId: string,
  // Sender-of-record for inserts that need a NOT NULL user_id FK
  // (contacts, conversations). Always the admin who saved the
  // WhatsApp config; the choice is arbitrary post-017 but stable.
  configOwnerUserId: string,
  accessToken: string,
  // Per-account opt-out for the inbound-media mirror (migration 039).
  // See parseMessageContent for what it turns off.
  mirrorMedia: boolean,
  whatsappConfigId: string,
) {
  const senderPhone = normalizePhone(message.from)
  const contactName = contact.profile?.name || message.from

  // Find or create contact
  const contactOutcome = await findOrCreateContact(
    accountId,
    configOwnerUserId,
    senderPhone,
    contactName,
    whatsappConfigId,
  )
  if (!contactOutcome) return
  const contactRecord = contactOutcome.contact

  // Find or create conversation
  const convResult = await findOrCreateConversation(
    accountId,
    configOwnerUserId,
    contactRecord.id,
    whatsappConfigId,
  )
  if (!convResult) return
  const conversation = convResult.conversation

  // Emit conversation.created as soon as the thread is opened — BEFORE
  // the reaction short-circuit below — so a conversation first opened by
  // a reaction still fires the event, and a subscriber always sees the
  // thread open before its first message.received.
  if (convResult.created) {
    await dispatchWebhookEvent(supabaseAdmin(), accountId, 'conversation.created', {
      conversation_id: conversation.id,
      contact_id: contactRecord.id,
    })
  }

  // Reactions short-circuit here — they aren't messages. We never insert
  // into `messages`, never bump unread_count, never update last_message_text.
  // Done before parseMessageContent so the media-URL fetch is skipped.
  if (message.type === 'reaction') {
    await handleReaction(message, conversation.id, contactRecord.id)
    return
  }

  // Parse message content based on type
  const { contentText, mediaUrl, mediaType, interactiveReplyId } =
    await parseMessageContent(
      message,
      accessToken,
      mirrorMedia ? { accountId } : null
    )

  // Resolve swipe-reply context if present. A missing parent is fine —
  // we just store NULL and the UI renders the message without a quote.
  let replyToInternalId: string | null = null
  if (message.context?.id) {
    replyToInternalId = await lookupInternalIdByMetaId(
      message.context.id,
      conversation.id
    )
    if (!replyToInternalId) {
      console.warn(
        '[webhook] reply context parent not found:',
        message.context.id
      )
    }
  }

  // Insert message — field names MUST match the messages table schema
  // (see supabase/migrations/001_initial_schema.sql):
  //   conversation_id, sender_type, content_type, content_text,
  //   media_url, media_type, template_name, message_id, status,
  //   created_at

  // The messages.content_type CHECK constraint (widened in migration 010
  // to add 'interactive' for button/list taps) allows:
  //   text, image, document, audio, video, location, template, interactive
  // Map incoming WhatsApp types that aren't in that list to the closest
  // allowed value so the INSERT doesn't fail with a constraint error.
  const ALLOWED_CONTENT_TYPES = new Set([
    'text', 'image', 'document', 'audio', 'video',
    'location', 'template', 'interactive', 'unsupported', 'sticker',
  ])
  const contentType = message.type === 'sticker'
    ? 'image'
    : message.type === 'button'
      ? 'interactive'
      : ALLOWED_CONTENT_TYPES.has(message.type)
        ? message.type
        : 'unsupported'

  // Determine whether this is the contact's very first inbound message
  // BEFORE we insert, so the count is accurate. Covers the case where
  // the contact row already exists (manual add / CSV import) but they've
  // never messaged us before — which new_contact_created wouldn't catch.
  const { count: priorCustomerMsgCount } = await supabaseAdmin()
    .from('messages')
    .select('id', { count: 'exact', head: true })
    .eq('conversation_id', conversation.id)
    .eq('sender_type', 'customer')
  const isFirstInboundMessage = (priorCustomerMsgCount ?? 0) === 0

  // Idempotent insert. Meta retries webhook deliveries (a slow ack, a
  // transient 5xx), and each retry replays the exact same message.id. The
  // unique index on (conversation_id, message_id) added in migration 037
  // makes a replay conflict; `ignoreDuplicates` turns that into an ON
  // CONFLICT DO NOTHING, and the `.select()` then returns the inserted row
  // ONLY on a genuine first insert — an empty result means this delivery
  // was a replay. This is the single idempotency boundary that must sit
  // BEFORE the unread bump and all downstream fan-out below (issue #367).
  const { data: insertedRows, error: msgError } = await supabaseAdmin()
    .from('messages')
    .upsert(
      {
        conversation_id: conversation.id,
        sender_type: 'customer',
        content_type: contentType,
        content_text: contentText,
        media_url: mediaUrl,
        // Meta's MIME type for the attachment (migration 039). Was
        // discarded before, which forced the download path to guess an
        // extension from the fetched blob — impossible to do until the
        // bytes had already been fetched successfully.
        media_type: mediaType,
        message_id: message.id,
        status: 'delivered',
        created_at: new Date(parseInt(message.timestamp) * 1000).toISOString(),
        reply_to_message_id: replyToInternalId,
        // Only populated for content_type='interactive'. Migration 010 added
        // the column; null for every other content_type so existing inserts
        // behave identically.
        interactive_reply_id: interactiveReplyId,
      },
      { onConflict: 'conversation_id,message_id', ignoreDuplicates: true }
    )
    .select('id')

  if (msgError) {
    console.error('Error inserting message:', msgError)
    return
  }

  // Replayed delivery: the message already exists, so acknowledge it as a
  // no-op. Returning here is what keeps a retry from double-bumping unread,
  // re-advancing flows, re-firing automations, re-invoking AI handling, and
  // re-dispatching public webhooks (issue #367).
  if (!insertedRows || insertedRows.length === 0) {
    console.info(
      '[webhook] duplicate inbound message ignored (idempotent replay):',
      message.id
    )
    return
  }

  // Update conversation. The unread bump is done DB-side (migration 037's
  // bump_conversation_on_inbound) rather than as a read-modify-write of the
  // snapshot loaded above: two inbound messages for the same conversation
  // can process concurrently, and computing `snapshot + 1` in the app let
  // both reads see the same value and write the same increment, losing one
  // (issue #369). The RPC increments in a single UPDATE and refreshes the
  // last-message summary in the same statement.
  const { error: convError } = await supabaseAdmin().rpc(
    'bump_conversation_on_inbound',
    {
      p_conversation_id: conversation.id,
      p_last_message_text: contentText || `[${message.type}]`,
    }
  )

  if (convError) {
    console.error('Error updating conversation:', convError)
  }

  // Resolve sticky routing so replies to a user's broadcast or 1:1 thread
  // on a shared WhatsApp number route back to that user's inbox.
  try {
    await resolveAndApplyInboundStickyRoute(supabaseAdmin(), {
      accountId,
      whatsappConfigId,
      contactId: contactRecord.id,
      conversationId: conversation.id,
      replyToMessageId: replyToInternalId,
      currentAssignedAgentId: conversation.assigned_agent_id ?? null,
    })
  } catch (err) {
    console.error('[webhook] sticky routing resolution failed:', err)
  }

  // A customer writing again re-opens the thread (issue #409). Kept as a
  // separate conditional statement rather than a `status` field on the
  // update above so the write can be gated on the row's CURRENT status in
  // SQL — see the helper for why that matters.
  await reopenClosedConversation(supabaseAdmin(), conversation)

  // If this contact was a recent broadcast recipient, flag the reply
  // so the broadcast's `replied_count` advances (via the aggregate
  // trigger installed in migration 003).
  await flagBroadcastReplyIfAny(accountId, contactRecord.id)

  // ============================================================
  // Flow runner dispatch.
  //
  // If the runner consumes the message (it either advanced an active
  // run or started a new one), we suppress the `new_message_received`
  // + `keyword_match` automation triggers for this inbound. Customer
  // is navigating the bot menu, not sending a fresh trigger word
  // that should fork into automations.
  //
  // The relationship-level triggers (`new_contact_created`,
  // `first_inbound_message`) still fire even when consumed — those
  // are about WHO is messaging, not what they said.
  //
  // Awaited (not fire-and-forget) because we need the `consumed`
  // result before deciding whether to dispatch automations. The
  // runner has its own try/catch and never throws. Accounts with
  // no active flows take the runner's early-exit "no_match" path
  // basically for free (one indexed SELECT for the active run).
  // ============================================================
  const flowResult = await dispatchInboundToFlows({
    accountId,
    userId: configOwnerUserId,
    contactId: contactRecord.id,
    conversationId: conversation.id,
    message:
      interactiveReplyId
        ? {
            kind: 'interactive_reply',
            reply_id: interactiveReplyId,
            reply_title: contentText ?? '',
            meta_message_id: message.id,
          }
        : {
            kind: 'text',
            text: contentText ?? message.text?.body ?? '',
            meta_message_id: message.id,
          },
    isFirstInboundMessage,
  })
  const flowConsumed = flowResult.consumed

  // Fire any automations that react to this webhook event. All dispatches
  // run here (not earlier) so the contact, conversation, and inbound
  // message all exist before any step — including send_message — runs.
  // Fire-and-forget: a slow or failing automation must not block the
  // webhook's 200 OK response to Meta.
  const inboundText = contentText ?? message.text?.body ?? ''
  const automationTriggers: (
    | 'new_contact_created'
    | 'first_inbound_message'
    | 'new_message_received'
    | 'keyword_match'
    | 'interactive_reply'
  )[] = []
  // Content-level triggers are suppressed when a flow consumed the
  // message — see the comment block above.
  if (!flowConsumed) {
    automationTriggers.push('new_message_received', 'keyword_match')
    // Interactive tap → fire the interactive_reply trigger too (only
    // meaningful when a button/list reply actually arrived). Enables
    // automation-only chained menus; when a Flow owns the menu it will
    // have consumed the reply and this is skipped.
    if (interactiveReplyId) {
      automationTriggers.push('interactive_reply')
    }
  }
  // new_contact_created fires only when the webhook just auto-created the
  // contact row. first_inbound_message fires whenever this is the contact's
  // first-ever customer-sent message — a superset that also catches
  // manually-imported contacts sending for the first time. We dispatch both
  // so users can pick whichever semantic they want; an automation that
  // listens to only one trigger runs only when that trigger matches.
  if (contactOutcome.wasCreated) automationTriggers.unshift('new_contact_created')
  if (isFirstInboundMessage) automationTriggers.unshift('first_inbound_message')
  // Awaited — not fire-and-forget. We're inside the route's `after()`
  // block, which only keeps the function alive for promises it can see, so
  // a detached dispatch can be frozen part-way through: the log row is
  // inserted, then the steps never run. That is issue #301's failure mode
  // recurring one level down, and it's what issue #409 reported as runs
  // logging zero steps. `runAutomationsForTrigger` owns its own try/catch
  // and never throws; the `.catch` is belt-and-braces so one trigger
  // type's failure can't skip the rest of the loop.
  for (const triggerType of automationTriggers) {
    await runAutomationsForTrigger({
      accountId,
      triggerType,
      contactId: contactRecord.id,
      context: {
        message_text: inboundText,
        conversation_id: conversation.id,
        // Only set on interactive taps; drives the interactive_reply
        // trigger's exact-id match.
        interactive_reply_id: interactiveReplyId ?? undefined,
      },
    }).catch((err) => console.error('[automations] dispatch failed:', err))
  }

  // AI auto-reply. Runs only for plain-text inbound the deterministic
  // flow runner did NOT consume (flows win over the LLM), and only when
  // the account has enabled it. Awaited inside `after()` (same reason as
  // the webhook dispatch below); `dispatchInboundToAiReply` owns its
  // eligibility gates + try/catch and never throws.
  if (!flowConsumed && !interactiveReplyId && inboundText.trim()) {
    await dispatchInboundToAiReply({
      accountId,
      conversationId: conversation.id,
      contactId: contactRecord.id,
      configOwnerUserId,
    })
  }

  // message.received webhook (public API). Awaited — not fire-and-forget
  // — because we're inside the route's `after()` block, which only keeps
  // the function alive for promises it can see; a detached promise could
  // be frozen before it delivers. `dispatchWebhookEvent` early-exits
  // when the account has no matching endpoint and never throws.
  // (conversation.created is emitted earlier, right after the thread is
  // opened.)
  await dispatchWebhookEvent(supabaseAdmin(), accountId, 'message.received', {
    conversation_id: conversation.id,
    contact_id: contactRecord.id,
    whatsapp_message_id: message.id,
    content_type: contentType,
    text: contentText,
  })
}

async function parseMessageContent(
  message: WhatsAppMessage,
  accessToken: string,
  // Tenancy + opt-out for the media mirror. Null disables mirroring
  // entirely, which is what the account-level toggle does.
  mirror: { accountId: string } | null
): Promise<{
  contentText: string | null
  mediaUrl: string | null
  mediaType: string | null
  /**
   * For interactive button / list replies: the stable id of the tapped
   * option (whatever we put on the button when sending). Used by the
   * Flows engine to advance the per-contact run; persisted to
   * `messages.interactive_reply_id` so the inbox bubble can render the
   * tap with the right affordance. Null for everything else.
   */
  interactiveReplyId: string | null
}> {
  // getMediaUrl signature is (mediaId, accessToken) — earlier code had
  // the args swapped, so every verification hit an invalid Meta URL and
  // fell through to the catch block, leaving mediaUrl as null. That's
  // why images showed up as empty bubbles in the inbox.
  //
  // Beyond verifying, this is where inbound media gets COPIED into the
  // `chat-media` bucket (issue #466). Meta deletes media ~30 days after
  // receipt, so the `/api/whatsapp/media/<id>` proxy URL we used to
  // store is a pointer with an expiry date on it — every inbound
  // attachment silently became "Photo unavailable" a month later.
  // Mirroring stores a durable public URL instead.
  //
  // The mirror is strictly best-effort. `mirrorInboundMedia` swallows
  // its own failures and returns null, and we fall back to the proxy
  // URL — a webhook that throws would have Meta retry the delivery and
  // re-run everything downstream, which is a far worse outcome than an
  // attachment that expires.
  const verifyAndBuildUrl = async (
    mediaId: string,
    fileName?: string | null
  ): Promise<string | null> => {
    try {
      const info = await getMediaUrl({ mediaId, accessToken })

      if (mirror) {
        const mirrored = await mirrorInboundMedia({
          storage: supabaseAdmin().storage,
          accountId: mirror.accountId,
          mediaId,
          downloadUrl: info.url,
          accessToken,
          mimeType: info.mimeType,
          fileSize: info.fileSize,
          fileName,
          messageTimestamp: message.timestamp,
        })
        if (mirrored) return mirrored
      }

      return `/api/whatsapp/media/${mediaId}`
    } catch (error) {
      console.error(
        `Failed to verify media ${mediaId} with Meta:`,
        error instanceof Error ? error.message : error
      )
      return null
    }
  }

  // Default shape — each case overrides only the fields it cares about.
  // Keeps the new `interactiveReplyId` field DRY across every return site.
  const empty = {
    contentText: null,
    mediaUrl: null,
    mediaType: null,
    interactiveReplyId: null,
  }

  switch (message.type) {
    case 'text':
      return { ...empty, contentText: message.text?.body || null }

    case 'image':
      if (message.image?.id) {
        return {
          ...empty,
          contentText: message.image.caption || null,
          mediaUrl: await verifyAndBuildUrl(message.image.id),
          mediaType: message.image.mime_type,
        }
      }
      return empty

    case 'video':
      if (message.video?.id) {
        return {
          ...empty,
          contentText: message.video.caption || null,
          mediaUrl: await verifyAndBuildUrl(message.video.id),
          mediaType: message.video.mime_type,
        }
      }
      return empty

    case 'document':
      if (message.document?.id) {
        return {
          ...empty,
          contentText:
            message.document.caption || message.document.filename || null,
          // The sender's own filename becomes the mirrored object's
          // name, so saving the attachment yields `invoice.pdf` even
          // when a caption displaced the filename in content_text.
          mediaUrl: await verifyAndBuildUrl(
            message.document.id,
            message.document.filename
          ),
          mediaType: message.document.mime_type,
        }
      }
      return empty

    case 'audio':
      if (message.audio?.id) {
        return {
          ...empty,
          mediaUrl: await verifyAndBuildUrl(message.audio.id),
          mediaType: message.audio.mime_type,
        }
      }
      return empty

    case 'sticker':
      // Stickers are images under the hood. Treat them as such so the
      // MessageBubble renders the <img>. The caller maps the DB
      // content_type to 'image' for the CHECK constraint.
      if (message.sticker?.id) {
        return {
          ...empty,
          mediaUrl: await verifyAndBuildUrl(message.sticker.id),
          mediaType: message.sticker.mime_type,
        }
      }
      return empty

    case 'location':
      if (message.location) {
        const loc = message.location
        const locationText = [loc.name, loc.address, `${loc.latitude},${loc.longitude}`]
          .filter(Boolean)
          .join(' - ')
        return { ...empty, contentText: locationText }
      }
      return empty

    case 'reaction':
      return { ...empty, contentText: message.reaction?.emoji || null }

    case 'interactive': {
      // The customer tapped a reply button or a list row on a message
      // we previously sent. Meta delivers `interactive.button_reply` for
      // 3-button messages and `interactive.list_reply` for list messages.
      // Use the human-readable title as contentText so the inbox bubble
      // renders the tap legibly ("Existing customer"), and stash the
      // stable id separately so the Flows engine can route on it.
      const reply =
        message.interactive?.button_reply ?? message.interactive?.list_reply
      if (reply?.id) {
        return {
          ...empty,
          contentText: reply.title || reply.id,
          interactiveReplyId: reply.id,
        }
      }
      return { ...empty, contentText: '[Interactive reply]' }
    }

    case 'button': {
      // Quick-reply tap on a TEMPLATE message. Meta delivers these under
      // their own `button` envelope rather than `interactive` above, so
      // without this case they fell through to `default` and landed in
      // the inbox as "[Unsupported message type: button]" with a null
      // interactiveReplyId — which also meant the Flows engine and the
      // `interactive_reply` automation trigger never saw the tap, so
      // nothing chained off a broadcast reply (issue #478).
      //
      // `payload` is the stable value (the analogue of
      // `button_reply.id`); `text` is the visible label. Prefer the
      // payload for routing and the label for display, each falling
      // back to the other since a template may carry only one.
      const payload = message.button?.payload || null
      const label = message.button?.text || null
      return {
        ...empty,
        contentText: label || payload,
        interactiveReplyId: payload || label,
      }
    }

    case 'unsupported':
      return { ...empty, contentText: UNSUPPORTED_MESSAGE_LABEL }

    default:
      return {
        ...empty,
        contentText: UNSUPPORTED_MESSAGE_LABEL,
      }
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ContactRow = any

interface ContactOutcome {
  contact: ContactRow
  /** True when this call created the row; drives new_contact_created
   *  automation dispatch in processMessage. */
  wasCreated: boolean
}

async function findOrCreateContact(
  accountId: string,
  configOwnerUserId: string,
  phone: string,
  name: string,
  whatsappConfigId?: string,
): Promise<ContactOutcome | null> {
  // Find an existing contact for this account by phone. The shared
  // helper pre-filters in SQL by the last-8-digit suffix (so we don't
  // pull every contact on every inbound message) then applies the
  // strict `phonesMatch` in JS on the small candidate set. The same
  // helper backs the manual contact form and CSV import, so all three
  // paths agree on what "same number" means (issue #212).
  const existingContact = await findExistingContact(
    supabaseAdmin(),
    accountId,
    phone,
    whatsappConfigId,
  )

  if (existingContact) {
    // Sync the WhatsApp profile name. A contact created from the New
    // Message dialog carries the optional name in manual_name — keep it
    // in brackets ("Profile Name (manual name)") instead of overwriting.
    if (name && normalizePhone(name) !== normalizePhone(phone)) {
      const desiredName = composeSyncedContactName(
        name,
        existingContact.manual_name as string | null | undefined,
      )
      if (desiredName !== existingContact.name) {
        await supabaseAdmin()
          .from('contacts')
          .update({ name: desiredName, updated_at: new Date().toISOString() })
          .eq('id', existingContact.id)
      }
    }
    // Heal legacy local-format phones: a fuzzy match (stored
    // "9999966633") on an inbound Meta wa_id ("919999966633") rewrites
    // the contact to the canonical international digits so future
    // lookups exact-match and the UI shows the same number Meta sends.
    if (normalizePhone(existingContact.phone) !== normalizePhone(phone)) {
      const { error: healError } = await supabaseAdmin()
        .from('contacts')
        .update({ phone, updated_at: new Date().toISOString() })
        .eq('id', existingContact.id)
      if (!healError) {
        existingContact.phone = phone
      }
    }
    return { contact: existingContact, wasCreated: false }
  }

  // Create new contact. account_id is the tenancy column;
  // user_id is the NOT NULL FK audit column (no inbound message
  // has a single "user who created" it — we attribute to the
  // WhatsApp config owner as a stable default).
  const { data: newContact, error: createError } = await supabaseAdmin()
    .from('contacts')
    .insert({
      account_id: accountId,
      user_id: configOwnerUserId,
      phone,
      name: name || phone,
      whatsapp_config_id: whatsappConfigId ?? null,
    })
    .select()
    .single()

  if (createError) {
    // Lost a race: a concurrent inbound delivery (or another path)
    // created this contact between our lookup and insert, and the
    // unique index (migration 022) rejected the duplicate. Re-resolve
    // the existing row instead of dropping the message.
    if (isUniqueViolation(createError)) {
      const raced = await findExistingContact(supabaseAdmin(), accountId, phone, whatsappConfigId)
      if (raced) return { contact: raced, wasCreated: false }
    }
    console.error('Error creating contact:', createError)
    return null
  }

  return { contact: newContact, wasCreated: true }
}

async function findOrCreateConversation(
  accountId: string,
  configOwnerUserId: string,
  contactId: string,
  whatsappConfigId?: string,
) {
  // Look for an existing conversation in this account, oldest-first.
  //
  // We deliberately do NOT use `.single()` here. `.single()` errors on
  // *both* 0 rows and ≥2 rows, and the old code treated any error as
  // "none found" and inserted a new row. So once two conversations
  // existed for a contact (from a race — Meta retries a delivery, or a
  // batch fans out to concurrent runs), every subsequent inbound
  // message errored on the lookup and created yet another conversation,
  // snowballing into a wall of duplicate chats (issue #363).
  //
  // Ordering oldest-first and taking one row makes the lookup resolve to
  // the same canonical survivor the dedup migration (036) keeps, so any
  // pre-existing duplicates converge instead of compounding.
  let conversationLookup = supabaseAdmin()
    .from('conversations')
    .select('*')
    .eq('account_id', accountId)
    .eq('contact_id', contactId)
  if (whatsappConfigId) {
    conversationLookup = conversationLookup.eq('whatsapp_config_id', whatsappConfigId)
  }
  const { data: existingRows, error: findError } = await conversationLookup
    .order('created_at', { ascending: true })
    .limit(1)

  if (findError) {
    console.error('Error finding conversation:', findError)
    return null
  }

  if (existingRows && existingRows.length > 0) {
    return { conversation: existingRows[0], created: false }
  }

  // Create new conversation. Same tenancy + audit split as
  // findOrCreateContact above.
  const { data: newConv, error: createError } = await supabaseAdmin()
    .from('conversations')
    .insert({
      account_id: accountId,
      user_id: configOwnerUserId,
      contact_id: contactId,
      whatsapp_config_id: whatsappConfigId ?? null,
    })
    .select()
    .single()

  if (createError) {
    // Lost a race: a concurrent inbound delivery created the
    // conversation between our lookup and insert, and the unique index
    // (migration 036) rejected the duplicate. Re-resolve the winning
    // row instead of dropping the message — mirrors findOrCreateContact.
    if (isUniqueViolation(createError)) {
      let racedLookup = supabaseAdmin()
        .from('conversations')
        .select('*')
        .eq('account_id', accountId)
        .eq('contact_id', contactId)
      if (whatsappConfigId) racedLookup = racedLookup.eq('whatsapp_config_id', whatsappConfigId)
      const { data: raced } = await racedLookup
        .order('created_at', { ascending: true })
        .limit(1)
      if (raced && raced.length > 0) {
        return { conversation: raced[0], created: false }
      }
    }
    console.error('Error creating conversation:', createError)
    return null
  }

  return { conversation: newConv, created: true }
}
