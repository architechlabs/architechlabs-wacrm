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
  replyToInstagramComment,
} from '@/lib/instagram/api';

function adminClient() {
  return createAdminClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
}

export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requirePermission(
      'instagram.send'
    );

    const limit = checkRateLimit(`ig-comment-reply:${userId}`, RATE_LIMITS.send);
    if (!limit.success) {
      return rateLimitResponse(limit);
    }

    const body = await request.json().catch(() => null);
    const commentId =
      typeof body?.comment_id === 'string' ? body.comment_id.trim() : '';
    const message =
      typeof body?.message === 'string' ? body.message.trim() : '';

    if (!commentId) {
      return NextResponse.json(
        { error: 'comment_id is required' },
        { status: 400 }
      );
    }
    if (!message) {
      return NextResponse.json(
        { error: 'Reply text cannot be empty' },
        { status: 400 }
      );
    }
    if (message.length > 2200) {
      return NextResponse.json(
        { error: 'Instagram comment replies are limited to 2,200 characters' },
        { status: 400 }
      );
    }

    // Load the parent comment (RLS-scoped to the caller's account)
    const { data: parentComment, error: commentErr } = await supabase
      .from('instagram_comments')
      .select('id, account_id, instagram_config_id, media_id, ig_comment_id')
      .eq('id', commentId)
      .eq('account_id', accountId)
      .maybeSingle();

    if (commentErr || !parentComment) {
      return NextResponse.json(
        { error: 'Comment not found' },
        { status: 404 }
      );
    }

    // Replying to a reply keeps the thread flat — Instagram nests replies
    // under the top-level comment either way, but we key threading off the
    // exact parent for accurate display.
    const { data: config } = await adminClient()
      .from('instagram_config')
      .select('id, ig_user_id, access_token, status')
      .eq('id', parentComment.instagram_config_id)
      .eq('account_id', accountId)
      .maybeSingle();

    if (!config || config.status !== 'connected') {
      return NextResponse.json(
        { error: 'Instagram account is not connected' },
        { status: 400 }
      );
    }

    const accessToken = decrypt(config.access_token);

    let result: { commentId: string };
    try {
      result = await replyToInstagramComment({
        igCommentId: parentComment.ig_comment_id,
        message,
        accessToken,
      });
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

    // Persist the reply as an own comment. The webhook may also deliver it —
    // the unique (instagram_config_id, ig_comment_id) constraint dedupes.
    const { data: savedReply, error: insertErr } = await supabase
      .from('instagram_comments')
      .insert({
        account_id: accountId,
        instagram_config_id: parentComment.instagram_config_id,
        media_id: parentComment.media_id,
        ig_comment_id: result.commentId,
        parent_ig_comment_id: parentComment.ig_comment_id,
        from_username: null,
        text: message,
        commented_at: now,
        is_own: true,
        read_at: now,
      })
      .select('*')
      .single();

    if (insertErr) {
      // 23505 = webhook beat us to it — still a success for the caller
      if (insertErr.code !== '23505') {
        return NextResponse.json({ error: insertErr.message }, { status: 500 });
      }
    }

    await supabase
      .from('instagram_media')
      .update({
        last_comment_at: now,
        last_comment_preview: message.slice(0, 140),
        updated_at: now,
      })
      .eq('id', parentComment.media_id);

    return NextResponse.json({ comment: savedReply ?? null });
  } catch (err) {
    return toErrorResponse(err);
  }
}
