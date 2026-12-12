import { NextResponse } from 'next/server'
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'

interface RouteContext {
  params: Promise<{ id: string }>
}

function isAdminOrPlatformOwner(access: {
  isPlatformOwner?: boolean
  membership?: { membership_role?: string | null } | null
}): boolean {
  if (access.isPlatformOwner) return true
  const role = access.membership?.membership_role
  return role === 'owner' || role === 'admin'
}

export async function POST(request: Request, context: RouteContext) {
  try {
    const ctx = await getCurrentAccount()
    if (!isAdminOrPlatformOwner(ctx.access)) {
      return NextResponse.json(
        { error: 'Only workspace admins and platform owners can manage line payments' },
        { status: 403 }
      )
    }

    const { id } = await context.params
    const body = await request.json()
    const paused = Boolean(body.paused)
    const reason =
      typeof body.reason === 'string' && body.reason.trim()
        ? body.reason.trim().slice(0, 240)
        : null

    const { data, error } = await ctx.supabase
      .from('whatsapp_config')
      .update({
        billing_paused: paused,
        billing_paused_at: paused ? new Date().toISOString() : null,
        billing_pause_reason: paused ? reason : null,
      })
      .eq('id', id)
      .eq('account_id', ctx.accountId)
      .select('id, billing_paused, billing_paused_at, billing_pause_reason')
      .single()

    if (error || !data) {
      return NextResponse.json(
        { error: error?.message || 'WhatsApp line not found' },
        { status: error ? 500 : 404 }
      )
    }

    return NextResponse.json({
      id: data.id,
      billingPaused: Boolean(data.billing_paused),
      billingPauseReason: data.billing_pause_reason ?? null,
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}
