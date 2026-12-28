import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AsyncLocalStorage } from 'node:async_hooks';
import { NextRequest } from 'next/server';
import {
  API_CACHE_CONTROL,
  PRIVATE_CACHE_CONTROL,
  ROOT_REDIRECT,
} from '@/lib/http/request-policy';

Object.assign(globalThis, { AsyncLocalStorage });
const {
  getRedirectUrl,
  unstable_doesMiddlewareMatch,
  unstable_getResponseFromNextConfig,
} = await import('next/experimental/testing/server');

// --- Scenario knobs the mock reads -----------------------------------------
// `mockUser`         — what getUser() resolves to (a refreshed session ⇒ user,
//                      or null for the logged-out path).
// `refreshedCookies` — cookies Supabase writes via setAll() during getUser(),
//                      i.e. the freshly *rotated* auth token. The whole point
//                      of the test is that these must survive onto whatever
//                      response the middleware returns — including redirects.
let mockUser: { id: string } | null = null;
let mockAuthError: Error | null = null;
let mockAuthException: Error | null = null;
let getUserCallCount = 0;
let refreshedCookies: Array<{
  name: string;
  value: string;
  options: Record<string, unknown>;
}> = [];

vi.mock('@supabase/ssr', () => ({
  createServerClient: (
    _url: string,
    _key: string,
    opts: {
      cookies: { setAll: (c: typeof refreshedCookies) => void };
    }
  ) => ({
    auth: {
      // Mirrors real auth-js: an expired access token is transparently
      // refreshed inside getUser(), which rotates the refresh token and
      // pushes the new cookies through setAll() before resolving.
      getUser: async () => {
        getUserCallCount += 1;
        if (mockAuthException) throw mockAuthException;
        if (refreshedCookies.length) opts.cookies.setAll(refreshedCookies);
        return { data: { user: mockUser }, error: mockAuthError };
      },
    },
  }),
}));

// Imported after the mock is registered.
const { config, middleware } = await import('./middleware');

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://test.supabase.co';
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key';
  mockUser = null;
  mockAuthError = null;
  mockAuthException = null;
  getUserCallCount = 0;
  refreshedCookies = [];
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => vi.restoreAllMocks());

const ROTATED = {
  name: 'sb-test-auth-token',
  value: 'rotated-refresh-token',
  options: { path: '/', httpOnly: true },
};

describe('middleware — refreshed auth cookies survive redirects', () => {
  it('leaves OAuth code verification to the callback without clearing its PKCE cookie', async () => {
    mockAuthError = new Error('Auth session missing');
    const request = new NextRequest(
      'https://app.test/auth/callback?code=test-code',
      {
        headers: { cookie: 'sb-test-auth-token-code-verifier=test-verifier' },
      }
    );
    const response = await middleware(request);
    expect(getUserCallCount).toBe(0);
    expect(response.cookies.getAll()).toEqual([]);
    expect(response.headers.get('cache-control')).toBe(PRIVATE_CACHE_CONTROL);
    expect(response.headers.get('location')).toBeNull();
  });
  it('carries the rotated token when redirecting a signed-in user off /login', async () => {
    mockUser = { id: 'user-1' };
    refreshedCookies = [ROTATED];

    const res = await middleware(new NextRequest('https://app.test/login'));

    // Redirect to /dashboard…
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toContain('/dashboard');
    // …and the rotated cookie MUST ride along, otherwise the browser keeps
    // replaying the now-consumed refresh token and the session wedges until
    // the user manually clears cookies.
    expect(res.cookies.get(ROTATED.name)?.value).toBe(ROTATED.value);
    expect(res.headers.get('cache-control')).toBe(PRIVATE_CACHE_CONTROL);
  });

  it('carries the rotated token when redirecting an unauth user to /login', async () => {
    mockUser = null;
    // Even on the logged-out path getUser() may emit cookie writes (e.g.
    // clearing a dead session); those must not be dropped on the redirect.
    refreshedCookies = [{ ...ROTATED, value: 'cleared' }];

    const res = await middleware(new NextRequest('https://app.test/dashboard'));

    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toContain('/login');
    expect(res.cookies.get(ROTATED.name)?.value).toBe('cleared');
    expect(res.headers.get('cache-control')).toBe(PRIVATE_CACHE_CONTROL);
  });

  it('redirects a signed-in user with an invite token to /join/<token>', async () => {
    mockUser = { id: 'user-1' };
    refreshedCookies = [ROTATED];

    const res = await middleware(
      new NextRequest('https://app.test/login?invite=abc123')
    );

    expect(res.headers.get('location')).toContain('/join/abc123');
    expect(res.cookies.get(ROTATED.name)?.value).toBe(ROTATED.value);
    expect(res.headers.get('cache-control')).toBe(PRIVATE_CACHE_CONTROL);
  });

  it('passes through (no redirect) for a signed-in user on a protected page', async () => {
    mockUser = { id: 'user-1' };
    refreshedCookies = [ROTATED];

    const res = await middleware(new NextRequest('https://app.test/dashboard'));

    // No redirect — the normal NextResponse.next() already carries cookies.
    expect(res.headers.get('location')).toBeNull();
    expect(res.cookies.get(ROTATED.name)?.value).toBe(ROTATED.value);
    expect(res.headers.get('cache-control')).toBe(PRIVATE_CACHE_CONTROL);
  });
});

describe('middleware — verified user header handoff', () => {
  it('forwards the verified user id upstream after a successful getUser', async () => {
    mockUser = { id: 'user-1' };
    refreshedCookies = [ROTATED];

    const res = await middleware(new NextRequest('https://app.test/dashboard'));

    // Next serializes forwarded request headers as x-middleware-request-*.
    // Critically this must survive the post-auth rebuild even though the
    // header is only set after getUser() — and the rotated auth cookie
    // must come along too.
    expect(res.headers.get('x-middleware-request-x-wacrm-user-id')).toBe(
      'user-1'
    );
    expect(res.cookies.get(ROTATED.name)?.value).toBe(ROTATED.value);
  });

  it('overwrites a forged inbound header with the verified id', async () => {
    mockUser = { id: 'user-1' };

    const res = await middleware(
      new NextRequest('https://app.test/dashboard', {
        headers: { 'x-wacrm-user-id': 'forged-user' },
      })
    );

    expect(res.headers.get('x-middleware-request-x-wacrm-user-id')).toBe(
      'user-1'
    );
  });

  it('strips a forged inbound header when there is no valid session', async () => {
    mockUser = null;

    const res = await middleware(
      new NextRequest('https://app.test/api/linkedin/sync', {
        method: 'POST',
        headers: { 'x-wacrm-user-id': 'forged-user' },
      })
    );

    expect(res.headers.get('x-middleware-request-x-wacrm-user-id')).toBeNull();
  });

  it('forwards the rotated session cookie upstream, not the consumed one', async () => {
    mockUser = { id: 'user-1' };
    refreshedCookies = [ROTATED];

    const res = await middleware(
      new NextRequest('https://app.test/dashboard', {
        headers: { cookie: 'sb-test-auth-token=consumed-token' },
      })
    );

    // request.cookies.set() writes through to the ORIGINAL request
    // headers, not to the forwarded copy — the sync inside middleware
    // must re-copy it so upstream handlers read the rotated session.
    const upstreamCookie = res.headers.get('x-middleware-request-cookie');
    expect(upstreamCookie).toContain('sb-test-auth-token=rotated-refresh-token');
    expect(upstreamCookie).not.toContain('consumed-token');
  });
});

describe('root redirect avoids duplicate middleware auth', () => {
  const nextConfig = {
    async redirects() {
      return [ROOT_REDIRECT];
    },
  };

  it('sends an unauthenticated root request through dashboard auth once', async () => {
    expect(
      unstable_doesMiddlewareMatch({
        config,
        nextConfig: {},
        url: '/',
      })
    ).toBe(false);

    const rootResponse = await unstable_getResponseFromNextConfig({
      url: 'https://app.test/',
      nextConfig,
    });
    expect(rootResponse.status).toBe(307);
    expect(getRedirectUrl(rootResponse)).toBe('https://app.test/dashboard');

    const dashboardResponse = await middleware(
      new NextRequest('https://app.test/dashboard')
    );
    expect(dashboardResponse.headers.get('location')).toBe(
      'https://app.test/login'
    );
    expect(getUserCallCount).toBe(1);
  });

  it('sends an authenticated root request through dashboard auth once', async () => {
    mockUser = { id: 'user-1' };

    const rootResponse = await unstable_getResponseFromNextConfig({
      url: 'https://app.test/',
      nextConfig,
    });
    expect(rootResponse.status).toBe(307);
    expect(getRedirectUrl(rootResponse)).toBe('https://app.test/dashboard');

    const dashboardResponse = await middleware(
      new NextRequest('https://app.test/dashboard')
    );
    expect(dashboardResponse.headers.get('location')).toBeNull();
    expect(getUserCallCount).toBe(1);
  });

  it('keeps protected, API, and webhook routes inside middleware', () => {
    for (const url of [
      '/dashboard',
      '/inbox',
      '/api/whatsapp/config',
      '/api/whatsapp/webhook',
    ]) {
      expect(
        unstable_doesMiddlewareMatch({ config, nextConfig: {}, url }),
        url
      ).toBe(true);
    }
  });
});

describe('middleware — failed auth is controlled', () => {
  const SESSION_COOKIE = {
    name: 'sb-test-auth-token',
    value: 'stale-session',
  };

  it('redirects a missing session from a protected route', async () => {
    const res = await middleware(new NextRequest('https://app.test/dashboard'));

    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe('https://app.test/login');
    expect(console.error).not.toHaveBeenCalled();
  });

  it('keeps an ordinary missing-session auth result quiet', async () => {
    mockAuthError = new Error('Auth session missing');

    const res = await middleware(new NextRequest('https://app.test/dashboard'));

    expect(res.status).toBe(307);
    expect(console.error).not.toHaveBeenCalled();
  });

  it('clears an expired or revoked session and redirects to login', async () => {
    mockAuthError = new Error('Invalid Refresh Token: Already Used');

    const req = new NextRequest('https://app.test/dashboard', {
      headers: { cookie: `${SESSION_COOKIE.name}=${SESSION_COOKIE.value}` },
    });
    const res = await middleware(req);

    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe('https://app.test/login');
    expect(res.cookies.get(SESSION_COOKIE.name)?.value).toBe('');
    expect(res.cookies.get(SESSION_COOKIE.name)?.maxAge).toBe(0);
  });

  it('turns a thrown refresh failure into a redirect instead of rejecting', async () => {
    const accessToken = 'access-token-value-that-must-never-be-logged';
    const refreshToken = 'refresh-token-value-that-must-never-be-logged';
    const cookieValue = 'cookie-value-that-must-never-be-logged';
    const supabaseKey = 'supabase-api-key-that-must-never-be-logged';
    mockAuthException = new TypeError(
      `refresh request failed; Authorization: Bearer ${accessToken}; ` +
        `refresh_token=${refreshToken}; cookie=${cookieValue}; api_key=${supabaseKey}`
    );

    const req = new NextRequest('https://app.test/dashboard', {
      headers: { cookie: `${SESSION_COOKIE.name}=${SESSION_COOKIE.value}` },
    });
    const responsePromise = middleware(req);
    await expect(responsePromise).resolves.toBeInstanceOf(Response);
    const res = await responsePromise;

    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe('https://app.test/login');
    expect(res.cookies.get(SESSION_COOKIE.name)?.value).toBe('');

    expect(console.error).toHaveBeenCalledTimes(1);
    const [label, details] = vi.mocked(console.error).mock.calls[0];
    expect(label).toBe('[middleware] Supabase auth validation threw');
    expect(details).toEqual({
      errorName: 'TypeError',
      errorType: 'Error',
      message: expect.stringContaining('refresh request failed'),
      pathname: '/dashboard',
    });
    const serializedDetails = JSON.stringify(details);
    expect(serializedDetails).not.toContain(accessToken);
    expect(serializedDetails).not.toContain(refreshToken);
    expect(serializedDetails).not.toContain(cookieValue);
    expect(serializedDetails).not.toContain(supabaseKey);
  });

  it('does not redirect or share state between two valid session requests', async () => {
    mockUser = { id: 'same-user' };

    const [sessionA, sessionB] = await Promise.all([
      middleware(
        new NextRequest('https://app.test/dashboard', {
          headers: { cookie: 'sb-test-auth-token=session-a' },
        })
      ),
      middleware(
        new NextRequest('https://app.test/dashboard', {
          headers: { cookie: 'sb-test-auth-token=session-b' },
        })
      ),
    ]);

    expect(sessionA.headers.get('location')).toBeNull();
    expect(sessionB.headers.get('location')).toBeNull();
  });

  it('returns 401 instead of throwing for an authenticated API auth error', async () => {
    mockAuthException = new TypeError('auth storage failed');

    const res = await middleware(
      new NextRequest('https://app.test/api/whatsapp/config')
    );

    expect(res.status).toBe(401);
    expect(res.headers.get('cache-control')).toBe(API_CACHE_CONTROL);
    await expect(res.json()).resolves.toEqual({ error: 'Unauthorized' });
  });
});
