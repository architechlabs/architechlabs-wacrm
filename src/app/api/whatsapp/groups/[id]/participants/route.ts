import { NextResponse } from 'next/server'
import { requirePermission, toErrorResponse } from '@/lib/auth/account'
import { resolveWhatsAppConfig } from '@/lib/whatsapp/resolve-config'
import { decrypt } from '@/lib/whatsapp/encryption'
import { removeGroupParticipants } from '@/lib/whatsapp/groups-api'
import { MetaApiError } from '@/lib/whatsapp/meta-api'

interface RouteContext {
  params: Promise<{ id: string }>
}

export async function DELETE(request: Request, context: RouteContext) {
  try {
    const ctx = await requirePermission('inbox.manage')
    const { supabase, accountId } = ctx
    const { id } = await context.params
    const body = await request.json()

    const participants: string[] = Array.isArray(body.participants)
      ? body.participants.filter((p: unknown): p is string => typeof p === 'string' && p.trim().length > 0)
      : []

    if (participants.length === 0) {
      return NextResponse.json(
        { error: 'At least one participant wa_id is required' },
        { status: 400 }
      )
    }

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

    await removeGroupParticipants({
      groupId: group.meta_group_id,
      accessToken: decrypt(config.access_token),
      participants,
    })

    await supabase
      .from('whatsapp_group_participants')
      .delete()
      .eq('group_id', id)
      .eq('account_id', accountId)
      .in('wa_id', participants)

    const { count } = await supabase
      .from('whatsapp_group_participants')
      .select('id', { count: 'exact', head: true })
      .eq('group_id', id)
      .eq('account_id', accountId)

    if (typeof count === 'number') {
      await supabase
        .from('whatsapp_groups')
        .update({
          total_participant_count: count,
          updated_at: new Date().toISOString(),
        })
        .eq('id', id)
        .eq('account_id', accountId)
    }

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
