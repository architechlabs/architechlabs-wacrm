import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LinkedInApiError,
  applyLinkedInBoldMarkup,
  buildLinkedInAuthUrl,
  createOrganizationComment,
  createOrganizationPost,
  escapeLittleText,
  exchangeCodeForTokens,
  getFollowerStatistics,
  getLinkedInMemberProfile,
  getOrganizationNetworkSize,
  getPageStatistics,
  getPostShareStatistics,
  getShareStatistics,
  initializeImageUpload,
  listAdminOrganizations,
  listOrganizationPosts,
  listPostComments,
  missingLinkedInScopes,
  parseComment,
  parsePost,
  refreshAccessToken,
  uploadImageBytes,
} from './api';

const originalFetch = globalThis.fetch;
const originalEnv = {
  clientId: process.env.LINKEDIN_CLIENT_ID,
  clientSecret: process.env.LINKEDIN_CLIENT_SECRET,
  apiVersion: process.env.LINKEDIN_API_VERSION,
};

function jsonResponse(body: unknown, status = 200, headers?: HeadersInit) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...(headers ?? {}) },
  });
}

beforeEach(() => {
  process.env.LINKEDIN_CLIENT_ID = '86po0lp6hhn6wk';
  process.env.LINKEDIN_CLIENT_SECRET = 'test-secret';
  process.env.LINKEDIN_API_VERSION = '202611';
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
  if (originalEnv.clientId === undefined) delete process.env.LINKEDIN_CLIENT_ID;
  else process.env.LINKEDIN_CLIENT_ID = originalEnv.clientId;
  if (originalEnv.clientSecret === undefined)
    delete process.env.LINKEDIN_CLIENT_SECRET;
  else process.env.LINKEDIN_CLIENT_SECRET = originalEnv.clientSecret;
  if (originalEnv.apiVersion === undefined)
    delete process.env.LINKEDIN_API_VERSION;
  else process.env.LINKEDIN_API_VERSION = originalEnv.apiVersion;
});

describe('LinkedIn OAuth helpers', () => {
  it('builds the authorization URL with expected params and scopes', () => {
    const url = new URL(
      buildLinkedInAuthUrl({
        redirectUri: 'https://example.com/api/linkedin/oauth/callback',
        state: 'nonce-123',
      })
    );
    expect(url.origin + url.pathname).toBe(
      'https://www.linkedin.com/oauth/v2/authorization'
    );
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('client_id')).toBe('86po0lp6hhn6wk');
    expect(url.searchParams.get('redirect_uri')).toBe(
      'https://example.com/api/linkedin/oauth/callback'
    );
    expect(url.searchParams.get('state')).toBe('nonce-123');
    const scope = url.searchParams.get('scope') ?? '';
    for (const expected of [
      'r_basicprofile',
      'r_organization_social',
      'r_organization_social_feed',
      'w_organization_social',
      'w_organization_social_feed',
      'rw_organization_admin',
    ]) {
      expect(scope).toContain(expected);
    }
    expect(scope).not.toContain('openid');
  });

  it('exchanges an authorization code for tokens', async () => {
    const fetchMock = vi.fn<typeof fetch>(
      async () =>
        jsonResponse({
          access_token: 'access-123',
          expires_in: 5184000,
          refresh_token: 'refresh-456',
          refresh_token_expires_in: 31536000,
          scope: 'openid profile r_organization_social w_organization_social',
        })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const tokens = await exchangeCodeForTokens({
      code: 'code-abc',
      redirectUri: 'https://example.com/api/linkedin/oauth/callback',
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://www.linkedin.com/oauth/v2/accessToken'
    );
    const init = fetchMock.mock.calls[0][1];
    expect(init?.method).toBe('POST');
    const body = new URLSearchParams(String(init?.body));
    expect(body.get('grant_type')).toBe('authorization_code');
    expect(body.get('code')).toBe('code-abc');
    expect(body.get('redirect_uri')).toBe(
      'https://example.com/api/linkedin/oauth/callback'
    );
    expect(body.get('client_id')).toBe('86po0lp6hhn6wk');
    expect(body.get('client_secret')).toBe('test-secret');

    expect(tokens).toEqual({
      accessToken: 'access-123',
      expiresIn: 5184000,
      refreshToken: 'refresh-456',
      refreshTokenExpiresIn: 31536000,
      scopes: ['openid', 'profile', 'r_organization_social', 'w_organization_social'],
    });
  });

  it('refreshes an access token using a refresh token', async () => {
    const fetchMock = vi.fn<typeof fetch>(
      async () =>
        jsonResponse({
          access_token: 'new-access',
          expires_in: 5184000,
          refresh_token: 'new-refresh',
          refresh_token_expires_in: 30000000,
          scope: 'r_organization_social w_organization_social',
        })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const tokens = await refreshAccessToken('old-refresh');
    const body = new URLSearchParams(
      String(fetchMock.mock.calls[0][1]?.body)
    );
    expect(body.get('grant_type')).toBe('refresh_token');
    expect(body.get('refresh_token')).toBe('old-refresh');
    expect(tokens.accessToken).toBe('new-access');
    expect(tokens.refreshToken).toBe('new-refresh');
  });

  it('maps OAuth errors to LinkedInApiError', async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse(
        { error: 'invalid_grant', error_description: 'Token expired' },
        400
      )
    ) as unknown as typeof fetch;

    await expect(refreshAccessToken('stale')).rejects.toMatchObject({
      name: 'LinkedInApiError',
      status: 400,
      message: 'Token expired',
    });
  });

  it('reports missing required scopes', () => {
    expect(missingLinkedInScopes(['r_basicprofile'])).toEqual(
      expect.arrayContaining([
        'r_organization_social',
        'w_organization_social',
        'rw_organization_admin',
      ])
    );
    expect(
      missingLinkedInScopes([
        'r_basicprofile',
        'r_organization_social',
        'r_organization_social_feed',
        'w_organization_social',
        'w_organization_social_feed',
        'rw_organization_admin',
      ])
    ).toEqual([]);
  });
});

describe('LinkedIn member and organization helpers', () => {
  it('reads the authenticated member from /v2/me', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        id: 'abc123',
        localizedFirstName: 'Pratyaksh',
        localizedLastName: 'Sharma',
      })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const member = await getLinkedInMemberProfile('token-1');
    expect(member).toEqual({
      memberId: 'abc123',
      memberUrn: 'urn:li:person:abc123',
      name: 'Pratyaksh Sharma',
      email: null,
      pictureUrl: null,
    });
    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://api.linkedin.com/v2/me'
    );
  });

  it('lists only approved administrator organizations', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        elements: [
          {
            organization: 'urn:li:organization:111',
            role: 'ADMINISTRATOR',
            state: 'APPROVED',
            'organization~': {
              localizedName: 'Architech Labs',
              vanityName: 'architech-labs',
            },
          },
          {
            organization: 'urn:li:organization:222',
            role: 'CONTENT_ADMIN',
            state: 'APPROVED',
          },
          {
            organization: 'urn:li:organization:333',
            role: 'ADMINISTRATOR',
            state: 'REJECTED',
          },
        ],
      })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const pages = await listAdminOrganizations('token-1');
    expect(pages).toEqual([
      {
        urn: 'urn:li:organization:111',
        id: '111',
        name: 'Architech Labs',
        vanityName: 'architech-labs',
        logoUrl: null,
      },
    ]);
    const init = fetchMock.mock.calls[0][1];
    const headers = init?.headers as Record<string, string>;
    expect(headers['Linkedin-Version']).toBe('202611');
    expect(headers['X-Restli-Protocol-Version']).toBe('2.0.0');
    expect(headers['X-RestLi-Method']).toBe('FINDER');
  });

  it('falls back to the legacy organization ACL endpoint on 404', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({ message: 'Not Found' }, 404)
      )
      .mockResolvedValueOnce(
        jsonResponse({
          elements: [
            {
              organizationalTarget: 'urn:li:organization:444',
              role: 'ADMINISTRATOR',
              state: 'APPROVED',
            },
          ],
        })
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const pages = await listAdminOrganizations('token-1');
    expect(pages.map((p) => p.id)).toEqual(['444']);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1][0])).toContain(
      '/v2/organizationalEntityAcls'
    );
  });
});

describe('LinkedIn post and comment parsing', () => {
  it('escapes little-text reserved characters', () => {
    expect(escapeLittleText('Hello (world) #launch [x]')).toBe(
      'Hello \\(world\\) \\#launch \\[x\\]'
    );
    expect(escapeLittleText('a\\b')).toBe('a\\\\b');
  });

  it('parses text and image posts', () => {
    expect(
      parsePost({
        id: 'urn:li:share:123',
        author: 'urn:li:organization:111',
        commentary: 'Hello LinkedIn',
        createdAt: 1730000000000,
        visibility: 'PUBLIC',
        lifecycleState: 'PUBLISHED',
      })
    ).toEqual({
      urn: 'urn:li:share:123',
      authorUrn: 'urn:li:organization:111',
      commentary: 'Hello LinkedIn',
      contentType: 'text',
      visibility: 'PUBLIC',
      lifecycleState: 'PUBLISHED',
      mediaUrn: null,
      publishedAt: new Date(1730000000000).toISOString(),
      permalink: 'https://www.linkedin.com/feed/update/urn:li:share:123/',
    });

    const imagePost = parsePost({
      id: 'urn:li:ugcPost:456',
      commentary: 'Image post',
      content: { media: { id: 'urn:li:image:C4E10AQ' } },
    });
    expect(imagePost?.contentType).toBe('image');
    expect(imagePost?.mediaUrn).toBe('urn:li:image:C4E10AQ');
    expect(parsePost({})).toBeNull();
  });

  it('parses comments including parent and reply hints', () => {
    const comment = parseComment({
      commentUrn: 'urn:li:comment:(urn:li:activity:1,2)',
      actor: 'urn:li:person:abc',
      created: { time: 1730000000000 },
      message: { text: 'Nice post' },
      parentComment: 'urn:li:comment:(urn:li:activity:1,9)',
      commentsSummary: {
        selectedComments: ['urn:li:comment:(urn:li:activity:1,3)'],
        totalFirstLevelComments: 1,
      },
    });
    expect(comment).toEqual({
      commentUrn: 'urn:li:comment:(urn:li:activity:1,2)',
      parentCommentUrn: 'urn:li:comment:(urn:li:activity:1,9)',
      actorUrn: 'urn:li:person:abc',
      actorName: null,
      text: 'Nice post',
      commentedAt: new Date(1730000000000).toISOString(),
      hasReplies: true,
      selectedReplyUrns: ['urn:li:comment:(urn:li:activity:1,3)'],
    });
    expect(parseComment({ id: '7102976128625123328' })).toBeNull();
  });

  it('lists organization posts and post comments', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          elements: [
            { id: 'urn:li:share:1', commentary: 'First', createdAt: 1730000000000 },
          ],
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          elements: [
            {
              commentUrn: 'urn:li:comment:(urn:li:share:1,2)',
              actor: 'urn:li:person:abc',
              created: { time: 1730000001000 },
              message: { text: 'Comment' },
            },
          ],
        })
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const posts = await listOrganizationPosts({
      organizationUrn: 'urn:li:organization:111',
      accessToken: 'token',
      count: 10,
    });
    expect(posts).toHaveLength(1);
    expect(posts[0].urn).toBe('urn:li:share:1');

    const comments = await listPostComments({
      postUrn: 'urn:li:share:1',
      accessToken: 'token',
    });
    expect(comments).toHaveLength(1);
    expect(comments[0].text).toBe('Comment');
    const commentUrl = String(fetchMock.mock.calls[1][0]);
    expect(commentUrl).toContain(
      `/rest/socialActions/${encodeURIComponent('urn:li:share:1')}/comments`
    );
  });
});

describe('applyLinkedInBoldMarkup', () => {
  it('converts double-asterisk segments to unicode bold', () => {
    expect(applyLinkedInBoldMarkup('**Bold** text')).toBe('𝗕𝗼𝗹𝗱 text');
  });

  it('converts digits and uppercase inside bold segments', () => {
    expect(applyLinkedInBoldMarkup('**ABC 123**')).toBe('𝗔𝗕𝗖 𝟭𝟮𝟯');
  });

  it('leaves unpaired asterisks and empty segments untouched', () => {
    expect(applyLinkedInBoldMarkup('**unclosed')).toBe('**unclosed');
    expect(applyLinkedInBoldMarkup('****')).toBe('****');
  });

  it('leaves multiline segments untouched', () => {
    expect(applyLinkedInBoldMarkup('**one\ntwo**')).toBe('**one\ntwo**');
  });
});

describe('LinkedIn write helpers', () => {
  it('creates an organization post and escapes commentary', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      new Response(null, {
        status: 201,
        headers: { 'x-restli-id': 'urn:li:share:789' },
      })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await createOrganizationPost({
      organizationUrn: 'urn:li:organization:111',
      commentary: 'Hello (LinkedIn)',
      accessToken: 'token',
      imageUrn: 'urn:li:image:abc',
    });

    expect(result).toEqual({ postUrn: 'urn:li:share:789' });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.linkedin.com/rest/posts');
    expect(init?.method).toBe('POST');
    const headers = init?.headers as Record<string, string>;
    expect(headers['Linkedin-Version']).toBe('202611');
    expect(headers['X-Restli-Protocol-Version']).toBe('2.0.0');
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    expect(body.author).toBe('urn:li:organization:111');
    expect(body.commentary).toBe('Hello \\(LinkedIn\\)');
    expect(body.visibility).toBe('PUBLIC');
    expect(body.lifecycleState).toBe('PUBLISHED');
    expect(body.content).toEqual({ media: { id: 'urn:li:image:abc' } });
  });

  it('converts markdown bold in post commentary before escaping', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      new Response(null, {
        status: 201,
        headers: { 'x-restli-id': 'urn:li:share:999' },
      })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await createOrganizationPost({
      organizationUrn: 'urn:li:organization:111',
      commentary: 'Welcome **Home Automation** today',
      accessToken: 'token',
    });

    const [, init] = fetchMock.mock.calls[0];
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    expect(body.commentary).toBe('Welcome 𝗛𝗼𝗺𝗲 𝗔𝘂𝘁𝗼𝗺𝗮𝘁𝗶𝗼𝗻 today');
    expect(String(body.commentary)).not.toContain('**');
  });

  it('initializes and uploads an image', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          value: {
            uploadUrl: 'https://upload.linkedin.com/abc',
            image: 'urn:li:image:xyz',
          },
        })
      )
      .mockResolvedValueOnce(new Response(null, { status: 201 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const upload = await initializeImageUpload({
      organizationUrn: 'urn:li:organization:111',
      accessToken: 'token',
    });
    expect(upload).toEqual({
      uploadUrl: 'https://upload.linkedin.com/abc',
      imageUrn: 'urn:li:image:xyz',
    });

    await uploadImageBytes({
      uploadUrl: upload.uploadUrl,
      bytes: new Uint8Array([1, 2, 3]),
      contentType: 'image/png',
      accessToken: 'token',
    });
    const [uploadUrl, uploadInit] = fetchMock.mock.calls[1];
    expect(uploadUrl).toBe('https://upload.linkedin.com/abc');
    expect(uploadInit?.method).toBe('PUT');
    const headers = uploadInit?.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer token');
  });

  it('creates a comment reply on a post', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      new Response(null, {
        status: 201,
        headers: {
          'x-restli-id':
            'urn%3Ali%3Acomment%3A%28urn%3Ali%3Aactivity%3A1%2C2%29',
        },
      })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await createOrganizationComment({
      postUrn: 'urn:li:activity:1',
      organizationUrn: 'urn:li:organization:111',
      text: 'Thanks for the comment',
      accessToken: 'token',
      parentCommentUrn: 'urn:li:comment:(urn:li:activity:1,9)',
    });
    expect(result).toEqual({
      commentUrn: 'urn:li:comment:(urn:li:activity:1,2)',
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain(
      `/rest/socialActions/${encodeURIComponent('urn:li:activity:1')}/comments`
    );
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    expect(body).toEqual({
      actor: 'urn:li:organization:111',
      object: 'urn:li:activity:1',
      message: { text: 'Thanks for the comment' },
      parentComment: 'urn:li:comment:(urn:li:activity:1,9)',
    });
  });

  it('surfaces LinkedIn API error details', async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse(
        { message: 'Not enough permissions to access field', serviceErrorCode: 100 },
        403
      )
    ) as unknown as typeof fetch;

    await expect(
      createOrganizationPost({
        organizationUrn: 'urn:li:organization:111',
        commentary: 'Hello',
        accessToken: 'token',
      })
    ).rejects.toMatchObject({
      name: 'LinkedInApiError',
      status: 403,
      code: 100,
    });
    expect(new LinkedInApiError('x', 403, 100).status).toBe(403);
  });
});

describe('LinkedIn analytics helpers', () => {
  const orgUrn = 'urn:li:organization:111';
  const day1 = Date.UTC(2026, 11, 1);
  const day2 = day1 + 24 * 60 * 60 * 1000;

  it('reads the organization network size', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse({ firstDegreeSize: 219145 })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const total = await getOrganizationNetworkSize(orgUrn, 'token');
    expect(total).toBe(219145);
    const url = new URL(String(fetchMock.mock.calls[0][0]));
    expect(url.pathname).toBe(
      '/v2/networkSizes/urn%3Ali%3Aorganization%3A111'
    );
    expect(url.searchParams.get('edgeType')).toBe('CompanyFollowedByMember');
  });

  it('parses time-bound follower gains', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        elements: [
          {
            timeRange: { start: day1, end: day2 },
            followerGains: {
              organicFollowerGain: 223,
              paidFollowerGain: 12,
            },
          },
          {
            timeRange: { start: day2, end: day2 + 86400000 },
            followerGains: { organicFollowerGain: 1, paidFollowerGain: 2 },
          },
        ],
      })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const points = await getFollowerStatistics({
      organizationUrn: orgUrn,
      accessToken: 'token',
      startMs: day1,
      endMs: day2 + 86400000,
    });
    expect(points).toEqual([
      { date: '2026-12-01', gain: 235 },
      { date: '2026-12-02', gain: 3 },
    ]);
    const url = new URL(String(fetchMock.mock.calls[0][0]));
    expect(url.pathname).toBe(
      '/rest/organizationalEntityFollowerStatistics'
    );
    expect(url.searchParams.get('q')).toBe('organizationalEntity');
    expect(url.searchParams.get('organizationalEntity')).toBe(orgUrn);
    expect(url.searchParams.get('timeIntervals')).toBe(
      `(timeRange:(start:${day1},end:${day2 + 86400000}),timeGranularityType:DAY)`
    );
    expect(String(fetchMock.mock.calls[0][0])).toContain(
      `timeIntervals=(timeRange:(start:${day1},end:${day2 + 86400000}),timeGranularityType:DAY)`
    );
  });

  it('parses time-bound page views', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        elements: [
          {
            timeRange: { start: day1, end: day2 },
            totalPageStatistics: {
              views: {
                allPageViews: { pageViews: 120, uniquePageViews: 90 },
              },
            },
          },
        ],
      })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const points = await getPageStatistics({
      organizationUrn: orgUrn,
      accessToken: 'token',
      startMs: day1,
      endMs: day2,
    });
    expect(points).toEqual([
      { date: '2026-12-01', pageViews: 120, uniquePageViews: 90 },
    ]);
    expect(String(fetchMock.mock.calls[0][0])).toContain(
      '/rest/organizationPageStatistics'
    );
  });

  it('parses time-bound share statistics', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        elements: [
          {
            timeRange: { start: day1, end: day2 },
            totalShareStatistics: {
              impressionCount: 1000,
              uniqueImpressionsCount: 800,
              clickCount: 40,
              likeCount: 25,
              commentCount: 7,
              shareCount: 3,
              engagement: 0.075,
            },
          },
        ],
      })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const points = await getShareStatistics({
      organizationUrn: orgUrn,
      accessToken: 'token',
      startMs: day1,
      endMs: day2,
    });
    expect(points).toEqual([
      {
        date: '2026-12-01',
        impressions: 1000,
        uniqueImpressions: 800,
        clicks: 40,
        likes: 25,
        comments: 7,
        shares: 3,
        engagement: 0.075,
      },
    ]);
  });

  it('fetches per-post statistics for shares and ugcPosts', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          elements: [
            {
              share: 'urn:li:share:1',
              totalShareStatistics: {
                impressionCount: 50,
                clickCount: 4,
                likeCount: 6,
                commentCount: 2,
                shareCount: 1,
                engagement: 0.26,
              },
            },
          ],
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          elements: [
            {
              ugcPost: 'urn:li:ugcPost:2',
              totalShareStatistics: {
                impressionCount: 30,
                likeCount: 1,
              },
            },
          ],
        })
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const stats = await getPostShareStatistics({
      organizationUrn: orgUrn,
      accessToken: 'token',
      postUrns: ['urn:li:share:1', 'urn:li:ugcPost:2', 'urn:li:activity:3'],
    });

    expect(stats).toEqual([
      {
        postUrn: 'urn:li:share:1',
        impressions: 50,
        uniqueImpressions: 0,
        clicks: 4,
        likes: 6,
        comments: 2,
        shares: 1,
        engagement: 0.26,
      },
      {
        postUrn: 'urn:li:ugcPost:2',
        impressions: 30,
        uniqueImpressions: 0,
        clicks: 0,
        likes: 1,
        comments: 0,
        shares: 0,
        engagement: 0,
      },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0][0])).toContain(
      `shares=List(${encodeURIComponent('urn:li:share:1')})`
    );
    expect(String(fetchMock.mock.calls[1][0])).toContain(
      `ugcPosts=List(${encodeURIComponent('urn:li:ugcPost:2')})`
    );
  });
});
