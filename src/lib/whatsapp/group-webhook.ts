/**
 * Meta WhatsApp Cloud API — Groups webhook handlers.
 *
 * Handles the four Groups API webhook fields:
 *   - `group_lifecycle_update`     (group_create, group_delete)
 *   - `group_participants_update`  (join, leave, remove, join_request, join_request_canceled, join_request_approved)
 *   - `group_settings_update`      (subject, description, join_approval_mode, profile_picture)
 *   - `group_status_update`        (active / suspended)
 *
 * Also exports `ensureGroupAndConversation` so both group webhooks and
 * inbound group messages (`messages` webhook with `message.group_id`)
 * idempotently resolve the `whatsapp_groups` + `conversations` rows.
 */

import type { SupabaseClient } from '@supabase/supabase-js'

export const GROUP_WEBHOOK_FIELDS = [
  'group_lifecycle_update',
  'group_participants_update',
  'group_settings_update',
  'group_status_update',
] as const

export type GroupWebhookField = (typeof GROUP_WEBHOOK_FIELDS)[number]

export function isGroupWebhookField(field: string): field is GroupWebhookField {
  return (GROUP_WEBHOOK_FIELDS as readonly string[]).includes(field)
}

export interface GroupWebhookConfig {
  id: string
  account_id: string
  user_id: string
}

export interface EnsureGroupResult {
  groupId: string
  conversationId: string
}

/**
 * Idempotently ensure a `whatsapp_groups` row and its paired
 * `conversations` row exist for `(account_id, whatsapp_config_id, meta_group_id)`.
 */
export async function ensureGroupAndConversation(
  admin: SupabaseClient,
  config: GroupWebhookConfig,
  metaGroupId: string,
  defaults?: {
    subject?: string
    description?: string | null
    inviteLink?: string | null
    joinApprovalMode?: 'approval_required' | 'auto_approve'
    status?: 'active' | 'suspended' | 'deleted'
  }
): Promise<EnsureGroupResult | null> {
  const { data: existingGroup } = await admin
    .from('whatsapp_groups')
    .select('id')
    .eq('account_id', config.account_id)
    .eq('whatsapp_config_id', config.id)
    .eq('meta_group_id', metaGroupId)
    .maybeSingle()

  let groupId: string | null = existingGroup?.id ?? null

  if (!groupId) {
    const { data: inserted, error: insertErr } = await admin
      .from('whatsapp_groups')
      .upsert(
        {
          account_id: config.account_id,
          whatsapp_config_id: config.id,
          meta_group_id: metaGroupId,
          subject: defaults?.subject?.trim() || 'WhatsApp Group',
          description: defaults?.description ?? null,
          invite_link: defaults?.inviteLink ?? null,
          join_approval_mode: defaults?.joinApprovalMode ?? 'auto_approve',
          status: defaults?.status ?? 'active',
          created_by_user_id: config.user_id,
        },
        { onConflict: 'account_id,whatsapp_config_id,meta_group_id' }
      )
      .select('id')
      .single()

    if (insertErr || !inserted) {
      console.error('[group-webhook] failed to upsert whatsapp_groups:', insertErr)
      return null
    }
    groupId = inserted.id
  }

  const { data: existingConv } = await admin
    .from('conversations')
    .select('id')
    .eq('account_id', config.account_id)
    .eq('whatsapp_config_id', config.id)
    .eq('group_id', groupId)
    .maybeSingle()

  let conversationId: string | null = existingConv?.id ?? null

  if (!conversationId) {
    const { data: newConv, error: convErr } = await admin
      .from('conversations')
      .insert({
        account_id: config.account_id,
        user_id: config.user_id,
        whatsapp_config_id: config.id,
        group_id: groupId,
        contact_id: null,
        status: 'open',
      })
      .select('id')
      .single()

    if (convErr || !newConv) {
      // Handle concurrent insert race cleanly
      const { data: raced } = await admin
        .from('conversations')
        .select('id')
        .eq('account_id', config.account_id)
        .eq('whatsapp_config_id', config.id)
        .eq('group_id', groupId)
        .maybeSingle()
      if (!raced) {
        console.error('[group-webhook] failed to create group conversation:', convErr)
        return null
      }
      conversationId = raced.id
    } else {
      conversationId = newConv.id
    }
  }

  if (!groupId || !conversationId) return null
  return { groupId, conversationId }
}

interface RawGroupEvent {
  group_id?: string
  id?: string
  type?: string
  subject?: string
  description?: string
  invite_link?: string
  join_approval_mode?: 'approval_required' | 'auto_approve'
  profile_picture_url?: string
  status?: string
  suspended?: boolean
  added_participants?: Array<{ wa_id?: string; input?: string; user?: string }>
  removed_participants?: Array<{ wa_id?: string; input?: string; user?: string }>
  join_requests?: Array<{ join_request_id?: string; request_id?: string; wa_id?: string }>
  approved_join_requests?: Array<{ join_request_id?: string; request_id?: string; wa_id?: string }>
  canceled_join_requests?: Array<{ join_request_id?: string; request_id?: string; wa_id?: string }>
  rejected_join_requests?: Array<{ join_request_id?: string; request_id?: string; wa_id?: string }>
}

function extractGroupEvents(value: Record<string, unknown>): RawGroupEvent[] {
  const candidates = [
    value.groups,
    value.group_lifecycle_update,
    value.group_participants_update,
    value.group_settings_update,
    value.group_status_update,
  ]
  for (const c of candidates) {
    if (Array.isArray(c)) return c as RawGroupEvent[]
  }
  if (typeof value.group_id === 'string' || typeof value.id === 'string') {
    return [value as RawGroupEvent]
  }
  return []
}

async function refreshParticipantCount(admin: SupabaseClient, groupId: string) {
  const { count } = await admin
    .from('whatsapp_group_participants')
    .select('id', { count: 'exact', head: true })
    .eq('group_id', groupId)

  if (typeof count === 'number') {
    await admin
      .from('whatsapp_groups')
      .update({
        total_participant_count: count,
        updated_at: new Date().toISOString(),
      })
      .eq('id', groupId)
  }
}

export async function handleGroupWebhookChange(
  admin: SupabaseClient,
  field: GroupWebhookField,
  value: Record<string, unknown>,
  config: GroupWebhookConfig
): Promise<void> {
  const events = extractGroupEvents(value)
  if (events.length === 0) return

  for (const event of events) {
    const metaGroupId = event.group_id ?? event.id
    if (!metaGroupId) continue

    if (field === 'group_lifecycle_update') {
      const eventType = (event.type ?? '').toLowerCase()
      if (eventType === 'group_delete' || eventType === 'delete') {
        await admin
          .from('whatsapp_groups')
          .update({ status: 'deleted', updated_at: new Date().toISOString() })
          .eq('account_id', config.account_id)
          .eq('whatsapp_config_id', config.id)
          .eq('meta_group_id', metaGroupId)
        continue
      }

      const ensured = await ensureGroupAndConversation(admin, config, metaGroupId, {
        subject: event.subject,
        description: event.description ?? null,
        inviteLink: event.invite_link ?? null,
        joinApprovalMode: event.join_approval_mode,
        status: 'active',
      })
      if (ensured) {
        const patch: Record<string, unknown> = { updated_at: new Date().toISOString() }
        if (event.subject) patch.subject = event.subject.trim()
        if (event.description !== undefined) patch.description = event.description
        if (event.invite_link) patch.invite_link = event.invite_link
        if (event.join_approval_mode) patch.join_approval_mode = event.join_approval_mode
        await admin.from('whatsapp_groups').update(patch).eq('id', ensured.groupId)
      }
      continue
    }

    const ensured = await ensureGroupAndConversation(admin, config, metaGroupId, {
      subject: event.subject,
    })
    if (!ensured) continue

    if (field === 'group_settings_update') {
      const patch: Record<string, unknown> = { updated_at: new Date().toISOString() }
      if (event.subject !== undefined) patch.subject = event.subject.trim()
      if (event.description !== undefined) patch.description = event.description
      if (event.join_approval_mode !== undefined) {
        patch.join_approval_mode = event.join_approval_mode
      }
      if (event.profile_picture_url !== undefined) {
        patch.profile_picture_url = event.profile_picture_url
      }
      await admin.from('whatsapp_groups').update(patch).eq('id', ensured.groupId)
      continue
    }

    if (field === 'group_status_update') {
      const nextStatus =
        event.suspended === true || event.status === 'suspended'
          ? 'suspended'
          : event.status === 'deleted'
            ? 'deleted'
            : 'active'
      await admin
        .from('whatsapp_groups')
        .update({ status: nextStatus, updated_at: new Date().toISOString() })
        .eq('id', ensured.groupId)
      continue
    }

    if (field === 'group_participants_update') {
      const added = event.added_participants ?? []
      for (const p of added) {
        const waId = p.wa_id ?? p.input ?? p.user
        if (!waId) continue
        await admin.from('whatsapp_group_participants').upsert(
          {
            group_id: ensured.groupId,
            account_id: config.account_id,
            wa_id: waId,
            role: 'member',
          },
          { onConflict: 'group_id,wa_id' }
        )
      }

      const removed = event.removed_participants ?? []
      for (const p of removed) {
        const waId = p.wa_id ?? p.input ?? p.user
        if (!waId) continue
        await admin
          .from('whatsapp_group_participants')
          .delete()
          .eq('group_id', ensured.groupId)
          .eq('wa_id', waId)
      }

      if (added.length > 0 || removed.length > 0) {
        await refreshParticipantCount(admin, ensured.groupId)
      }

      for (const req of event.join_requests ?? []) {
        const requestId = req.join_request_id ?? req.request_id
        if (!requestId || !req.wa_id) continue
        await admin.from('whatsapp_group_join_requests').upsert(
          {
            group_id: ensured.groupId,
            account_id: config.account_id,
            request_id: requestId,
            wa_id: req.wa_id,
            status: 'pending',
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'group_id,request_id' }
        )
      }

      for (const req of event.approved_join_requests ?? []) {
        const requestId = req.join_request_id ?? req.request_id
        if (!requestId) continue
        await admin
          .from('whatsapp_group_join_requests')
          .update({ status: 'approved', updated_at: new Date().toISOString() })
          .eq('group_id', ensured.groupId)
          .eq('request_id', requestId)
      }

      for (const req of event.canceled_join_requests ?? []) {
        const requestId = req.join_request_id ?? req.request_id
        if (!requestId) continue
        await admin
          .from('whatsapp_group_join_requests')
          .update({ status: 'canceled', updated_at: new Date().toISOString() })
          .eq('group_id', ensured.groupId)
          .eq('request_id', requestId)
      }

      for (const req of event.rejected_join_requests ?? []) {
        const requestId = req.join_request_id ?? req.request_id
        if (!requestId) continue
        await admin
          .from('whatsapp_group_join_requests')
          .update({ status: 'rejected', updated_at: new Date().toISOString() })
          .eq('group_id', ensured.groupId)
          .eq('request_id', requestId)
      }
    }
  }
}
