import type {
  LinkedInAvailablePage,
  LinkedInPostContentType,
} from '@/types/linkedin';

const LINKEDIN_API_BASE = 'https://api.linkedin.com';
const LINKEDIN_OAUTH_AUTHORIZE_URL =
  'https://www.linkedin.com/oauth/v2/authorization';
const LINKEDIN_OAUTH_TOKEN_URL =
  'https://www.linkedin.com/oauth/v2/accessToken';

export const LINKEDIN_DEFAULT_API_VERSION = '202611';

export const LINKEDIN_OAUTH_SCOPES = [
  'r_basicprofile',
  'r_organization_social',
  'r_organization_social_feed',
  'w_organization_social',
  'w_organization_social_feed',
  'rw_organization_admin',
] as const;

export const LINKEDIN_POST_MAX_CHARS = 3000;
export const LINKEDIN_COMMENT_MAX_CHARS = 1250;
export const LINKEDIN_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const LINKEDIN_IMAGE_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/gif',
] as const;

export const LINKEDIN_PERMALINK_PREFIX = 'https://www.linkedin.com/feed/update/';

export class LinkedInApiError extends Error {
  readonly status: number;
  readonly code?: number;

  constructor(message: string, status = 500, code?: number) {
    super(message);
    this.name = 'LinkedInApiError';
    this.status = status;
    this.code = code;
  }
}

function getLinkedInAppCredentials() {
  const clientId = process.env.LINKEDIN_CLIENT_ID;
  const clientSecret = process.env.LINKEDIN_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new LinkedInApiError(
      'LINKEDIN_CLIENT_ID and LINKEDIN_CLIENT_SECRET must be configured',
      500
    );
  }
  return { clientId, clientSecret };
}

export function getLinkedInApiVersion(): string {
  return (
    process.env.LINKEDIN_API_VERSION?.trim() || LINKEDIN_DEFAULT_API_VERSION
  );
}

function parseLinkedInError(status: number, rawBody: string): LinkedInApiError {
  let message = `LinkedIn API error (${status})`;
  let code: number | undefined;
  try {
    const data = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : null;
    if (data) {
      const candidate =
        data.message ??
        data.error_description ??
        data.error ??
        data.serviceErrorMessage;
      if (typeof candidate === 'string' && candidate.trim()) {
        message = candidate;
      }
      const rawCode = data.serviceErrorCode ?? data.code;
      if (typeof rawCode === 'number') code = rawCode;
    }
  } catch {
    // Non-JSON error body — keep the generic message.
  }
  return new LinkedInApiError(message, status, code);
}

interface LinkedInRequestOptions {
  accessToken: string;
  method?: string;
  headers?: Record<string, string>;
  body?: BodyInit;
  versioned?: boolean;
}

async function linkedinRequest(
  pathOrUrl: string,
  options: LinkedInRequestOptions
): Promise<Response> {
  const url = /^https?:\/\//i.test(pathOrUrl)
    ? pathOrUrl
    : `${LINKEDIN_API_BASE}${pathOrUrl}`;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${options.accessToken}`,
    ...(options.versioned === false
      ? {}
      : {
          'Linkedin-Version': getLinkedInApiVersion(),
          'X-Restli-Protocol-Version': '2.0.0',
        }),
    ...(options.headers ?? {}),
  };

  const res = await fetch(url, {
    method: options.method ?? 'GET',
    headers,
    body: options.body,
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw parseLinkedInError(res.status, text);
  }
  return res;
}

async function linkedinJson<T>(
  pathOrUrl: string,
  options: LinkedInRequestOptions
): Promise<T> {
  const res = await linkedinRequest(pathOrUrl, options);
  const text = await res.text().catch(() => '');
  if (!text) return {} as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new LinkedInApiError('LinkedIn returned an invalid JSON response', 502);
  }
}

function parseRestliId(res: Response): string {
  const raw = res.headers.get('x-restli-id');
  if (!raw) return '';
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function buildLinkedInAuthUrl(params: {
  redirectUri: string;
  state: string;
}): string {
  const { clientId } = getLinkedInAppCredentials();
  const url = new URL(LINKEDIN_OAUTH_AUTHORIZE_URL);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', params.redirectUri);
  url.searchParams.set('state', params.state);
  url.searchParams.set('scope', LINKEDIN_OAUTH_SCOPES.join(' '));
  return url.toString();
}

function parseScopeList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((s): s is string => typeof s === 'string');
  }
  if (typeof value === 'string') {
    return value
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

export interface LinkedInTokenResponse {
  accessToken: string;
  expiresIn: number;
  refreshToken: string | null;
  refreshTokenExpiresIn: number | null;
  scopes: string[];
}

async function requestLinkedInToken(
  params: Record<string, string>
): Promise<LinkedInTokenResponse> {
  const { clientId, clientSecret } = getLinkedInAppCredentials();
  const body = new URLSearchParams({
    ...params,
    client_id: clientId,
    client_secret: clientSecret,
  });

  const res = await fetch(LINKEDIN_OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  const text = await res.text().catch(() => '');
  if (!res.ok) throw parseLinkedInError(res.status, text);

  let data: Record<string, unknown>;
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    throw new LinkedInApiError('LinkedIn returned an invalid token response', 502);
  }

  const accessToken =
    typeof data.access_token === 'string' ? data.access_token : '';
  if (!accessToken) {
    throw new LinkedInApiError(
      'LinkedIn OAuth did not return an access token',
      502
    );
  }

  return {
    accessToken,
    expiresIn:
      typeof data.expires_in === 'number'
        ? data.expires_in
        : 60 * 24 * 60 * 60,
    refreshToken:
      typeof data.refresh_token === 'string' && data.refresh_token
        ? data.refresh_token
        : null,
    refreshTokenExpiresIn:
      typeof data.refresh_token_expires_in === 'number'
        ? data.refresh_token_expires_in
        : null,
    scopes: parseScopeList(data.scope),
  };
}

export function exchangeCodeForTokens(params: {
  code: string;
  redirectUri: string;
}): Promise<LinkedInTokenResponse> {
  return requestLinkedInToken({
    grant_type: 'authorization_code',
    code: params.code,
    redirect_uri: params.redirectUri,
  });
}

export function refreshAccessToken(
  refreshToken: string
): Promise<LinkedInTokenResponse> {
  return requestLinkedInToken({
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
  });
}

export function missingLinkedInScopes(granted: readonly string[]): string[] {
  const grantedSet = new Set(granted);
  return LINKEDIN_OAUTH_SCOPES.filter((scope) => !grantedSet.has(scope));
}

export interface LinkedInMemberProfile {
  memberId: string;
  memberUrn: string;
  name: string | null;
  email: string | null;
  pictureUrl: string | null;
}

interface LinkedInMeResponse {
  id?: string;
  localizedFirstName?: string;
  localizedLastName?: string;
  firstName?: { localized?: Record<string, string> };
  lastName?: { localized?: Record<string, string> };
}

function firstLocalizedValue(
  localized?: Record<string, string>
): string | null {
  if (!localized) return null;
  const values = Object.values(localized).filter(
    (value): value is string => typeof value === 'string' && value.trim() !== ''
  );
  return values[0] ?? null;
}

export async function getLinkedInMemberProfile(
  accessToken: string
): Promise<LinkedInMemberProfile> {
  const data = await linkedinJson<LinkedInMeResponse>('/v2/me', {
    accessToken,
    versioned: false,
  });

  const memberId = typeof data.id === 'string' ? data.id : '';
  if (!memberId) {
    throw new LinkedInApiError(
      'LinkedIn did not return a member identifier',
      502
    );
  }
  const firstName =
    (typeof data.localizedFirstName === 'string' &&
      data.localizedFirstName.trim()) ||
    firstLocalizedValue(data.firstName?.localized);
  const lastName =
    (typeof data.localizedLastName === 'string' &&
      data.localizedLastName.trim()) ||
    firstLocalizedValue(data.lastName?.localized);
  const name =
    [firstName, lastName].filter(Boolean).join(' ').trim() || null;

  return {
    memberId,
    memberUrn: `urn:li:person:${memberId}`,
    name,
    email: null,
    pictureUrl: null,
  };
}

interface RawOrganizationAcl {
  organization?: string;
  organizationTarget?: string;
  organizationalTarget?: string;
  role?: string;
  state?: string;
  'organization~'?: {
    localizedName?: string;
    vanityName?: string;
  };
  'organizationTarget~'?: {
    localizedName?: string;
    vanityName?: string;
  };
  'organizationalTarget~'?: {
    localizedName?: string;
    vanityName?: string;
  };
}

export async function listAdminOrganizations(
  accessToken: string
): Promise<LinkedInAvailablePage[]> {
  let data: { elements?: RawOrganizationAcl[] };
  let endpoint = '/rest/organizationAcls';
  try {
    data = await linkedinJson<{ elements?: RawOrganizationAcl[] }>(
      '/rest/organizationAcls?q=roleAssignee&count=100',
      {
        accessToken,
        headers: { 'X-RestLi-Method': 'FINDER' },
      }
    );
  } catch (err) {
    if (!(err instanceof LinkedInApiError) || err.status !== 404) throw err;
    endpoint = '/v2/organizationalEntityAcls';
    data = await linkedinJson<{ elements?: RawOrganizationAcl[] }>(
      '/v2/organizationalEntityAcls?q=roleAssignee&role=ADMINISTRATOR&state=APPROVED&count=100',
      {
        accessToken,
        versioned: false,
        headers: { 'X-Restli-Protocol-Version': '2.0.0' },
      }
    );
  }

  if (process.env.NODE_ENV !== 'production') {
    const sample = (data.elements ?? []).slice(0, 10).map((raw) => ({
      role: raw.role ?? null,
      state: raw.state ?? null,
      organization:
        raw.organization ??
        raw.organizationTarget ??
        raw.organizationalTarget ??
        null,
    }));
    console.info(
      '[linkedin-api] organizationAcls',
      endpoint,
      'elements:',
      data.elements?.length ?? 0,
      sample
    );
  }

  const seen = new Set<string>();
  const pages: LinkedInAvailablePage[] = [];
  for (const raw of data.elements ?? []) {
    const state = typeof raw.state === 'string' ? raw.state : 'APPROVED';
    if (state !== 'APPROVED') continue;
    if (typeof raw.role === 'string' && raw.role !== 'ADMINISTRATOR') continue;

    const urn =
      (typeof raw.organization === 'string' && raw.organization) ||
      (typeof raw.organizationTarget === 'string' && raw.organizationTarget) ||
      (typeof raw.organizationalTarget === 'string' &&
        raw.organizationalTarget) ||
      '';
    if (!urn.startsWith('urn:li:organization:') || seen.has(urn)) continue;
    seen.add(urn);

    const tilde =
      raw['organization~'] ??
      raw['organizationTarget~'] ??
      raw['organizationalTarget~'];
    pages.push({
      urn,
      id: urn.slice('urn:li:organization:'.length),
      name: tilde?.localizedName ?? null,
      vanityName: tilde?.vanityName ?? null,
      logoUrl: null,
    });
  }
  return pages;
}

export async function getImageDownloadUrl(
  imageUrn: string,
  accessToken: string
): Promise<string | null> {
  const data = await linkedinJson<{ downloadUrl?: string }>(
    `/rest/images/${encodeURIComponent(imageUrn)}?fields=downloadUrl`,
    { accessToken }
  );
  return typeof data.downloadUrl === 'string' && data.downloadUrl
    ? data.downloadUrl
    : null;
}

export interface LinkedInOrganizationDetails {
  id: string;
  urn: string;
  name: string | null;
  vanityName: string | null;
  logoUrl: string | null;
}

export async function getOrganization(
  organizationId: string,
  accessToken: string
): Promise<LinkedInOrganizationDetails> {
  const data = await linkedinJson<{
    id?: number | string;
    localizedName?: string;
    name?: string;
    vanityName?: string;
    logoV2?: { original?: string };
  }>(
    `/rest/organizations/${encodeURIComponent(organizationId)}?fields=id,localizedName,vanityName,logoV2:(original)`,
    { accessToken }
  );

  const logoAssetUrn =
    typeof data.logoV2?.original === 'string' ? data.logoV2.original : null;
  const logoImageUrn = logoAssetUrn?.startsWith('urn:li:digitalmediaAsset:')
    ? logoAssetUrn.replace(
        'urn:li:digitalmediaAsset:',
        'urn:li:image:'
      )
    : null;
  let logoUrl: string | null = null;
  if (logoImageUrn) {
    try {
      logoUrl = await getImageDownloadUrl(logoImageUrn, accessToken);
    } catch {
      logoUrl = null;
    }
  }

  return {
    id: String(data.id ?? organizationId),
    urn: `urn:li:organization:${String(data.id ?? organizationId)}`,
    name:
      (typeof data.localizedName === 'string' && data.localizedName) ||
      (typeof data.name === 'string' && data.name) ||
      null,
    vanityName: typeof data.vanityName === 'string' ? data.vanityName : null,
    logoUrl,
  };
}

export interface LinkedInApiPost {
  urn: string;
  authorUrn: string | null;
  commentary: string | null;
  contentType: LinkedInPostContentType;
  visibility: string | null;
  lifecycleState: string | null;
  mediaUrn: string | null;
  publishedAt: string | null;
  permalink: string;
}

interface RawLinkedInPost {
  id?: string;
  author?: string;
  commentary?: string;
  createdAt?: number;
  created?: { time?: number };
  visibility?: string;
  lifecycleState?: string;
  content?: {
    media?: { id?: string };
    multiImage?: { images?: Array<{ id?: string }> };
    article?: unknown;
    poll?: unknown;
    document?: unknown;
  } | null;
}

function classifyPostContent(raw: RawLinkedInPost): {
  contentType: LinkedInPostContentType;
  mediaUrn: string | null;
} {
  const content = raw.content;
  if (!content) return { contentType: 'text', mediaUrn: null };
  if (content.multiImage) {
    return { contentType: 'multi_image', mediaUrn: null };
  }
  if (content.article) return { contentType: 'article', mediaUrn: null };
  if (content.poll) return { contentType: 'poll', mediaUrn: null };
  if (content.document) return { contentType: 'document', mediaUrn: null };
  if (content.media) {
    const id = typeof content.media.id === 'string' ? content.media.id : null;
    if (id?.startsWith('urn:li:image:')) {
      return { contentType: 'image', mediaUrn: id };
    }
    if (id?.startsWith('urn:li:video:')) {
      return { contentType: 'video', mediaUrn: id };
    }
    if (id?.startsWith('urn:li:document:')) {
      return { contentType: 'document', mediaUrn: id };
    }
    return { contentType: 'unknown', mediaUrn: id };
  }
  return { contentType: 'unknown', mediaUrn: null };
}

export function parsePost(raw: RawLinkedInPost): LinkedInApiPost | null {
  const urn = typeof raw.id === 'string' ? raw.id : '';
  if (!urn) return null;

  const { contentType, mediaUrn } = classifyPostContent(raw);
  const createdMs =
    typeof raw.createdAt === 'number'
      ? raw.createdAt
      : typeof raw.created?.time === 'number'
        ? raw.created.time
        : null;

  return {
    urn,
    authorUrn: typeof raw.author === 'string' ? raw.author : null,
    commentary: typeof raw.commentary === 'string' ? raw.commentary : null,
    contentType,
    visibility: typeof raw.visibility === 'string' ? raw.visibility : null,
    lifecycleState:
      typeof raw.lifecycleState === 'string' ? raw.lifecycleState : null,
    mediaUrn,
    publishedAt: createdMs ? new Date(createdMs).toISOString() : null,
    permalink: `${LINKEDIN_PERMALINK_PREFIX}${urn}/`,
  };
}

export async function listOrganizationPosts(params: {
  organizationUrn: string;
  accessToken: string;
  count?: number;
}): Promise<LinkedInApiPost[]> {
  const url = new URL(`${LINKEDIN_API_BASE}/rest/posts`);
  url.searchParams.set('q', 'author');
  url.searchParams.set('author', params.organizationUrn);
  url.searchParams.set('count', String(params.count ?? 10));
  url.searchParams.set('sortBy', 'CREATED');

  const data = await linkedinJson<{ elements?: RawLinkedInPost[] }>(
    url.toString(),
    {
      accessToken: params.accessToken,
      headers: { 'X-RestLi-Method': 'FINDER' },
    }
  );

  return (data.elements ?? [])
    .map(parsePost)
    .filter((post): post is LinkedInApiPost => post !== null);
}

export interface LinkedInApiComment {
  commentUrn: string;
  parentCommentUrn: string | null;
  actorUrn: string | null;
  actorName: string | null;
  text: string | null;
  commentedAt: string | null;
  hasReplies: boolean;
  selectedReplyUrns: string[];
}

interface RawLinkedInComment {
  commentUrn?: string;
  id?: string;
  actor?: string;
  created?: { time?: number; actor?: string };
  message?: { text?: string } | string;
  parentComment?: string;
  commentsSummary?: {
    selectedComments?: string[];
    totalFirstLevelComments?: number;
    aggregatedTotalComments?: number;
  };
}

export function parseComment(raw: RawLinkedInComment): LinkedInApiComment | null {
  const commentUrn =
    typeof raw.commentUrn === 'string' && raw.commentUrn
      ? raw.commentUrn
      : typeof raw.id === 'string' && raw.id.startsWith('urn:li:comment:')
        ? raw.id
        : '';
  if (!commentUrn) return null;

  const text =
    typeof raw.message === 'string'
      ? raw.message
      : typeof raw.message?.text === 'string'
        ? raw.message.text
        : null;
  const createdMs =
    typeof raw.created?.time === 'number' ? raw.created.time : null;
  const selected = Array.isArray(raw.commentsSummary?.selectedComments)
    ? raw.commentsSummary.selectedComments.filter(
        (urn): urn is string => typeof urn === 'string'
      )
    : [];
  const totalFirst = raw.commentsSummary?.totalFirstLevelComments;

  return {
    commentUrn,
    parentCommentUrn:
      typeof raw.parentComment === 'string' && raw.parentComment
        ? raw.parentComment
        : null,
    actorUrn:
      (typeof raw.actor === 'string' && raw.actor) ||
      (typeof raw.created?.actor === 'string' && raw.created.actor) ||
      null,
    actorName: null,
    text,
    commentedAt: createdMs ? new Date(createdMs).toISOString() : null,
    hasReplies:
      selected.length > 0 || (typeof totalFirst === 'number' && totalFirst > 0),
    selectedReplyUrns: selected,
  };
}

async function listSocialActionComments(params: {
  targetUrn: string;
  accessToken: string;
  start?: number;
  count?: number;
}): Promise<LinkedInApiComment[]> {
  const url = new URL(
    `${LINKEDIN_API_BASE}/rest/socialActions/${encodeURIComponent(params.targetUrn)}/comments`
  );
  url.searchParams.set('start', String(params.start ?? 0));
  url.searchParams.set('count', String(params.count ?? 50));

  const data = await linkedinJson<{ elements?: RawLinkedInComment[] }>(
    url.toString(),
    { accessToken: params.accessToken }
  );
  return (data.elements ?? [])
    .map(parseComment)
    .filter((comment): comment is LinkedInApiComment => comment !== null);
}

export function listPostComments(params: {
  postUrn: string;
  accessToken: string;
  start?: number;
  count?: number;
}): Promise<LinkedInApiComment[]> {
  return listSocialActionComments({
    targetUrn: params.postUrn,
    accessToken: params.accessToken,
    start: params.start,
    count: params.count,
  });
}

export function listCommentReplies(params: {
  commentUrn: string;
  accessToken: string;
  start?: number;
  count?: number;
}): Promise<LinkedInApiComment[]> {
  return listSocialActionComments({
    targetUrn: params.commentUrn,
    accessToken: params.accessToken,
    start: params.start,
    count: params.count,
  });
}

/**
 * Escape LinkedIn "little text" reserved characters so user-authored
 * commentary renders verbatim instead of being interpreted as rich text.
 */
export function escapeLittleText(text: string): string {
  return text.replace(/([\\()\[\]{}<>@#*_~|])/g, '\\$1');
}

const BOLD_SANS_UPPER_A = 0x1d5d4;
const BOLD_SANS_LOWER_A = 0x1d5ee;
const BOLD_SANS_DIGIT_ZERO = 0x1d7ec;

function toSansSerifBold(text: string): string {
  let out = '';
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code >= 65 && code <= 90) {
      out += String.fromCodePoint(BOLD_SANS_UPPER_A + code - 65);
    } else if (code >= 97 && code <= 122) {
      out += String.fromCodePoint(BOLD_SANS_LOWER_A + code - 97);
    } else if (code >= 48 && code <= 57) {
      out += String.fromCodePoint(BOLD_SANS_DIGIT_ZERO + code - 48);
    } else {
      out += char;
    }
  }
  return out;
}

export function applyLinkedInBoldMarkup(text: string): string {
  return text.replace(/\*\*([^*\n]+)\*\*/g, (_match, inner: string) =>
    toSansSerifBold(inner)
  );
}

export async function createOrganizationPost(params: {
  organizationUrn: string;
  commentary: string;
  accessToken: string;
  imageUrn?: string | null;
}): Promise<{ postUrn: string }> {
  const body: Record<string, unknown> = {
    author: params.organizationUrn,
    commentary: escapeLittleText(applyLinkedInBoldMarkup(params.commentary)),
    visibility: 'PUBLIC',
    distribution: {
      feedDistribution: 'MAIN_FEED',
      targetEntities: [],
      thirdPartyDistributionChannels: [],
    },
    lifecycleState: 'PUBLISHED',
    isReshareDisabledByAuthor: false,
  };
  if (params.imageUrn) {
    body.content = { media: { id: params.imageUrn } };
  }

  const res = await linkedinRequest('/rest/posts', {
    accessToken: params.accessToken,
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const postUrn = parseRestliId(res);
  if (!postUrn) {
    throw new LinkedInApiError(
      'LinkedIn did not return a post identifier',
      502
    );
  }
  return { postUrn };
}

export async function initializeImageUpload(params: {
  organizationUrn: string;
  accessToken: string;
}): Promise<{ uploadUrl: string; imageUrn: string }> {
  const data = await linkedinJson<{
    value?: {
      uploadUrl?: string;
      image?: string;
      uploadInstructions?: Array<{ uploadUrl?: string }>;
    };
  }>('/rest/images?action=initializeUpload', {
    accessToken: params.accessToken,
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      initializeUploadRequest: {
        owner: params.organizationUrn,
      },
    }),
  });

  const value = data.value ?? {};
  const uploadUrl =
    value.uploadUrl ?? value.uploadInstructions?.[0]?.uploadUrl ?? '';
  const imageUrn = value.image ?? '';
  if (!uploadUrl || !imageUrn) {
    throw new LinkedInApiError(
      'LinkedIn did not return image upload instructions',
      502
    );
  }
  return { uploadUrl, imageUrn };
}

export async function uploadImageBytes(params: {
  uploadUrl: string;
  bytes: Uint8Array;
  contentType: string;
  accessToken: string;
}): Promise<void> {
  const res = await fetch(params.uploadUrl, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': params.contentType,
    },
    body: params.bytes as unknown as BodyInit,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw parseLinkedInError(res.status, text);
  }
}

export async function createOrganizationComment(params: {
  postUrn: string;
  organizationUrn: string;
  text: string;
  accessToken: string;
  parentCommentUrn?: string | null;
}): Promise<{ commentUrn: string }> {
  const body: Record<string, unknown> = {
    actor: params.organizationUrn,
    object: params.postUrn,
    message: { text: params.text },
  };
  if (params.parentCommentUrn) {
    body.parentComment = params.parentCommentUrn;
  }

  const res = await linkedinRequest(
    `/rest/socialActions/${encodeURIComponent(params.postUrn)}/comments`,
    {
      accessToken: params.accessToken,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }
  );
  const commentUrn = parseRestliId(res);
  if (!commentUrn) {
    throw new LinkedInApiError(
      'LinkedIn did not return a comment identifier',
      502
    );
  }
  return { commentUrn };
}

// ------------------------------------------------------------
// Analytics
// ------------------------------------------------------------

export interface LinkedInFollowerGainPoint {
  date: string;
  gain: number;
}

export interface LinkedInPageStatPoint {
  date: string;
  pageViews: number;
  uniquePageViews: number;
}

export interface LinkedInShareStatPoint {
  date: string;
  impressions: number;
  uniqueImpressions: number;
  clicks: number;
  likes: number;
  comments: number;
  shares: number;
  engagement: number;
}

export interface LinkedInPostShareStat {
  postUrn: string;
  impressions: number;
  uniqueImpressions: number;
  clicks: number;
  likes: number;
  comments: number;
  shares: number;
  engagement: number;
}

function analyticsDateKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function analyticsNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function timeIntervalsParam(startMs: number, endMs: number): string {
  return `(timeRange:(start:${Math.trunc(startMs)},end:${Math.trunc(endMs)}),timeGranularityType:DAY)`;
}

function organizationTimeSeriesStatsUrl(params: {
  path: string;
  entityParam: 'organizationalEntity' | 'organization';
  organizationUrn: string;
  startMs: number;
  endMs: number;
}): string {
  return (
    `${LINKEDIN_API_BASE}${params.path}` +
    `?q=${params.entityParam}` +
    `&${params.entityParam}=${encodeURIComponent(params.organizationUrn)}` +
    `&timeIntervals=${timeIntervalsParam(params.startMs, params.endMs)}`
  );
}

function shareStatsFields(raw: {
  impressionCount?: number;
  uniqueImpressionsCount?: number;
  uniqueImpressionsCounts?: number;
  clickCount?: number;
  likeCount?: number;
  commentCount?: number;
  shareCount?: number;
  engagement?: number;
}) {
  return {
    impressions: analyticsNumber(raw.impressionCount),
    uniqueImpressions: analyticsNumber(
      raw.uniqueImpressionsCount ?? raw.uniqueImpressionsCounts
    ),
    clicks: analyticsNumber(raw.clickCount),
    likes: analyticsNumber(raw.likeCount),
    comments: analyticsNumber(raw.commentCount),
    shares: analyticsNumber(raw.shareCount),
    engagement: analyticsNumber(raw.engagement),
  };
}

export async function getOrganizationNetworkSize(
  organizationUrn: string,
  accessToken: string
): Promise<number | null> {
  const url = new URL(
    `${LINKEDIN_API_BASE}/v2/networkSizes/${encodeURIComponent(organizationUrn)}`
  );
  url.searchParams.set('edgeType', 'CompanyFollowedByMember');
  const data = await linkedinJson<{ firstDegreeSize?: number }>(
    url.toString(),
    { accessToken }
  );
  return typeof data.firstDegreeSize === 'number'
    ? data.firstDegreeSize
    : null;
}

export async function getFollowerStatistics(params: {
  organizationUrn: string;
  accessToken: string;
  startMs: number;
  endMs: number;
}): Promise<LinkedInFollowerGainPoint[]> {
  const url = organizationTimeSeriesStatsUrl({
    path: '/rest/organizationalEntityFollowerStatistics',
    entityParam: 'organizationalEntity',
    organizationUrn: params.organizationUrn,
    startMs: params.startMs,
    endMs: params.endMs,
  });

  const data = await linkedinJson<{
    elements?: Array<{
      timeRange?: { start?: number; end?: number };
      followerGains?: {
        organicFollowerGain?: number;
        paidFollowerGain?: number;
      };
    }>;
  }>(url, { accessToken: params.accessToken });

  return (data.elements ?? []).flatMap((element) => {
    const start = element.timeRange?.start;
    if (typeof start !== 'number') return [];
    const gain =
      analyticsNumber(element.followerGains?.organicFollowerGain) +
      analyticsNumber(element.followerGains?.paidFollowerGain);
    return [{ date: analyticsDateKey(start), gain }];
  });
}

export async function getPageStatistics(params: {
  organizationUrn: string;
  accessToken: string;
  startMs: number;
  endMs: number;
}): Promise<LinkedInPageStatPoint[]> {
  const url = organizationTimeSeriesStatsUrl({
    path: '/rest/organizationPageStatistics',
    entityParam: 'organization',
    organizationUrn: params.organizationUrn,
    startMs: params.startMs,
    endMs: params.endMs,
  });

  const data = await linkedinJson<{
    elements?: Array<{
      timeRange?: { start?: number; end?: number };
      totalPageStatistics?: {
        views?: {
          allPageViews?: { pageViews?: number; uniquePageViews?: number };
        };
      };
    }>;
  }>(url, { accessToken: params.accessToken });

  return (data.elements ?? []).flatMap((element) => {
    const start = element.timeRange?.start;
    if (typeof start !== 'number') return [];
    const views = element.totalPageStatistics?.views?.allPageViews;
    return [
      {
        date: analyticsDateKey(start),
        pageViews: analyticsNumber(views?.pageViews),
        uniquePageViews: analyticsNumber(views?.uniquePageViews),
      },
    ];
  });
}

export async function getShareStatistics(params: {
  organizationUrn: string;
  accessToken: string;
  startMs: number;
  endMs: number;
}): Promise<LinkedInShareStatPoint[]> {
  const url = organizationTimeSeriesStatsUrl({
    path: '/rest/organizationalEntityShareStatistics',
    entityParam: 'organizationalEntity',
    organizationUrn: params.organizationUrn,
    startMs: params.startMs,
    endMs: params.endMs,
  });

  const data = await linkedinJson<{
    elements?: Array<{
      timeRange?: { start?: number; end?: number };
      totalShareStatistics?: {
        impressionCount?: number;
        uniqueImpressionsCount?: number;
        uniqueImpressionsCounts?: number;
        clickCount?: number;
        likeCount?: number;
        commentCount?: number;
        shareCount?: number;
        engagement?: number;
      };
    }>;
  }>(url, { accessToken: params.accessToken });

  return (data.elements ?? []).flatMap((element) => {
    const start = element.timeRange?.start;
    if (typeof start !== 'number') return [];
    return [
      {
        date: analyticsDateKey(start),
        ...shareStatsFields(element.totalShareStatistics ?? {}),
      },
    ];
  });
}

export async function getPostShareStatistics(params: {
  organizationUrn: string;
  accessToken: string;
  postUrns: string[];
}): Promise<LinkedInPostShareStat[]> {
  const shareUrns = params.postUrns.filter((urn) =>
    urn.startsWith('urn:li:share:')
  );
  const ugcPostUrns = params.postUrns.filter((urn) =>
    urn.startsWith('urn:li:ugcPost:')
  );
  const results: LinkedInPostShareStat[] = [];

  const fetchGroup = async (
    urns: string[],
    param: 'shares' | 'ugcPosts'
  ): Promise<void> => {
    if (urns.length === 0) return;
    const list = `List(${urns.map(encodeURIComponent).join(',')})`;
    const url = `${LINKEDIN_API_BASE}/rest/organizationalEntityShareStatistics?q=organizationalEntity&organizationalEntity=${encodeURIComponent(
      params.organizationUrn
    )}&${param}=${list}`;
    const data = await linkedinJson<{
      elements?: Array<{
        share?: string;
        ugcPost?: string;
        totalShareStatistics?: {
          impressionCount?: number;
          uniqueImpressionsCount?: number;
          uniqueImpressionsCounts?: number;
          clickCount?: number;
          likeCount?: number;
          commentCount?: number;
          shareCount?: number;
          engagement?: number;
        };
      }>;
    }>(url, { accessToken: params.accessToken });

    for (const element of data.elements ?? []) {
      const postUrn = element.share ?? element.ugcPost;
      if (!postUrn) continue;
      results.push({
        postUrn,
        ...shareStatsFields(element.totalShareStatistics ?? {}),
      });
    }
  };

  await fetchGroup(shareUrns, 'shares');
  await fetchGroup(ugcPostUrns, 'ugcPosts');
  return results;
}
