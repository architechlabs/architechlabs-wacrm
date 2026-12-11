import { NextResponse, after } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { decrypt } from '@/lib/whatsapp/encryption';
import { verifyInstagramWebhookSignature } from '@/lib/instagram/webhook-signature';
import {
  getInstagramMediaContext,
  getInstagramUserProfile,
} from '@/lib/instagram/api';
import {
  extractCommentEvents,
  isOwnComment,
  type ExtractedCommentEvent,
  type InstagramCommentValue,
} from '@/lib/instagram/comments-webhook';
import { mirrorInstagramInboundMedia } from '@/lib/instagram/media';
import type { InstagramMessageContentType } from '@/types/instagram';

export const maxDuration = 60;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _adminClient: any = null;
function supabaseAdmin() {
  if (!_adminClient) {
    _adminClient = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    );
  }
  return _adminClient;
}

interface InstagramAttachment {
  type: string;
  payload?: { url?: string };
}

interface InstagramMessagingEvent {
  sender?: { id?: string };
  recipient?: { id?: string };
  timestamp?: number;
  message?: {
    mid?: string;
    text?: string;
    is_echo?: boolean;
    attachments?: InstagramAttachment[];
  };
}

interface InstagramWebhookChange {
  field?: string;
  value?: InstagramCommentValue;
}

interface InstagramWebhookEntry {
  id: string;
  time?: number;
  messaging?: InstagramMessagingEvent[];
  changes?: InstagramWebhookChange[];
  // Flat shape: some deliveries put field/value directly on the entry
  field?: string;
  value?: InstagramCommentValue;
}

interface InstagramWebhookPayload {
  object?: string;
  entry?: InstagramWebhookEntry[];
}

function mapAttachmentType(type: string): InstagramMessageContentType {
  if (type === 'image') return 'image';
  if (type === 'video') return 'video';
  if (type === 'audio') return 'audio';
  if (type === 'file') return 'file';
  return 'unsupported';
}

function previewForMessage(
  contentType: InstagramMessageContentType,
  text: string | null
): string {
  if (text && text.trim()) return text.trim().slice(0, 140);
  if (contentType === 'image') return 'Photo';
  if (contentType === 'video') return 'Video';
  if (contentType === 'audio') return 'Audio';
  if (contentType === 'file') return 'Attachment';
  return 'Unsupported message';
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const mode = searchParams.get('hub.mode');
  const challenge = searchParams.get('hub.challenge');
  const verifyToken = searchParams.get('hub.verify_token');

  if (mode !== 'subscribe' || !challenge || !verifyToken) {
    return NextResponse.json(
      { error: 'Missing verification parameters' },
      { status: 400 }
    );
  }

  const expected = process.env.META_WEBHOOK_VERIFY_TOKEN;
  if (expected && verifyToken === expected) {
    return new Response(challenge, {
      status: 200,
      headers: { 'Content-Type': 'text/plain' },
    });
  }

  return NextResponse.json(
    { error: 'Verification token mismatch' },
    { status: 403 }
  );
}

export async function POST(request: Request) {
  const rawBody = await request.text();
  const signature = request.headers.get('x-hub-signature-256');

  if (!verifyInstagramWebhookSignature(rawBody, signature)) {
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 });
  }

  let payload: InstagramWebhookPayload;
  try {
    payload = JSON.parse(rawBody) as InstagramWebhookPayload;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }

  if (payload.object !== 'instagram' || !Array.isArray(payload.entry)) {
    return NextResponse.json({ received: true });
  }

  after(async () => {
    try {
      await processInstagramEntries(payload.entry ?? []);
    } catch (err) {
      console.error('[instagram-webhook] async processing error:', err);
    }
  });

  return NextResponse.json({ received: true });
}

async function processInstagramEntries(entries: InstagramWebhookEntry[]) {
  const admin = supabaseAdmin();

  // Comment events (both shapes normalized by extractCommentEvents)
  const commentEvents = extractCommentEvents(entries);
  if (commentEvents.length > 0) {
    try {
      await processCommentEvents(commentEvents);
    } catch (err) {
      console.error('[instagram-webhook] comment processing error:', err);
    }
  }

  for (const entry of entries) {
    const igUserId = entry.id;
    if (!igUserId || !Array.isArray(entry.messaging)) continue;

    const { data: config } = await admin
      .from('instagram_config')
      .select('id, account_id, ig_user_id, access_token, status')
      .eq('ig_user_id', igUserId)
      .eq('status', 'connected')
      .maybeSingle();

    if (!config) continue;

    let accessToken: string | null = null;
    try {
      accessToken = decrypt(config.access_token);
    } catch {
      console.error('[instagram-webhook] failed to decrypt access token');
      continue;
    }

    for (const event of entry.messaging) {
      const msg = event.message;
      if (!msg?.mid) continue;

      const isEcho = Boolean(msg.is_echo);
      const direction = isEcho ? 'outbound' : 'inbound';
      const customerIgsid = isEcho ? event.recipient?.id : event.sender?.id;
      if (!customerIgsid) continue;

      // 1. Find or create contact
      let { data: contact } = await admin
        .from('instagram_contacts')
        .select('id, igsid, username, name, profile_picture_url')
        .eq('account_id', config.account_id)
        .eq('igsid', customerIgsid)
        .maybeSingle();

      if (!contact) {
        const profile = accessToken
          ? await getInstagramUserProfile(customerIgsid, accessToken)
          : null;

        const { data: created, error: contactErr } = await admin
          .from('instagram_contacts')
          .upsert(
            {
              account_id: config.account_id,
              igsid: customerIgsid,
              username: profile?.username ?? null,
              name: profile?.name ?? null,
              profile_picture_url: profile?.profilePictureUrl ?? null,
              updated_at: new Date().toISOString(),
            },
            { onConflict: 'account_id,igsid' }
          )
          .select('id, igsid, username, name, profile_picture_url')
          .single();

        if (contactErr || !created) {
          console.error('[instagram-webhook] contact upsert error:', contactErr);
          continue;
        }
        contact = created;
      }

      // 2. Find or create conversation
      const msgIso = event.timestamp
        ? new Date(
            event.timestamp > 1e12 ? event.timestamp : event.timestamp * 1000
          ).toISOString()
        : new Date().toISOString();

      let contentType: InstagramMessageContentType = 'text';
      let contentText: string | null = msg.text ?? null;
      let mediaUrl: string | null = null;
      let mediaMimeType: string | null = null;

      const firstAttachment = msg.attachments?.[0];
      if (firstAttachment) {
        contentType = mapAttachmentType(firstAttachment.type);
        const rawMediaUrl = firstAttachment.payload?.url ?? null;
        if (rawMediaUrl) {
          const mirrored = await mirrorInstagramInboundMedia({
            storage: admin.storage,
            accountId: config.account_id,
            messageId: msg.mid,
            mediaUrl: rawMediaUrl,
            contentTypeHint: contentType,
          });
          mediaUrl = mirrored?.publicUrl ?? rawMediaUrl;
          mediaMimeType = mirrored?.mimeType ?? null;
        }
      } else if (!contentText) {
        contentType = 'unsupported';
      }

      const preview = previewForMessage(contentType, contentText);

      let { data: conversation } = await admin
        .from('instagram_conversations')
        .select('id, unread_count, status')
        .eq('account_id', config.account_id)
        .eq('instagram_config_id', config.id)
        .eq('contact_id', contact.id)
        .maybeSingle();

      if (!conversation) {
        const { data: createdConv, error: convErr } = await admin
          .from('instagram_conversations')
          .upsert(
            {
              account_id: config.account_id,
              instagram_config_id: config.id,
              contact_id: contact.id,
              status: 'open',
              last_message_at: msgIso,
              last_message_preview: preview,
              last_inbound_at: direction === 'inbound' ? msgIso : null,
              unread_count: direction === 'inbound' ? 1 : 0,
              updated_at: new Date().toISOString(),
            },
            { onConflict: 'account_id,instagram_config_id,contact_id' }
          )
          .select('id, unread_count, status')
          .single();

        if (convErr || !createdConv) {
          console.error('[instagram-webhook] conversation upsert error:', convErr);
          continue;
        }
        conversation = createdConv;
      }

      // 3. Insert message (deduped by ig_message_id)
      const { error: msgErr } = await admin.from('instagram_messages').insert({
        account_id: config.account_id,
        conversation_id: conversation.id,
        ig_message_id: msg.mid,
        direction,
        content_type: contentType,
        content_text: contentText,
        media_url: mediaUrl,
        media_mime_type: mediaMimeType,
        status: direction === 'inbound' ? 'delivered' : 'sent',
        created_at: msgIso,
      });

      if (msgErr) {
        // 23505 = unique_violation (duplicate webhook delivery) — skip safely
        if (msgErr.code === '23505') continue;
        console.error('[instagram-webhook] message insert error:', msgErr);
        continue;
      }

      // 4. Update conversation metadata
      const convUpdate: Record<string, unknown> = {
        last_message_at: msgIso,
        last_message_preview: preview,
        updated_at: new Date().toISOString(),
      };
      if (direction === 'inbound') {
        convUpdate.last_inbound_at = msgIso;
        convUpdate.unread_count = (conversation.unread_count ?? 0) + 1;
        if (conversation.status === 'closed') {
          convUpdate.status = 'open';
        }
      }

      await admin
        .from('instagram_conversations')
        .update(convUpdate)
        .eq('id', conversation.id);
    }
  }
}

async function processCommentEvents(events: ExtractedCommentEvent[]) {
  const admin = supabaseAdmin();

  // Group by IG professional account — almost always a single one
  const byIgUser = new Map<string, ExtractedCommentEvent[]>();
  for (const event of events) {
    const list = byIgUser.get(event.igUserId) ?? [];
    list.push(event);
    byIgUser.set(event.igUserId, list);
  }

  for (const [igUserId, userEvents] of byIgUser) {
    const { data: config } = await admin
      .from('instagram_config')
      .select('id, account_id, ig_user_id, username, access_token, status')
      .eq('ig_user_id', igUserId)
      .eq('status', 'connected')
      .maybeSingle();

    if (!config) continue;

    let accessToken: string | null = null;
    try {
      accessToken = decrypt(config.access_token);
    } catch {
      console.error('[instagram-webhook] failed to decrypt access token');
    }

    for (const event of userEvents) {
      if (!event.mediaId) continue;

      const commentedAt = event.notifiedAtMs
        ? new Date(event.notifiedAtMs).toISOString()
        : new Date().toISOString();

      // Own comments also arrive via webhook — detect via self flag or
      // matching username as a fallback (from.id is sometimes omitted).
      const isOwn = isOwnComment(event, config.username ?? null);

      // 1. Upsert the media cache row, fetching context once on first sight
      let { data: media } = await admin
        .from('instagram_media')
        .select('id, unread_count')
        .eq('instagram_config_id', config.id)
        .eq('ig_media_id', event.mediaId)
        .maybeSingle();

      if (!media) {
        const context = accessToken
          ? await getInstagramMediaContext(event.mediaId, accessToken)
          : null;

        const { data: upserted, error: mediaErr } = await admin
          .from('instagram_media')
          .upsert(
            {
              account_id: config.account_id,
              instagram_config_id: config.id,
              ig_media_id: event.mediaId,
              media_product_type: event.mediaProductType,
              caption: context?.caption ?? null,
              media_url: context?.mediaUrl ?? null,
              thumbnail_url: context?.thumbnailUrl ?? null,
              permalink: context?.permalink ?? null,
              media_timestamp: context?.timestamp ?? null,
              updated_at: new Date().toISOString(),
            },
            { onConflict: 'instagram_config_id,ig_media_id' }
          )
          .select('id, unread_count')
          .single();

        if (mediaErr || !upserted) {
          console.error('[instagram-webhook] media upsert error:', mediaErr);
          continue;
        }
        media = upserted;
      }

      // 2. Insert the comment (deduped by ig_comment_id per config)
      const { error: commentErr } = await admin
        .from('instagram_comments')
        .insert({
          account_id: config.account_id,
          instagram_config_id: config.id,
          media_id: media.id,
          ig_comment_id: event.commentId,
          parent_ig_comment_id: event.parentCommentId,
          from_igsid: event.fromIgsid,
          from_username: event.fromUsername,
          text: event.text,
          commented_at: commentedAt,
          is_own: isOwn,
        });

      if (commentErr) {
        // 23505 = unique_violation (duplicate webhook delivery) — skip
        if (commentErr.code === '23505') continue;
        console.error('[instagram-webhook] comment insert error:', commentErr);
        continue;
      }

      // 3. Update media activity metadata
      const preview = (event.text ?? '').trim().slice(0, 140) || 'Comment';
      const mediaUpdate: Record<string, unknown> = {
        last_comment_at: commentedAt,
        last_comment_preview: preview,
        updated_at: new Date().toISOString(),
      };
      if (!isOwn) {
        mediaUpdate.unread_count = (media.unread_count ?? 0) + 1;
      }

      await admin
        .from('instagram_media')
        .update(mediaUpdate)
        .eq('id', media.id);
    }
  }
}
