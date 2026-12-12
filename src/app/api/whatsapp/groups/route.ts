import { NextResponse } from 'next/server'
import { requirePermission, toErrorResponse } from '@/lib/auth/account'
import { resolveWhatsAppConfig } from '@/lib/whatsapp/resolve-config'
import { decrypt } from '@/lib/whatsapp/encryption'
import { createGroup, getGroupInviteLink } from '@/lib/whatsapp/groups-api'
import { MetaApiError } from '@/lib/whatsapp/meta-api'
import type { WhatsAppGroupJoinApprovalMode } from '@/types'

export async function GET(request: Request) {
  try {
    const ctx = await requirePermission('inbox.view')
    const { supabase, accountId } = ctx
    const { searchParams } = new URL(request.url)
    const whatsappConfigId = searchParams.get('whatsapp_config_id')

    let query = supabase
      .from('whatsapp_groups')
      .select('*')
      .eq('account_id', accountId)
      .neq('status', 'deleted')
      .order('updated_at', { ascending: false })

    if (whatsappConfigId) {
      query = query.eq('whatsapp_config_id', whatsappConfigId)
    }

    const { data, error } = await query
    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 })
    }
    return NextResponse.json({ groups: data ?? [] })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await requirePermission('inbox.send')
    const { supabase, accountId, userId } = ctx
    const body = await request.json()

    const subject = typeof body.subject === 'string' ? body.subject.trim() : ''
    const description =
      typeof body.description === 'string' ? body.description.trim() : undefined
    const joinApprovalMode: WhatsAppGroupJoinApprovalMode =
      body.join_approval_mode === 'approval_required'
        ? 'approval_required'
        : 'auto_approve'
    const whatsappConfigId =
      typeof body.whatsapp_config_id === 'string' && body.whatsapp_config_id
        ? body.whatsapp_config_id
        : undefined

    if (!subject) {
      return NextResponse.json(
        { error: 'Group subject is required' },
        { status: 400 }
      )
    }
    if (subject.length > 128) {
      return NextResponse.json(
        { error: 'Group subject must be 128 characters or fewer' },
        { status: 400 }
      )
    }

    const config = await resolveWhatsAppConfig(supabase, {
      accountId,
      configId: whatsappConfigId,
    })
    if (!config) {
      return NextResponse.json(
        { error: 'WhatsApp is not configured for this workspace' },
        { status: 400 }
      )
    }

    const accessToken = decrypt(config.access_token)
    const created = await createGroup({
      phoneNumberId: config.phone_number_id,
      accessToken,
      subject,
      description,
      joinApprovalMode,
    })

    let inviteLink = created.invite_link ?? null
    if (!inviteLink) {
      try {
        const fetched = await getGroupInviteLink({
          groupId: created.id,
          accessToken,
        })
        inviteLink = fetched.invite_link
      } catch {
        // Invite link may arrive asynchronously via group_lifecycle_update webhook
      }
    }

    const { data: group, error: groupErr } = await supabase
      .from('whatsapp_groups')
      .upsert(
        {
          account_id: accountId,
          whatsapp_config_id: config.id,
          meta_group_id: created.id,
          subject,
          description: description || null,
          invite_link: inviteLink,
          join_approval_mode: joinApprovalMode,
          status: 'active',
          created_by_user_id: userId,
        },
        { onConflict: 'account_id,whatsapp_config_id,meta_group_id' }
      )
      .select('*')
      .single()

    if (groupErr || !group) {
      return NextResponse.json(
        { error: groupErr?.message || 'Failed to save group' },
        { status: 500 }
      )
    }

    const { data: existingConv } = await supabase
      .from('conversations')
      .select('id')
      .eq('account_id', accountId)
      .eq('whatsapp_config_id', config.id)
      .eq('group_id', group.id)
      .maybeSingle()

    let conversationId = existingConv?.id ?? null
    if (!conversationId) {
      const { data: conv, error: convErr } = await supabase
        .from('conversations')
        .insert({
          account_id: accountId,
          user_id: userId,
          whatsapp_config_id: config.id,
          group_id: group.id,
          contact_id: null,
          status: 'open',
        })
        .select('id')
        .single()

      if (convErr || !conv) {
        return NextResponse.json(
          { error: convErr?.message || 'Failed to create group conversation' },
          { status: 500 }
        )
      }
      conversationId = conv.id
    }

    return NextResponse.json(
      { group, conversation_id: conversationId },
      { status: 201 }
    )
  } catch (err) {
    if (err instanceof MetaApiError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: 502 }
      )
    }
    return toErrorResponse(err)
  }
}
