import { NextResponse } from 'next/server'
import { requirePermission, toErrorResponse } from '@/lib/auth/account'
import { resolveWhatsAppConfig } from '@/lib/whatsapp/resolve-config'
import { decrypt } from '@/lib/whatsapp/encryption'
import { deleteGroup, updateGroupSettings } from '@/lib/whatsapp/groups-api'
import { MetaApiError } from '@/lib/whatsapp/meta-api'

interface RouteContext {
  params: Promise<{ id: string }>
}

export async function GET(_request: Request, context: RouteContext) {
  try {
    const ctx = await requirePermission('inbox.view')
    const { supabase, accountId } = ctx
    const { id } = await context.params

    const { data: group, error: groupErr } = await supabase
      .from('whatsapp_groups')
      .select('*')
      .eq('id', id)
      .eq('account_id', accountId)
      .single()

    if (groupErr || !group) {
      return NextResponse.json({ error: 'Group not found' }, { status: 404 })
    }

    const [{ data: participants }, { data: joinRequests }] = await Promise.all([
      supabase
        .from('whatsapp_group_participants')
        .select('*')
        .eq('group_id', id)
        .eq('account_id', accountId)
        .order('joined_at', { ascending: true }),
      supabase
        .from('whatsapp_group_join_requests')
        .select('*')
        .eq('group_id', id)
        .eq('account_id', accountId)
        .eq('status', 'pending')
        .order('created_at', { ascending: false }),
    ])

    return NextResponse.json({
      group,
      participants: participants ?? [],
      join_requests: joinRequests ?? [],
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function PATCH(request: Request, context: RouteContext) {
  try {
    const ctx = await requirePermission('inbox.manage')
    const { supabase, accountId } = ctx
    const { id } = await context.params
    const body = await request.json()

    const { data: group, error: groupErr } = await supabase
      .from('whatsapp_groups')
      .select('*')
      .eq('id', id)
      .eq('account_id', accountId)
      .single()

    if (groupErr || !group) {
      return NextResponse.json({ error: 'Group not found' }, { status: 404 })
    }

    const subject =
      typeof body.subject === 'string' ? body.subject.trim() : undefined
    const description =
      typeof body.description === 'string' ? body.description.trim() : undefined
    const profilePictureFile =
      typeof body.profile_picture_file === 'string'
        ? body.profile_picture_file
        : undefined

    if (subject !== undefined && (subject.length === 0 || subject.length > 128)) {
      return NextResponse.json(
        { error: 'Group subject must be between 1 and 128 characters' },
        { status: 400 }
      )
    }

    const config = await resolveWhatsAppConfig(supabase, {
      accountId,
      configId: group.whatsapp_config_id,
    })
    if (!config) {
      return NextResponse.json(
        { error: 'WhatsApp configuration not found for this group' },
        { status: 400 }
      )
    }

    await updateGroupSettings({
      groupId: group.meta_group_id,
      accessToken: decrypt(config.access_token),
      subject,
      description,
      profilePictureFile,
    })

    const patch: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    }
    if (subject !== undefined) patch.subject = subject
    if (description !== undefined) patch.description = description || null

    const { data: updated, error: updateErr } = await supabase
      .from('whatsapp_groups')
      .update(patch)
      .eq('id', id)
      .eq('account_id', accountId)
      .select('*')
      .single()

    if (updateErr) {
      return NextResponse.json({ error: updateErr.message }, { status: 500 })
    }

    return NextResponse.json({ group: updated })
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

export async function DELETE(_request: Request, context: RouteContext) {
  try {
    const ctx = await requirePermission('inbox.manage')
    const { supabase, accountId } = ctx
    const { id } = await context.params

    const { data: group, error: groupErr } = await supabase
      .from('whatsapp_groups')
      .select('*')
      .eq('id', id)
      .eq('account_id', accountId)
      .single()

    if (groupErr || !group) {
      return NextResponse.json({ error: 'Group not found' }, { status: 404 })
    }

    const config = await resolveWhatsAppConfig(supabase, {
      accountId,
      configId: group.whatsapp_config_id,
    })
    if (!config) {
      return NextResponse.json(
        { error: 'WhatsApp configuration not found for this group' },
        { status: 400 }
      )
    }

    await deleteGroup({
      groupId: group.meta_group_id,
      accessToken: decrypt(config.access_token),
    })

    await supabase
      .from('whatsapp_groups')
      .update({ status: 'deleted', updated_at: new Date().toISOString() })
      .eq('id', id)
      .eq('account_id', accountId)

    return NextResponse.json({ success: true })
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
