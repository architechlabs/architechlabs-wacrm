import { NextResponse } from 'next/server';
import { createClient as createAdminClient } from '@supabase/supabase-js';
import { requirePermission, toErrorResponse } from '@/lib/auth/account';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';
import { decrypt } from '@/lib/whatsapp/encryption';
import {
  InstagramApiError,
  isWithin24HourWindow,
  sendInstagramMediaMessage,
  sendInstagramTextMessage,
  type InstagramMediaType,
} from '@/lib/instagram/api';

const VALID_MEDIA_TYPES = new Set<InstagramMediaType>([
  'image',
  'video',
  'audio',
]);

function adminClient() {
  return createAdminClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
}

export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requirePermission('instagram.send');

    const limit = checkRateLimit(`ig-send:${userId}`, RATE_LIMITS.send);
    if (!limit.success) {
      return rateLimitResponse(limit);
    }

    const body = await request.json().catch(() => null);
    const conversationId =
      typeof body?.conversation_id === 'string' ? body.conversation_id.trim() : '';
    const messageType =
      typeof body?.message_type === 'string' ? body.message_type.trim() : 'text';
    const contentText =
      typeof body?.content_text === 'string' ? body.content_text.trim() : '';
    const mediaUrl =
      typeof body?.media_url === 'string' ? body.media_url.trim() : '';
    const mediaMimeType =
      typeof body?.media_mime_type === 'string'
        ? body.media_mime_type.trim()
        : null;

    if (!conversationId) {
      return NextResponse.json(
        { error: 'conversation_id is required' },
        { status: 400 }
      );
    }

    if (messageType === 'text' && !contentText) {
      return NextResponse.json(
        { error: 'Message text cannot be empty' },
        { status: 400 }
      );
    }

    if (
      messageType !== 'text' &&
      (!VALID_MEDIA_TYPES.has(messageType as InstagramMediaType) || !mediaUrl)
    ) {
      return NextResponse.json(
        { error: 'Valid media type (image, video, audio) and media_url are required' },
        { status: 400 }
      );
    }

    const { data: conversation, error: convErr } = await supabase
      .from('instagram_conversations')
      .select(
        'id, account_id, instagram_config_id, last_inbound_at, contact:instagram_contacts(id, igsid)'
      )
      .eq('id', conversationId)
      .eq('account_id', accountId)
      .maybeSingle();

    if (convErr || !conversation) {
      return NextResponse.json(
        { error: 'Conversation not found' },
        { status: 404 }
      );
    }

    if (!isWithin24HourWindow(conversation.last_inbound_at)) {
      return NextResponse.json(
        {
          error:
            'The 24-hour Instagram messaging window has expired. You can reply once the customer sends a new message.',
        },
        { status: 400 }
      );
    }

    // Read encrypted access token with service role
    const { data: config } = await adminClient()
      .from('instagram_config')
      .select('id, ig_user_id, access_token, status')
      .eq('id', conversation.instagram_config_id)
      .eq('account_id', accountId)
      .maybeSingle();

    if (!config || config.status !== 'connected') {
      return NextResponse.json(
        { error: 'Instagram account is not connected' },
        { status: 400 }
      );
    }

    const contactRow = Array.isArray(conversation.contact)
      ? conversation.contact[0]
      : conversation.contact;
    const recipientIgsid = (contactRow as { igsid?: string } | null)?.igsid;
    if (!recipientIgsid) {
      return NextResponse.json(
        { error: 'Instagram recipient not found' },
        { status: 400 }
      );
    }

    const accessToken = decrypt(config.access_token);

    let result: { messageId: string };
    try {
      if (messageType === 'text') {
        result = await sendInstagramTextMessage({
          igUserId: config.ig_user_id,
          recipientIgsid,
          text: contentText,
          accessToken,
        });
      } else {
        result = await sendInstagramMediaMessage({
          igUserId: config.ig_user_id,
          recipientIgsid,
          type: messageType as InstagramMediaType,
          mediaUrl,
          accessToken,
        });
      }
    } catch (err) {
      if (err instanceof InstagramApiError) {
        return NextResponse.json(
          { error: err.message },
          { status: err.status >= 400 && err.status < 500 ? err.status : 502 }
        );
      }
      throw err;
    }

    const now = new Date().toISOString();
    const preview =
      messageType === 'text'
        ? contentText.slice(0, 140)
        : messageType === 'image'
          ? 'Photo'
          : messageType === 'video'
            ? 'Video'
            : 'Audio';

    const { data: savedMessage, error: insertErr } = await supabase
      .from('instagram_messages')
      .insert({
        account_id: accountId,
        conversation_id: conversation.id,
        ig_message_id: result.messageId || null,
        direction: 'outbound',
        content_type: messageType,
        content_text: messageType === 'text' ? contentText : null,
        media_url: messageType === 'text' ? null : mediaUrl,
        media_mime_type: messageType === 'text' ? null : mediaMimeType,
        status: 'sent',
        sent_by_user_id: userId,
        created_at: now,
      })
      .select('*')
      .single();

    if (insertErr) {
      return NextResponse.json({ error: insertErr.message }, { status: 500 });
    }

    await supabase
      .from('instagram_conversations')
      .update({
        last_message_at: now,
        last_message_preview: preview,
        unread_count: 0,
        updated_at: now,
      })
      .eq('id', conversation.id);

    return NextResponse.json({ message: savedMessage });
  } catch (err) {
    return toErrorResponse(err);
  }
}
