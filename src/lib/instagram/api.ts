const IG_GRAPH_VERSION = 'v21.0';
const IG_GRAPH_BASE = `https://graph.instagram.com/${IG_GRAPH_VERSION}`;
const IG_OAUTH_AUTHORIZE_URL = 'https://www.instagram.com/oauth/authorize';
const IG_OAUTH_TOKEN_URL = 'https://api.instagram.com/oauth/access_token';
const IG_LONG_LIVED_TOKEN_URL = 'https://graph.instagram.com/access_token';
const IG_REFRESH_TOKEN_URL = 'https://graph.instagram.com/refresh_access_token';

export const INSTAGRAM_OAUTH_SCOPES = [
  'instagram_business_basic',
  'instagram_business_manage_messages',
  'instagram_business_manage_comments',
] as const;

export const INSTAGRAM_WINDOW_MS = 24 * 60 * 60 * 1000;

export class InstagramApiError extends Error {
  readonly status: number;
  readonly code?: number;
  constructor(message: string, status = 500, code?: number) {
    super(message);
    this.name = 'InstagramApiError';
    this.status = status;
    this.code = code;
  }
}

function getInstagramAppCredentials() {
  const appId = process.env.INSTAGRAM_APP_ID;
  const appSecret =
    process.env.INSTAGRAM_APP_SECRET || process.env.META_APP_SECRET;
  if (!appId || !appSecret) {
    throw new InstagramApiError(
      'INSTAGRAM_APP_ID and INSTAGRAM_APP_SECRET must be configured',
      500
    );
  }
  return { appId, appSecret };
}

export function buildInstagramAuthUrl(params: {
  redirectUri: string;
  state: string;
}): string {
  const { appId } = getInstagramAppCredentials();
  const url = new URL(IG_OAUTH_AUTHORIZE_URL);
  url.searchParams.set('enable_fb_login', '0');
  url.searchParams.set('force_authentication', '1');
  url.searchParams.set('client_id', appId);
  url.searchParams.set('redirect_uri', params.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', INSTAGRAM_OAUTH_SCOPES.join(','));
  url.searchParams.set('state', params.state);
  return url.toString();
}

async function parseGraphResponse<T>(res: Response): Promise<T> {
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const errMsg =
      data?.error?.message ||
      data?.error_message ||
      `Instagram API error (${res.status})`;
    const errCode = data?.error?.code;
    throw new InstagramApiError(errMsg, res.status, errCode);
  }
  return data as T;
}

export async function exchangeCodeForShortLivedToken(params: {
  code: string;
  redirectUri: string;
}): Promise<{ accessToken: string; userId: string }> {
  const { appId, appSecret } = getInstagramAppCredentials();
  const body = new URLSearchParams({
    client_id: appId,
    client_secret: appSecret,
    grant_type: 'authorization_code',
    redirect_uri: params.redirectUri,
    code: params.code,
  });

  const res = await fetch(IG_OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });

  const data = await parseGraphResponse<{
    access_token?: string;
    user_id?: string | number;
    data?: Array<{ access_token: string; user_id: string | number }>;
  }>(res);

  const token = data.access_token ?? data.data?.[0]?.access_token;
  const userId = data.user_id ?? data.data?.[0]?.user_id;
  if (!token || !userId) {
    throw new InstagramApiError(
      'Instagram OAuth did not return an access token',
      502
    );
  }
  return { accessToken: token, userId: String(userId) };
}

export async function exchangeForLongLivedToken(
  shortLivedToken: string
): Promise<{ accessToken: string; expiresIn: number }> {
  const { appSecret } = getInstagramAppCredentials();
  const url = new URL(IG_LONG_LIVED_TOKEN_URL);
  url.searchParams.set('grant_type', 'ig_exchange_token');
  url.searchParams.set('client_secret', appSecret);
  url.searchParams.set('access_token', shortLivedToken);

  const res = await fetch(url.toString());
  const data = await parseGraphResponse<{
    access_token: string;
    expires_in?: number;
  }>(res);

  return {
    accessToken: data.access_token,
    expiresIn: data.expires_in ?? 60 * 24 * 60 * 60,
  };
}

export async function refreshLongLivedToken(
  accessToken: string
): Promise<{ accessToken: string; expiresIn: number }> {
  const url = new URL(IG_REFRESH_TOKEN_URL);
  url.searchParams.set('grant_type', 'ig_refresh_token');
  url.searchParams.set('access_token', accessToken);

  const res = await fetch(url.toString());
  const data = await parseGraphResponse<{
    access_token: string;
    expires_in?: number;
  }>(res);

  return {
    accessToken: data.access_token,
    expiresIn: data.expires_in ?? 60 * 24 * 60 * 60,
  };
}

export interface InstagramBusinessProfile {
  userId: string;
  username: string | null;
  name: string | null;
  profilePictureUrl: string | null;
}

export async function getInstagramBusinessProfile(
  accessToken: string
): Promise<InstagramBusinessProfile> {
  const url = new URL(`${IG_GRAPH_BASE}/me`);
  url.searchParams.set(
    'fields',
    'user_id,username,name,profile_picture_url'
  );
  url.searchParams.set('access_token', accessToken);

  const res = await fetch(url.toString());
  const data = await parseGraphResponse<{
    id?: string;
    user_id?: string;
    username?: string;
    name?: string;
    profile_picture_url?: string;
  }>(res);

  const userId = String(data.user_id || data.id || '');
  if (!userId) {
    throw new InstagramApiError(
      'Failed to resolve Instagram business user_id',
      502
    );
  }

  return {
    userId,
    username: data.username ?? null,
    name: data.name ?? null,
    profilePictureUrl: data.profile_picture_url ?? null,
  };
}

export interface InstagramSenderProfile {
  username: string | null;
  name: string | null;
  profilePictureUrl: string | null;
}

export async function getInstagramUserProfile(
  igsid: string,
  accessToken: string
): Promise<InstagramSenderProfile | null> {
  try {
    const url = new URL(`${IG_GRAPH_BASE}/${encodeURIComponent(igsid)}`);
    url.searchParams.set('fields', 'name,username,profile_pic');
    url.searchParams.set('access_token', accessToken);

    const res = await fetch(url.toString());
    if (!res.ok) return null;
    const data = (await res.json()) as {
      name?: string;
      username?: string;
      profile_pic?: string;
    };
    return {
      username: data.username ?? null,
      name: data.name ?? null,
      profilePictureUrl: data.profile_pic ?? null,
    };
  } catch {
    return null;
  }
}

export async function subscribeInstagramWebhooks(params: {
  igUserId: string;
  accessToken: string;
}): Promise<void> {
  const url = new URL(
    `${IG_GRAPH_BASE}/${encodeURIComponent(params.igUserId)}/subscribed_apps`
  );
  url.searchParams.set('subscribed_fields', 'messages,comments');
  url.searchParams.set('access_token', params.accessToken);

  const res = await fetch(url.toString(), { method: 'POST' });
  await parseGraphResponse<{ success?: boolean }>(res);
}

export async function sendInstagramTextMessage(params: {
  igUserId: string;
  recipientIgsid: string;
  text: string;
  accessToken: string;
}): Promise<{ messageId: string }> {
  const res = await fetch(
    `${IG_GRAPH_BASE}/${encodeURIComponent(params.igUserId)}/messages`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.accessToken}`,
      },
      body: JSON.stringify({
        recipient: { id: params.recipientIgsid },
        message: { text: params.text },
      }),
    }
  );

  const data = await parseGraphResponse<{
    message_id?: string;
    recipient_id?: string;
  }>(res);
  return { messageId: data.message_id ?? '' };
}

export type InstagramMediaType = 'image' | 'video' | 'audio';

export async function sendInstagramMediaMessage(params: {
  igUserId: string;
  recipientIgsid: string;
  type: InstagramMediaType;
  mediaUrl: string;
  accessToken: string;
}): Promise<{ messageId: string }> {
  const res = await fetch(
    `${IG_GRAPH_BASE}/${encodeURIComponent(params.igUserId)}/messages`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.accessToken}`,
      },
      body: JSON.stringify({
        recipient: { id: params.recipientIgsid },
        message: {
          attachment: {
            type: params.type,
            payload: { url: params.mediaUrl },
          },
        },
      }),
    }
  );

  const data = await parseGraphResponse<{
    message_id?: string;
    recipient_id?: string;
  }>(res);
  return { messageId: data.message_id ?? '' };
}

export interface InstagramSyncedMessage {
  id: string;
  message?: string;
  created_time: string;
  from?: { id: string; username?: string };
  attachments?: {
    data?: Array<{
      id?: string;
      mime_type?: string;
      image_data?: { url?: string };
      video_data?: { url?: string };
      file_url?: string;
    }>;
  };
}

export interface InstagramSyncedConversation {
  id: string;
  updated_time?: string;
  participants?: {
    data?: Array<{ id: string; username?: string; name?: string }>;
  };
  messages?: {
    data?: InstagramSyncedMessage[];
  };
}

export async function listInstagramConversations(params: {
  accessToken: string;
  limit?: number;
  messagesLimit?: number;
}): Promise<InstagramSyncedConversation[]> {
  const limit = params.limit ?? 25;
  const messagesLimit = params.messagesLimit ?? 25;
  const url = new URL(`${IG_GRAPH_BASE}/me/conversations`);
  url.searchParams.set('platform', 'instagram');
  url.searchParams.set('limit', String(limit));
  url.searchParams.set(
    'fields',
    `id,updated_time,participants,messages.limit(${messagesLimit}){id,message,from,created_time,attachments}`
  );
  url.searchParams.set('access_token', params.accessToken);

  const res = await fetch(url.toString());
  const data = await parseGraphResponse<{
    data?: InstagramSyncedConversation[];
  }>(res);
  return data.data ?? [];
}

export function isWithin24HourWindow(
  lastInboundAt: string | null | undefined,
  nowMs = Date.now()
): boolean {
  if (!lastInboundAt) return false;
  const parsed = Date.parse(lastInboundAt);
  if (Number.isNaN(parsed)) return false;
  return nowMs - parsed <= INSTAGRAM_WINDOW_MS;
}

// ------------------------------------------------------------
// Comments & media context
// ------------------------------------------------------------

export interface InstagramMediaContext {
  id: string;
  caption: string | null;
  mediaType: string | null;
  mediaUrl: string | null;
  thumbnailUrl: string | null;
  permalink: string | null;
  timestamp: string | null;
}

export async function getInstagramMediaContext(
  mediaId: string,
  accessToken: string
): Promise<InstagramMediaContext | null> {
  try {
    const url = new URL(
      `${IG_GRAPH_BASE}/${encodeURIComponent(mediaId)}`
    );
    url.searchParams.set(
      'fields',
      'id,caption,media_type,media_url,thumbnail_url,permalink,timestamp'
    );
    url.searchParams.set('access_token', accessToken);

    const res = await fetch(url.toString());
    if (!res.ok) return null;
    const data = (await res.json()) as {
      id?: string;
      caption?: string;
      media_type?: string;
      media_url?: string;
      thumbnail_url?: string;
      permalink?: string;
      timestamp?: string;
    };
    if (!data.id) return null;
    return {
      id: data.id,
      caption: data.caption ?? null,
      mediaType: data.media_type ?? null,
      mediaUrl: data.media_url ?? null,
      thumbnailUrl: data.thumbnail_url ?? null,
      permalink: data.permalink ?? null,
      timestamp: data.timestamp ?? null,
    };
  } catch {
    return null;
  }
}

export async function replyToInstagramComment(params: {
  igCommentId: string;
  message: string;
  accessToken: string;
}): Promise<{ commentId: string }> {
  const res = await fetch(
    `${IG_GRAPH_BASE}/${encodeURIComponent(params.igCommentId)}/replies`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: params.message,
        access_token: params.accessToken,
      }),
    }
  );

  const data = await parseGraphResponse<{ id?: string }>(res);
  if (!data.id) {
    throw new InstagramApiError(
      'Instagram did not return a comment reply id',
      502
    );
  }
  return { commentId: data.id };
}

export interface InstagramMediaSummary {
  id: string;
  caption: string | null;
  mediaType: string | null;
  mediaProductType: string | null;
  mediaUrl: string | null;
  thumbnailUrl: string | null;
  permalink: string | null;
  timestamp: string | null;
}

export async function listInstagramMedia(params: {
  accessToken: string;
  limit?: number;
}): Promise<InstagramMediaSummary[]> {
  const limit = params.limit ?? 20;
  const url = new URL(`${IG_GRAPH_BASE}/me/media`);
  url.searchParams.set(
    'fields',
    'id,caption,media_type,media_product_type,media_url,thumbnail_url,permalink,timestamp'
  );
  url.searchParams.set('limit', String(limit));
  url.searchParams.set('access_token', params.accessToken);

  const res = await fetch(url.toString());
  const data = await parseGraphResponse<{
    data?: Array<{
      id?: string;
      caption?: string;
      media_type?: string;
      media_product_type?: string;
      media_url?: string;
      thumbnail_url?: string;
      permalink?: string;
      timestamp?: string;
    }>;
  }>(res);

  return (data.data ?? [])
    .filter((m): m is typeof m & { id: string } => Boolean(m.id))
    .map((m) => ({
      id: m.id,
      caption: m.caption ?? null,
      mediaType: m.media_type ?? null,
      mediaProductType: m.media_product_type ?? null,
      mediaUrl: m.media_url ?? null,
      thumbnailUrl: m.thumbnail_url ?? null,
      permalink: m.permalink ?? null,
      timestamp: m.timestamp ?? null,
    }));
}

export interface InstagramApiComment {
  id: string;
  text: string | null;
  username: string | null;
  timestamp: string | null;
  likeCount?: number;
}

export async function listMediaComments(params: {
  igMediaId: string;
  accessToken: string;
  limit?: number;
}): Promise<InstagramApiComment[]> {
  const limit = params.limit ?? 50;
  const url = new URL(
    `${IG_GRAPH_BASE}/${encodeURIComponent(params.igMediaId)}/comments`
  );
  url.searchParams.set('fields', 'id,text,username,timestamp');
  url.searchParams.set('limit', String(limit));
  url.searchParams.set('access_token', params.accessToken);

  const res = await fetch(url.toString());
  const data = await parseGraphResponse<{
    data?: Array<{
      id?: string;
      text?: string;
      username?: string;
      timestamp?: string;
    }>;
  }>(res);

  return (data.data ?? [])
    .filter((c): c is typeof c & { id: string } => Boolean(c.id))
    .map((c) => ({
      id: c.id,
      text: c.text ?? null,
      username: c.username ?? null,
      timestamp: c.timestamp ?? null,
    }));
}

export async function listCommentReplies(params: {
  igCommentId: string;
  accessToken: string;
  limit?: number;
}): Promise<InstagramApiComment[]> {
  const limit = params.limit ?? 50;
  const url = new URL(
    `${IG_GRAPH_BASE}/${encodeURIComponent(params.igCommentId)}/replies`
  );
  url.searchParams.set('fields', 'id,text,username,timestamp');
  url.searchParams.set('limit', String(limit));
  url.searchParams.set('access_token', params.accessToken);

  const res = await fetch(url.toString());
  const data = await parseGraphResponse<{
    data?: Array<{
      id?: string;
      text?: string;
      username?: string;
      timestamp?: string;
    }>;
  }>(res);

  return (data.data ?? [])
    .filter((c): c is typeof c & { id: string } => Boolean(c.id))
    .map((c) => ({
      id: c.id,
      text: c.text ?? null,
      username: c.username ?? null,
      timestamp: c.timestamp ?? null,
    }));
}
