import { NextResponse } from 'next/server';
import { requirePermission, toErrorResponse } from '@/lib/auth/account';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';
import {
  LINKEDIN_COMMENT_MAX_CHARS,
  LinkedInApiError,
  createOrganizationComment,
} from '@/lib/linkedin/api';
import { linkedinAdmin } from '@/lib/linkedin/admin-client';
import {
  LinkedInReauthRequiredError,
  withValidLinkedInToken,
  type LinkedInStoredConfig,
} from '@/lib/linkedin/tokens';

export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requirePermission(
      'linkedin.comments'
    );

    const limit = checkRateLimit(
      `linkedin-reply:${userId}`,
      RATE_LIMITS.linkedinReply
    );
    if (!limit.success) {
      return rateLimitResponse(limit);
    }

    const body = await request.json().catch(() => null);
    const commentId =
      typeof body?.comment_id === 'string' ? body.comment_id.trim() : '';
    const message = typeof body?.message === 'string' ? body.message.trim() : '';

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
    if (message.length > LINKEDIN_COMMENT_MAX_CHARS) {
      return NextResponse.json(
        {
          error: `LinkedIn comment replies are limited to ${LINKEDIN_COMMENT_MAX_CHARS} characters`,
        },
        { status: 400 }
      );
    }

    const { data: parentComment, error: commentErr } = await supabase
      .from('linkedin_comments')
      .select(
        'id, account_id, linkedin_config_id, post_id, comment_urn'
      )
      .eq('id', commentId)
      .eq('account_id', accountId)
      .maybeSingle();

    if (commentErr || !parentComment) {
      return NextResponse.json(
        { error: 'Comment not found' },
        { status: 404 }
      );
    }

    const { data: postRow, error: postErr } = await supabase
      .from('linkedin_posts')
      .select('post_urn')
      .eq('id', parentComment.post_id)
      .eq('account_id', accountId)
      .maybeSingle();

    if (postErr || !postRow?.post_urn) {
      return NextResponse.json({ error: 'Post not found' }, { status: 404 });
    }

    const admin = linkedinAdmin();
    const { data: config, error: configError } = await admin
      .from('linkedin_config')
      .select('*')
      .eq('id', parentComment.linkedin_config_id)
      .eq('account_id', accountId)
      .maybeSingle();

    if (
      configError ||
      !config ||
      config.status !== 'connected' ||
      !config.organization_urn
    ) {
      return NextResponse.json(
        { error: 'LinkedIn is not connected' },
        { status: 400 }
      );
    }

    const organizationUrn = config.organization_urn as string;
    const result = await withValidLinkedInToken(
      admin,
      config as LinkedInStoredConfig,
      (accessToken) =>
        createOrganizationComment({
          postUrn: postRow.post_urn as string,
          organizationUrn,
          text: message,
          accessToken,
          parentCommentUrn: parentComment.comment_urn as string,
        })
    );

    const now = new Date().toISOString();
    const row = {
      account_id: accountId,
      linkedin_config_id: parentComment.linkedin_config_id,
      post_id: parentComment.post_id,
      comment_urn: result.commentUrn,
      parent_comment_urn: parentComment.comment_urn,
      actor_urn: organizationUrn,
      actor_name: config.page_name ?? null,
      text: message,
      commented_at: now,
      is_own: true,
    };

    const { data: savedReply, error: insertErr } = await supabase
      .from('linkedin_comments')
      .upsert(row, { onConflict: 'linkedin_config_id,comment_urn' })
      .select('*')
      .single();

    if (insertErr || !savedReply) {
      console.error(
        '[linkedin-comment-reply] failed to persist reply:',
        insertErr?.message ?? 'unknown'
      );
      return NextResponse.json(
        { error: 'Reply posted on LinkedIn but could not be saved locally' },
        { status: 500 }
      );
    }

    return NextResponse.json({ success: true, comment: savedReply });
  } catch (err) {
    if (err instanceof LinkedInReauthRequiredError) {
      return NextResponse.json({ error: err.message }, { status: 401 });
    }
    if (err instanceof LinkedInApiError) {
      const status =
        err.status === 429
          ? 429
          : err.status >= 400 && err.status < 500
            ? err.status
            : 502;
      return NextResponse.json({ error: err.message }, { status });
    }
    return toErrorResponse(err);
  }
}
