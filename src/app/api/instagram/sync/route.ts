import { NextResponse } from 'next/server';
import { createClient as createAdminClient } from '@supabase/supabase-js';
import { requirePermission, toErrorResponse } from '@/lib/auth/account';
import { decrypt } from '@/lib/whatsapp/encryption';
import {
  getInstagramUserProfile,
  InstagramApiError,
  listInstagramConversations,
} from '@/lib/instagram/api';
import type { InstagramMessageContentType } from '@/types/instagram';

export const maxDuration = 60;

function adminClient() {
  return createAdminClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
}

export async function POST() {
  try {
    const { accountId } = await requirePermission('instagram.view');
    const admin = adminClient();

    const { data: config } = await admin
      .from('instagram_config')
      .select('id, account_id, ig_user_id, access_token, status')
      .eq('account_id', accountId)
      .eq('status', 'connected')
      .maybeSingle();

    if (!config) {
      return NextResponse.json(
        { error: 'Instagram account is not connected' },
        { status: 400 }
      );
    }

    const accessToken = decrypt(config.access_token);
    const remoteConversations = await listInstagramConversations({
      accessToken,
      limit: 25,
      messagesLimit: 25,
    });

    let syncedConversations = 0;
    let syncedMessages = 0;

    for (const conv of remoteConversations) {
      const participants = conv.participants?.data ?? [];
      const other = participants.find((p) => p.id !== config.ig_user_id);
      if (!other?.id) continue;

      let { data: contact } = await admin
        .from('instagram_contacts')
        .select('id, igsid, username, name, profile_picture_url')
        .eq('account_id', accountId)
        .eq('igsid', other.id)
        .maybeSingle();

      if (!contact) {
        const profile = await getInstagramUserProfile(other.id, accessToken);
        const { data: created, error: contactErr } = await admin
          .from('instagram_contacts')
          .upsert(
            {
              account_id: accountId,
              igsid: other.id,
              username: profile?.username ?? other.username ?? null,
              name: profile?.name ?? other.name ?? null,
              profile_picture_url: profile?.profilePictureUrl ?? null,
              updated_at: new Date().toISOString(),
            },
            { onConflict: 'account_id,igsid' }
          )
          .select('id, igsid, username, name, profile_picture_url')
          .single();

        if (contactErr || !created) continue;
        contact = created;
      }

      const msgs = [...(conv.messages?.data ?? [])].reverse();
      let latestAt: string | null = conv.updated_time ?? null;
      let latestPreview: string | null = null;
      let latestInboundAt: string | null = null;

      const { data: localConv, error: convErr } = await admin
        .from('instagram_conversations')
        .upsert(
          {
            account_id: accountId,
            instagram_config_id: config.id,
            contact_id: contact.id,
            status: 'open',
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'account_id,instagram_config_id,contact_id' }
        )
        .select('id')
        .single();

      if (convErr || !localConv) continue;
      syncedConversations += 1;

      for (const m of msgs) {
        const isOutbound = m.from?.id === config.ig_user_id;
        const direction = isOutbound ? 'outbound' : 'inbound';
        const firstAtt = m.attachments?.data?.[0];

        let contentType: InstagramMessageContentType = 'text';
        let mediaUrl: string | null = null;
        const contentText = m.message?.trim() ? m.message : null;

        if (firstAtt?.image_data?.url) {
          contentType = 'image';
          mediaUrl = firstAtt.image_data.url;
        } else if (firstAtt?.video_data?.url) {
          contentType = 'video';
          mediaUrl = firstAtt.video_data.url;
        } else if (firstAtt?.file_url) {
          contentType = firstAtt.mime_type?.startsWith('audio/')
            ? 'audio'
            : 'file';
          mediaUrl = firstAtt.file_url;
        } else if (!contentText) {
          contentType = 'unsupported';
        }

        const createdIso = m.created_time
          ? new Date(m.created_time).toISOString()
          : new Date().toISOString();

        const { error: msgErr } = await admin.from('instagram_messages').insert({
          account_id: accountId,
          conversation_id: localConv.id,
          ig_message_id: m.id,
          direction,
          content_type: contentType,
          content_text: contentText,
          media_url: mediaUrl,
          media_mime_type: firstAtt?.mime_type ?? null,
          status: direction === 'inbound' ? 'delivered' : 'sent',
          created_at: createdIso,
        });

        if (!msgErr) {
          syncedMessages += 1;
        }

        latestAt = createdIso;
        latestPreview =
          contentText?.slice(0, 140) ||
          (contentType === 'image'
            ? 'Photo'
            : contentType === 'video'
              ? 'Video'
              : contentType === 'audio'
                ? 'Audio'
                : 'Attachment');
        if (direction === 'inbound') {
          latestInboundAt = createdIso;
        }
      }

      if (latestAt || latestPreview || latestInboundAt) {
        const update: Record<string, unknown> = {
          updated_at: new Date().toISOString(),
        };
        if (latestAt) update.last_message_at = latestAt;
        if (latestPreview) update.last_message_preview = latestPreview;
        if (latestInboundAt) update.last_inbound_at = latestInboundAt;

        await admin
          .from('instagram_conversations')
          .update(update)
          .eq('id', localConv.id);
      }
    }

    return NextResponse.json({
      success: true,
      syncedConversations,
      syncedMessages,
    });
  } catch (err) {
    if (err instanceof InstagramApiError) {
      return NextResponse.json(
        { error: err.message },
        { status: err.status >= 400 && err.status < 500 ? err.status : 502 }
      );
    }
    return toErrorResponse(err);
  }
}
