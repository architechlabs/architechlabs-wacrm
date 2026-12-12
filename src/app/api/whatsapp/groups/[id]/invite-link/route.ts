import { NextResponse } from 'next/server'
import { requirePermission, toErrorResponse } from '@/lib/auth/account'
import { resolveWhatsAppConfig } from '@/lib/whatsapp/resolve-config'
import { decrypt } from '@/lib/whatsapp/encryption'
import {
  getGroupInviteLink,
  resetGroupInviteLink,
} from '@/lib/whatsapp/groups-api'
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

    const { invite_link } = await getGroupInviteLink({
      groupId: group.meta_group_id,
      accessToken: decrypt(config.access_token),
    })

    await supabase
      .from('whatsapp_groups')
      .update({ invite_link, updated_at: new Date().toISOString() })
      .eq('id', id)
      .eq('account_id', accountId)

    return NextResponse.json({ invite_link })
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

export async function POST(_request: Request, context: RouteContext) {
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

    const { invite_link } = await resetGroupInviteLink({
      groupId: group.meta_group_id,
      accessToken: decrypt(config.access_token),
    })

    await supabase
      .from('whatsapp_groups')
      .update({ invite_link, updated_at: new Date().toISOString() })
      .eq('id', id)
      .eq('account_id', accountId)

    return NextResponse.json({ invite_link })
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
