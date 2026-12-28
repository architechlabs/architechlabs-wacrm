// ============================================================
// Server-side account context — for API routes and server
// components. Reads the caller's profile + account in one round
// trip and verifies role on demand.
//
// IMPORTANT: this module is server-only. It imports the Supabase
// SSR client (`@/lib/supabase/server`), which reads `next/headers`
// cookies. Importing it from a client component will fail at
// build time with the standard Next.js "You're importing a
// component that needs `next/headers`" error — that's the
// boundary check; we don't need the `server-only` package.
//
// Calling convention
// ------------------
// API routes don't need to redo `supabase.auth.getUser()` — they
// receive a fully-loaded context from `requireRole`:
//
//   try {
//     const ctx = await requireRole("admin");
//     // ctx.supabase — the SSR client (RLS scoped to this user)
//     // ctx.userId  — auth.uid()
//     // ctx.accountId / ctx.role / ctx.account
//   } catch (err) {
//     return errorResponse(err); // see toErrorResponse() below
//   }
// ============================================================

import { NextResponse } from 'next/server';
import { headers } from 'next/headers';
import type { SupabaseClient } from '@supabase/supabase-js';

import { createClient } from '@/lib/supabase/server';
import { VERIFIED_USER_HEADER } from '@/lib/http/request-policy';
import { hasMinRole, type AccountRole } from './roles';
import {
  hasSessionPermission,
  legacyRoleFor,
  type RbacSession,
} from './permission-model';
import type { PermissionKey } from './permission-registry';

// ------------------------------------------------------------
// Errors
//
// Custom classes so API routes can map a single `catch` to the
// right HTTP status without sprinkling 401/403 strings everywhere.
// ------------------------------------------------------------

export class UnauthorizedError extends Error {
  readonly status = 401 as const;
  constructor(message = 'Unauthorized') {
    super(message);
    this.name = 'UnauthorizedError';
  }
}

export class ForbiddenError extends Error {
  readonly status = 403 as const;
  constructor(message = 'Forbidden') {
    super(message);
    this.name = 'ForbiddenError';
  }
}

/**
 * Convert one of the typed errors above (or anything else) into a
 * `NextResponse`. Routes can do:
 *
 *   } catch (err) {
 *     return toErrorResponse(err);
 *   }
 *
 * Unknown errors collapse to 500 with the generic message — we
 * never leak `err.message` for non-classified errors to keep
 * server internals out of the wire.
 */
export function toErrorResponse(err: unknown): NextResponse {
  if (err instanceof UnauthorizedError || err instanceof ForbiddenError) {
    return NextResponse.json({ error: err.message }, { status: err.status });
  }
  console.error('[toErrorResponse] uncategorized error:', err);
  return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
}

// ------------------------------------------------------------
// Account context
// ------------------------------------------------------------

export interface AccountContext {
  /** Supabase SSR client, RLS scoped to the calling user. */
  supabase: SupabaseClient;
  /** `auth.uid()` for the caller. Always defined when this resolves. */
  userId: string;
  /** Caller's account_id from their profile row. */
  accountId: string;
  /** Caller's role within their account. */
  role: AccountRole;
  /** Lightweight account meta — id + name. */
  account: { id: string; name: string };
  access: RbacSession;
}

/**
 * Resolve the caller's user + account + role in one round trip.
 *
 * Throws `UnauthorizedError` if there's no Supabase session.
 * Throws `ForbiddenError` if the profile is missing account
 * fields (shouldn't happen post-017 migration; defensive guard
 * against profile rows that pre-date the backfill or were
 * inserted by hand).
 *
 * Use `requireRole(min)` instead when the route also needs a
 * minimum-role check — it's a thin wrapper over this.
 */
const UUID_SHAPE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Resolve the caller's user id, preferring the middleware-verified
 * header over a duplicate auth-server round trip.
 *
 * The proxy layer runs `supabase.auth.getUser()` on every request
 * already (inbound copies of the header are stripped there before
 * verification, so it cannot be spoofed) — trusting it here removes
 * one worker→Supabase round trip from EVERY API request. When the
 * header is absent (`/auth/callback`, tests, or any execution path
 * middleware doesn't cover) we verify directly, exactly as before.
 *
 * Either way the result is cross-checked below against the
 * `get_rbac_context` membership, which derives from the request's
 * real JWT — a mismatched context still fails closed with 403.
 */
export async function resolveUserId(supabase: SupabaseClient): Promise<string> {
  let verified: string | null = null;
  try {
    verified = (await headers()).get(VERIFIED_USER_HEADER);
  } catch {
    // headers() throws outside a request scope (tests, scripts). That's
    // exactly the "not verified" case — fall through to direct auth.
  }
  if (verified && UUID_SHAPE.test(verified)) {
    return verified;
  }

  const {
    data: { user },
    error: userErr,
  } = await supabase.auth.getUser();
  if (userErr || !user) {
    throw new UnauthorizedError();
  }
  return user.id;
}

export async function getCurrentAccount(): Promise<AccountContext> {
  const supabase = await createClient();

  const userId = await resolveUserId(supabase);

  const { data, error } = await supabase.rpc('get_rbac_context');
  if (error || !data)
    throw new ForbiddenError('Could not load account context');
  const access = data as RbacSession;
  // A Platform Owner without an active workspace has no tenant access at
  // all. Inside a workspace the synthesized membership is a legitimate
  // context: the owner may operate the organization, including suspended
  // ones (inspection and remediation are the point of entering).
  if (access.isPlatformOwner && !access.impersonating)
    throw new ForbiddenError('Use the Platform console');
  if (!access.membership || !access.account)
    throw new ForbiddenError('Waiting for an organization invitation');
  if (access.account.status !== 'active' && !access.impersonating)
    throw new ForbiddenError('Organization is suspended');
  if (access.membership.status !== 'active')
    throw new ForbiddenError('Membership is deactivated');
  if (
    access.membership.user_id !== userId ||
    access.membership.account_id !== access.account.id
  ) {
    throw new ForbiddenError('Invalid membership context');
  }
  const role = legacyRoleFor(access);
  if (!role) throw new ForbiddenError('Could not load account context');
  return {
    supabase,
    userId,
    accountId: access.account.id,
    role,
    account: { id: access.account.id, name: access.account.name },
    access,
  };
}

/**
 * Resolve the caller's account context and enforce a minimum role.
 *
 * Throws `UnauthorizedError` / `ForbiddenError` as documented on
 * `getCurrentAccount`, plus `ForbiddenError("Insufficient role")`
 * when the caller is below `min`.
 */
export async function requireRole(min: AccountRole): Promise<AccountContext> {
  const ctx = await getCurrentAccount();
  if (!hasMinRole(ctx.role, min)) {
    throw new ForbiddenError(
      `This action requires the '${min}' role or higher`
    );
  }
  return ctx;
}

export async function requirePermission(
  key: PermissionKey
): Promise<AccountContext> {
  const ctx = await getCurrentAccount();
  if (!hasSessionPermission(ctx.access, key))
    throw new ForbiddenError(`Missing permission: ${key}`);
  return ctx;
}

/**
 * Passes when the caller holds at least one of `keys`. Used where several
 * independent capabilities legitimately share a read path (e.g. polling
 * voice call state is needed by viewers, callers and receivers alike).
 */
export async function requireAnyPermission(
  keys: readonly PermissionKey[]
): Promise<AccountContext> {
  const ctx = await getCurrentAccount();
  if (!keys.some((key) => hasSessionPermission(ctx.access, key)))
    throw new ForbiddenError(`Missing permission: ${keys.join(' | ')}`);
  return ctx;
}
