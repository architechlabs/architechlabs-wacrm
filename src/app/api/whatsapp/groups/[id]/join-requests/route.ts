import { NextResponse } from 'next/server'
import { requirePermission, toErrorResponse } from '@/lib/auth/account'
import { resolveWhatsAppConfig } from '@/lib/whatsapp/resolve-config'
import { decrypt } from '@/lib/whatsapp/encryption'
import {
  approveGroupJoinRequests,
  getGroupJoinRequests,
  rejectGroupJoinRequests,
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
    if (config) {
      try {
        const remote = await getGroupJoinRequests({
          groupId: group.meta_group_id,
          accessToken: decrypt(config.access_token),
        })
        for (const req of remote) {
          await supabase.from('whatsapp_group_join_requests').upsert(
            {
              group_id: id,
              account_id: accountId,
              request_id: req.join_request_id,
              wa_id: req.wa_id,
              status: 'pending',
              updated_at: new Date().toISOString(),
            },
            { onConflict: 'group_id,request_id' }
          )
        }
      } catch {
        // Fall back to locally cached join requests
      }
    }

    const { data: joinRequests } = await supabase
      .from('whatsapp_group_join_requests')
      .select('*')
      .eq('group_id', id)
      .eq('account_id', accountId)
      .eq('status', 'pending')
      .order('created_at', { ascending: false })

    return NextResponse.json({ join_requests: joinRequests ?? [] })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function POST(request: Request, context: RouteContext) {
  try {
    const ctx = await requirePermission('inbox.manage')
    const { supabase, accountId } = ctx
    const { id } = await context.params
    const body = await request.json()

    const joinRequests: string[] = Array.isArray(body.join_requests)
      ? body.join_requests.filter((r: unknown): r is string => typeof r === 'string' && r.trim().length > 0)
      : []

    if (joinRequests.length === 0) {
      return NextResponse.json(
        { error: 'At least one join_request_id is required' },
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

    const result = await approveGroupJoinRequests({
      groupId: group.meta_group_id,
      accessToken: decrypt(config.access_token),
      joinRequests,
    })

    if (result.approved_join_requests.length > 0) {
      await supabase
        .from('whatsapp_group_join_requests')
        .update({ status: 'approved', updated_at: new Date().toISOString() })
        .eq('group_id', id)
        .eq('account_id', accountId)
        .in('request_id', result.approved_join_requests)
    }

    return NextResponse.json(result)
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

export async function DELETE(request: Request, context: RouteContext) {
  try {
    const ctx = await requirePermission('inbox.manage')
    const { supabase, accountId } = ctx
    const { id } = await context.params
    const body = await request.json()

    const joinRequests: string[] = Array.isArray(body.join_requests)
      ? body.join_requests.filter((r: unknown): r is string => typeof r === 'string' && r.trim().length > 0)
      : []

    if (joinRequests.length === 0) {
      return NextResponse.json(
        { error: 'At least one join_request_id is required' },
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

    const result = await rejectGroupJoinRequests({
      groupId: group.meta_group_id,
      accessToken: decrypt(config.access_token),
      joinRequests,
    })

    if (result.rejected_join_requests.length > 0) {
      await supabase
        .from('whatsapp_group_join_requests')
        .update({ status: 'rejected', updated_at: new Date().toISOString() })
        .eq('group_id', id)
        .eq('account_id', accountId)
        .in('request_id', result.rejected_join_requests)
    }

    return NextResponse.json(result)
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
