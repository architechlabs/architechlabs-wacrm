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

export async function GET(_request: Request, context: RouteContext) {
  try {
    const ctx = await getCurrentAccount()
    if (!isAdminOrPlatformOwner(ctx.access)) {
      return NextResponse.json(
        { error: 'Only workspace admins and platform owners can view payment links' },
        { status: 403 }
      )
    }

    const { id } = await context.params
    const { data, error } = await ctx.supabase
      .from('line_payment_links')
      .select('*')
      .eq('account_id', ctx.accountId)
      .eq('whatsapp_config_id', id)
      .order('created_at', { ascending: false })
      .limit(20)

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 })
    }

    return NextResponse.json({ links: data ?? [] })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function POST(request: Request, context: RouteContext) {
  try {
    const ctx = await getCurrentAccount()
    if (!isAdminOrPlatformOwner(ctx.access)) {
      return NextResponse.json(
        { error: 'Only workspace admins and platform owners can create payment links' },
        { status: 403 }
      )
    }

    const keyId = process.env.RAZORPAY_KEY_ID?.trim()
    const keySecret = process.env.RAZORPAY_KEY_SECRET?.trim()
    if (!keyId || !keySecret) {
      return NextResponse.json(
        {
          error:
            'Razorpay API credentials (RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET) are not configured on this server.',
        },
        { status: 503 }
      )
    }

    const { id } = await context.params
    const { data: lineRow, error: lineErr } = await ctx.supabase
      .from('whatsapp_config')
      .select('id, display_phone_number, verified_name')
      .eq('id', id)
      .eq('account_id', ctx.accountId)
      .single()

    if (lineErr || !lineRow) {
      return NextResponse.json({ error: 'WhatsApp line not found' }, { status: 404 })
    }

    const body = await request.json()
    const amountInr = Number(body.amount_inr)
    if (!Number.isFinite(amountInr) || amountInr < 1) {
      return NextResponse.json(
        { error: 'Amount must be at least ₹1' },
        { status: 400 }
      )
    }
    const amountPaise = Math.round(amountInr * 100)

    const description =
      typeof body.description === 'string' && body.description.trim()
        ? body.description.trim().slice(0, 200)
        : `WhatsApp Messaging Billing (${lineRow.display_phone_number || lineRow.verified_name || id})`
    const customerName =
      typeof body.customer_name === 'string' && body.customer_name.trim()
        ? body.customer_name.trim().slice(0, 100)
        : undefined
    const customerPhone =
      typeof body.customer_phone === 'string' && body.customer_phone.trim()
        ? body.customer_phone.trim().slice(0, 20)
        : undefined
    const customerEmail =
      typeof body.customer_email === 'string' && body.customer_email.trim()
        ? body.customer_email.trim().slice(0, 120)
        : undefined

    const payload: Record<string, unknown> = {
      amount: amountPaise,
      currency: 'INR',
      description,
      notes: {
        account_id: ctx.accountId,
        whatsapp_config_id: id,
      },
    }
    if (customerName || customerPhone || customerEmail) {
      payload.customer = {
        ...(customerName ? { name: customerName } : {}),
        ...(customerPhone ? { contact: customerPhone } : {}),
        ...(customerEmail ? { email: customerEmail } : {}),
      }
    }

    const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64')
    const rzpRes = await fetch('https://api.razorpay.com/v1/payment_links', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Basic ${auth}`,
      },
      body: JSON.stringify(payload),
    })

    const rzpData = (await rzpRes.json().catch(() => null)) as {
      id?: string
      short_url?: string
      error?: { description?: string }
    } | null

    if (!rzpRes.ok || !rzpData?.id || !rzpData?.short_url) {
      return NextResponse.json(
        {
          error:
            rzpData?.error?.description ||
            `Razorpay API error (${rzpRes.status})`,
        },
        { status: 502 }
      )
    }

    const { data: saved, error: saveErr } = await ctx.supabase
      .from('line_payment_links')
      .insert({
        account_id: ctx.accountId,
        whatsapp_config_id: id,
        razorpay_link_id: rzpData.id,
        short_url: rzpData.short_url,
        amount_paise: amountPaise,
        currency: 'INR',
        description,
        customer_name: customerName ?? null,
        customer_phone: customerPhone ?? null,
        customer_email: customerEmail ?? null,
        status: 'created',
        created_by_user_id: ctx.userId,
      })
      .select('*')
      .single()

    if (saveErr || !saved) {
      return NextResponse.json(
        { error: saveErr?.message || 'Failed to save payment link' },
        { status: 500 }
      )
    }

    return NextResponse.json({ link: saved }, { status: 201 })
  } catch (err) {
    return toErrorResponse(err)
  }
}
