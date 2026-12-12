import { NextResponse } from 'next/server'
import { requirePermission, toErrorResponse } from '@/lib/auth/account'
import { resolveWhatsAppConfig } from '@/lib/whatsapp/resolve-config'
import { decrypt } from '@/lib/whatsapp/encryption'
import { getGroupInfo, listActiveGroups } from '@/lib/whatsapp/groups-api'
import { MetaApiError } from '@/lib/whatsapp/meta-api'
import { ensureGroupAndConversation } from '@/lib/whatsapp/group-webhook'
import { supabaseAdmin } from '@/lib/flows/admin-client'

export async function POST(request: Request) {
  try {
    const ctx = await requirePermission('inbox.manage')
    const { supabase, accountId, userId } = ctx
    const body = await request.json().catch(() => ({}))
    const whatsappConfigId =
      typeof body.whatsapp_config_id === 'string' && body.whatsapp_config_id
        ? body.whatsapp_config_id
        : undefined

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
    const admin = supabaseAdmin()

    let after: string | undefined
    let syncedCount = 0
    const MAX_PAGES = 10

    for (let page = 0; page < MAX_PAGES; page++) {
      const { groups, nextCursor } = await listActiveGroups({
        phoneNumberId: config.phone_number_id,
        accessToken,
        limit: 50,
        after,
      })

      for (const summary of groups) {
        let info = null
        try {
          info = await getGroupInfo({ groupId: summary.id, accessToken })
        } catch {
          // Fall back to summary fields if detailed fetch fails
        }

        const ensured = await ensureGroupAndConversation(
          admin,
          { id: config.id, account_id: accountId, user_id: userId },
          summary.id,
          {
            subject: info?.subject ?? summary.subject,
            description: info?.description ?? null,
            joinApprovalMode: info?.join_approval_mode ?? 'auto_approve',
            status: info?.suspended ? 'suspended' : 'active',
          }
        )
        if (!ensured) continue

        await admin
          .from('whatsapp_groups')
          .update({
            subject: (info?.subject ?? summary.subject).trim() || 'WhatsApp Group',
            description: info?.description ?? null,
            join_approval_mode: info?.join_approval_mode ?? 'auto_approve',
            status: info?.suspended ? 'suspended' : 'active',
            total_participant_count:
              info?.total_participant_count ?? info?.participants?.length ?? 0,
            updated_at: new Date().toISOString(),
          })
          .eq('id', ensured.groupId)

        if (info?.participants?.length) {
          for (const p of info.participants) {
            const waId = p.wa_id ?? p.user
            if (!waId) continue
            await admin.from('whatsapp_group_participants').upsert(
              {
                group_id: ensured.groupId,
                account_id: accountId,
                wa_id: waId,
                role: 'member',
              },
              { onConflict: 'group_id,wa_id' }
            )
          }
        }

        syncedCount++
      }

      if (!nextCursor) break
      after = nextCursor
    }

    return NextResponse.json({ synced: syncedCount })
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
