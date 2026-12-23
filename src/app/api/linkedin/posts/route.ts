import { NextResponse } from 'next/server';
import { requirePermission, toErrorResponse } from '@/lib/auth/account';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';
import {
  LINKEDIN_IMAGE_MAX_BYTES,
  LINKEDIN_IMAGE_MIME_TYPES,
  LINKEDIN_PERMALINK_PREFIX,
  LINKEDIN_POST_MAX_CHARS,
  LinkedInApiError,
  createOrganizationPost,
  initializeImageUpload,
  uploadImageBytes,
} from '@/lib/linkedin/api';
import { linkedinAdmin } from '@/lib/linkedin/admin-client';
import {
  LinkedInReauthRequiredError,
  withValidLinkedInToken,
  type LinkedInStoredConfig,
} from '@/lib/linkedin/tokens';

const ALLOWED_IMAGE_TYPES = new Set<string>(LINKEDIN_IMAGE_MIME_TYPES);

export async function POST(request: Request) {
  try {
    const { accountId, userId } = await requirePermission('linkedin.publish');

    const limit = checkRateLimit(
      `linkedin-publish:${userId}`,
      RATE_LIMITS.linkedinPublish
    );
    if (!limit.success) {
      return rateLimitResponse(limit);
    }

    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return NextResponse.json({ error: 'Invalid form data' }, { status: 400 });
    }

    const rawCommentary = form.get('commentary');
    const commentary =
      typeof rawCommentary === 'string' ? rawCommentary.trim() : '';
    if (!commentary) {
      return NextResponse.json(
        { error: 'Post text is required' },
        { status: 400 }
      );
    }
    if (commentary.length > LINKEDIN_POST_MAX_CHARS) {
      return NextResponse.json(
        {
          error: `LinkedIn posts are limited to ${LINKEDIN_POST_MAX_CHARS} characters`,
        },
        { status: 400 }
      );
    }

    const image = form.get('image');
    let imageBytes: Uint8Array | null = null;
    let imageMimeType: string | null = null;
    if (image !== null && image !== undefined && image !== '') {
      if (!(image instanceof Blob) || image.size === 0) {
        return NextResponse.json(
          { error: 'Invalid image file' },
          { status: 400 }
        );
      }
      if (image.size > LINKEDIN_IMAGE_MAX_BYTES) {
        return NextResponse.json(
          { error: 'Image is too large (maximum 5 MB)' },
          { status: 413 }
        );
      }
      const mime = (image.type || '').split(';')[0]?.trim().toLowerCase() ?? '';
      if (!ALLOWED_IMAGE_TYPES.has(mime)) {
        return NextResponse.json(
          { error: 'Image must be a JPG, PNG or GIF file' },
          { status: 415 }
        );
      }
      imageBytes = new Uint8Array(await image.arrayBuffer());
      imageMimeType = mime;
    }

    const admin = linkedinAdmin();
    const { data: config, error: configError } = await admin
      .from('linkedin_config')
      .select('*')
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
    const created = await withValidLinkedInToken(
      admin,
      config as LinkedInStoredConfig,
      async (accessToken) => {
        let imageUrn: string | null = null;
        if (imageBytes && imageMimeType) {
          const upload = await initializeImageUpload({
            organizationUrn,
            fileSizeBytes: imageBytes.byteLength,
            accessToken,
          });
          await uploadImageBytes({
            uploadUrl: upload.uploadUrl,
            bytes: imageBytes,
            contentType: imageMimeType,
            accessToken,
          });
          imageUrn = upload.imageUrn;
        }
        const { postUrn } = await createOrganizationPost({
          organizationUrn,
          commentary,
          accessToken,
          imageUrn,
        });
        return { postUrn, imageUrn };
      }
    );

    const now = new Date().toISOString();
    const postRow = {
      account_id: accountId,
      linkedin_config_id: config.id,
      post_urn: created.postUrn,
      author_urn: organizationUrn,
      commentary,
      content_type: created.imageUrn ? 'image' : 'text',
      visibility: 'PUBLIC',
      permalink: `${LINKEDIN_PERMALINK_PREFIX}${created.postUrn}/`,
      media_urn: created.imageUrn,
      lifecycle_state: 'PUBLISHED',
      source: 'crm',
      created_by_user_id: userId,
      published_at: now,
      updated_at: now,
    };

    let savedPost: unknown = postRow;
    try {
      const { data, error } = await admin
        .from('linkedin_posts')
        .upsert(postRow, { onConflict: 'linkedin_config_id,post_urn' })
        .select('*')
        .single();
      if (!error && data) savedPost = data;
    } catch (dbErr) {
      console.warn(
        '[linkedin-posts] saving published post failed:',
        dbErr instanceof Error ? dbErr.message : 'unknown'
      );
    }

    return NextResponse.json({ success: true, post: savedPost }, { status: 201 });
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
