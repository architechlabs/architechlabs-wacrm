import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { getMediaUrl, downloadMedia } from '@/lib/whatsapp/meta-api'
import { decrypt } from '@/lib/whatsapp/encryption'
import { resolveWhatsAppConfig } from '@/lib/whatsapp/resolve-config'
import { supabaseAdmin } from '@/lib/flows/admin-client'

export async function GET(
  request: Request,
  { params }: { params: Promise<{ mediaId: string }> }
) {
  try {
    const { mediaId } = await params

    if (!mediaId) {
      return NextResponse.json(
        { error: 'Media ID is required' },
        { status: 400 }
      )
    }

    const supabase = await createClient()

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser()

    if (authError || !user) {
      return NextResponse.json(
        { error: 'Unauthorized' },
        { status: 401 }
      )
    }

    // Resolve the caller's account_id — whatsapp_config is one-per-
    // account post-multi-user, so a teammate fetching media for a
    // conversation in the shared inbox needs the account's config,
    // not their personal (non-existent) row.
    const { data: profile } = await supabase
      .from('profiles')
      .select('account_id')
      .eq('user_id', user.id)
      .maybeSingle()
    const accountId = profile?.account_id as string | undefined
    if (!accountId) {
      return NextResponse.json(
        { error: 'Your profile is not linked to an account.' },
        { status: 403 },
      )
    }

    const { data: mediaMessage } = await supabase
      .from('messages')
      .select('conversation_id')
      .like('media_url', `%/api/whatsapp/media/${mediaId}%`)
      .limit(1)
      .maybeSingle()

    let config = await resolveWhatsAppConfig(supabase, {
      accountId,
      conversationId: mediaMessage?.conversation_id ?? null,
    }).catch(() => null)

    // Chat-scoped assignee (migration 110): the message was visible through
    // RLS, but the line's whatsapp_config row is hidden without a line
    // grant — resolve that conversation's line server-side.
    if (!config && mediaMessage?.conversation_id) {
      const { data: conv } = await supabase
        .from('conversations')
        .select('whatsapp_config_id')
        .eq('id', mediaMessage.conversation_id)
        .maybeSingle()
      const lineId = (conv as { whatsapp_config_id?: string | null } | null)
        ?.whatsapp_config_id
      if (lineId) {
        config = await resolveWhatsAppConfig(supabaseAdmin(), {
          accountId,
          configId: lineId,
        }).catch(() => null)
      }
    }

    if (!config) {
      return NextResponse.json(
        { error: 'WhatsApp not configured' },
        { status: 400 }
      )
    }

    const accessToken = decrypt(config.access_token)

    // Get the download URL from Meta
    const mediaInfo = await getMediaUrl({ mediaId, accessToken })

    // Download the binary data
    const { buffer, contentType } = await downloadMedia({
      downloadUrl: mediaInfo.url,
      accessToken,
    })

    return new Response(new Uint8Array(buffer), {
      status: 200,
      headers: {
        'Content-Type': contentType || mediaInfo.mimeType || 'application/octet-stream',
        'Cache-Control': 'public, max-age=86400',
      },
    })
  } catch (error) {
    console.error('Error in WhatsApp media GET:', error)
    return NextResponse.json(
      { error: 'Failed to fetch media' },
      { status: 500 }
    )
  }
}
