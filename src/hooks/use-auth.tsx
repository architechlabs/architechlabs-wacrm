'use client';

import {
  createContext,
  useContext,
  useEffect,
  useState,
  useCallback,
  useMemo,
  useRef,
  type ReactNode,
} from 'react';
import { createClient } from '@/lib/supabase/client';
import type { User } from '@supabase/supabase-js';
import { DEFAULT_CURRENCY } from '@/lib/currency';
import type { AccountRole } from '@/lib/auth/roles';
import { ProfileInitializationCoordinator } from '@/lib/auth/profile-initialization';
import { readWithTimeout } from '@/lib/http/read-with-timeout';
import {
  hasSessionPermission,
  legacyRoleFor,
  type RbacSession,
} from '@/lib/auth/permission-model';

interface Profile {
  id: string;
  full_name: string | null;
  email: string;
  avatar_url: string | null;
  role: string | null;
  /**
   * Opted-in beta feature keys for this account. No current feature
   * reads this — Flows was the last user and went to soft-GA in PR
   * #134 — but the column survives for future beta gates.
   */
  beta_features: string[];
  account_id: string | null;
  account_role: AccountRole | null;
}

interface AccountSummary {
  id: string;
  name: string;
  /** Default deal currency (ISO-4217). NOT NULL DEFAULT 'USD' in the
   *  DB (migration 021); narrowed to DEFAULT_CURRENCY when absent. */
  default_currency: string;
}

/**
 * Whether we managed to establish what this user may do.
 *
 * `unlinked` and `error` are the states worth surfacing: every RLS
 * policy checks `is_account_member(account_id, …)` and every `useCan`
 * gate returns false without a role, so in both the app silently
 * becomes read-only — the whole UI renders, and nothing saves. That is
 * indistinguishable from a bug unless we say so (issue #471).
 */
export type AccountStatus =
  /** Profile row still in flight. */
  | 'loading'
  /** Account + role resolved; normal operation. */
  | 'ready'
  | 'pending'
  | 'platform'
  | 'suspended'
  | 'deactivated'
  /** Signed in, but no profile row / no account / no role on it. */
  | 'unlinked'
  /** The profile lookup itself failed after retrying. */
  | 'error';

interface AuthContextValue {
  access: RbacSession | null;
  isPlatformOwner: boolean;
  user: User | null;
  profile: Profile | null;
  /**
   * Session-level loading. Flips to false as soon as we know whether
   * a user is signed in, *without* waiting for the profile row. Use
   * this for chrome (sidebar / header) that can render with just the
   * user object.
   */
  loading: boolean;
  /**
   * Profile-row loading. Stays true until `fetchProfile` settles
   * (success, missing row, or error). Code that branches on
   * `profile.beta_features` MUST gate on this — otherwise it sees the
   * `{ loading: false, profile: null }` window during initial load
   * and may take the "not opted in" branch incorrectly.
   */
  profileLoading: boolean;
  signOut: () => Promise<void>;
  /** Re-fetch the current user's profile row — call after a save from
   *  the settings form so header/sidebar reflect the change without a
   *  full page reload. */
  refreshProfile: () => Promise<void>;

  // ----------------------------------------------------------
  // Account-scoped context (added by the account-sharing series)
  //
  // All of these are nullable until `profileLoading` is false.
  // After the profile resolves they're guaranteed to be set,
  // because migration 017 made `account_id` / `account_role`
  // NOT NULL on `profiles`.
  // ----------------------------------------------------------

  /**
   * Outcome of resolving this user's account + role. Anything other
   * than `ready` means writes will be rejected — render
   * `<AccountAccessAlert />` (already mounted in the dashboard shell)
   * rather than letting the user discover it one failed save at a time.
   */
  accountStatus: AccountStatus;
  /** Underlying message when `accountStatus` is 'error' / 'unlinked'. */
  accountStatusDetail: string | null;
  /** Account id the current user belongs to. Null while loading. */
  accountId: string | null;
  /** Role within that account. Null while loading. */
  accountRole: AccountRole | null;
  /** Lightweight account meta — id + name + default_currency. Null while loading. */
  account: AccountSummary | null;
  /** Account default deal currency. Falls back to DEFAULT_CURRENCY
   *  while loading or when no account is resolved, so callers can use
   *  it unconditionally. */
  defaultCurrency: string;
  /** True if `accountRole === 'owner'`. */
  isOwner: boolean;
  /** True if `accountRole === 'admin'` (does NOT include owner — use canManageMembers for "admin or above"). */
  isAdmin: boolean;
  /** True if `accountRole === 'agent'`. */
  isAgent: boolean;
  /** True if `accountRole === 'viewer'`. */
  isViewer: boolean;
  /** True if the caller can manage members (admin+). */
  canManageMembers: boolean;
  /** True if the caller can edit account-wide settings (admin+). */
  canEditSettings: boolean;
  /** True if the caller can send messages and edit operational data (agent+). */
  canSendMessages: boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

/** Attempts at the profile lookup, including the first. */
const PROFILE_FETCH_ATTEMPTS = 2;
const PROFILE_FETCH_RETRY_MS = 1500;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Shape of the `profiles` select below. */
interface ProfileRow {
  id: string;
  full_name: string | null;
  email: string;
  avatar_url: string | null;
  role: string | null;
  beta_features: string[] | null;
  account_id: string | null;
  account_role: string | null;
}

/**
 * AuthProvider — wrap this around the dashboard layout.
 * Makes ONE getSession() call for the whole tree instead of one per
 * component, avoiding internal lock contention in the Supabase client.
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const [access, setAccess] = useState<RbacSession | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [account, setAccount] = useState<AccountSummary | null>(null);
  const [loading, setLoading] = useState(true);
  // Why the account/role couldn't be established, when it couldn't.
  // Null on the happy path.
  const [statusDetail, setStatusDetail] = useState<string | null>(null);
  // Tracked separately from `loading`. The session settles fast (one
  // local cookie read); the profile fetch crosses the network and
  // settles later. Callers that gate on `profile.*` need to know which
  // window they're in — see the type doc above.
  const [profileLoading, setProfileLoading] = useState(true);

  // Only successful initialization is sticky. Failed attempts remain
  // retryable on a later auth event or refreshProfile() call.
  const lastInitializedUserIdRef = useRef<string | null>(null);
  const authEventVersionRef = useRef(0);
  const [profileInitialization] = useState(
    () => new ProfileInitializationCoordinator()
  );

  // Shared across init, auth-state-change listener, and the exposed
  // refreshProfile() callback. Reads the current session's user id and
  // pulls the matching profile row along with its account summary.
  const fetchProfile = useCallback(
    async (userId: string, options?: { background?: boolean }) => {
      if (!profileInitialization.isActive(userId)) return;
      if (!options?.background) setProfileLoading(true);
      setStatusDetail(null);
      await profileInitialization.run(
        userId,
        async (isCurrent) => {
          const supabase = createClient();
          try {
            // The RBAC context does not depend on the profile row, so
            // it fires in parallel with the profile fetch instead of
            // behind it — one less serial roundtrip on the critical
            // path of every page's first load. The noop catch marks
            // rejections as handled even when the profile path returns
            // early and never awaits this promise.
            const rbacPromise = readWithTimeout((signal) =>
              supabase.rpc('get_rbac_context').abortSignal(signal)
            );
            rbacPromise.catch(() => {});
            let data: ProfileRow | null = null;
            for (let attempt = 1; ; attempt++) {
              const result = await readWithTimeout((signal) =>
                supabase
                  .from('profiles')
                  .select(
                    'id, full_name, email, avatar_url, beta_features, account_id'
                  )
                  .eq('user_id', userId)
                  .abortSignal(signal)
                  .maybeSingle()
              );

              if (!result.error) {
                data = result.data as ProfileRow | null;
                break;
              }

              const error = result.error;
              console.error('[AuthProvider] fetchProfile error:', {
                message: error.message,
                details: error.details,
                hint: error.hint,
                code: error.code,
              });
              // One hiccup here used to lock the session read-only for good:
              // the profile stayed null, so every `useCan` gate answered
              // false and no page offered a way to recover (issue #471).
              // Retry, then hand the reason to the UI.
              if (attempt < PROFILE_FETCH_ATTEMPTS) {
                await sleep(PROFILE_FETCH_RETRY_MS);
                continue;
              }
              if (isCurrent()) {
                lastInitializedUserIdRef.current = null;
                setStatusDetail(error.message);
              }
              return;
            }

            if (data) {
              // Load the account with a plain lookup by id instead of an
              // embedded FK join. The embed (`account:accounts!inner(...)`)
              // forces PostgREST to resolve the profiles.account_id →
              // accounts.id relationship from its schema cache; a stale cache
              // (common right after a migration adds the FK) makes it fail
              // hard with PGRST200 and blanks the whole profile — the user
              // then loses account context everywhere (issue #294). A point
              // lookup by id needs no relationship inference, so the profile
              // (with account_id / account_role) still resolves even if the
              // account name lookup itself can't.
              //
              // The lookup fires NOW, keyed on the profile's own account_id,
              // in parallel with the rbac RPC — instead of behind it. The
              // rbac context resolves to this same account for every normal
              // (non-impersonated) session, so the row is usually already
              // loaded when rbac settles: one less serial roundtrip on the
              // startup critical path. Platform-owner impersonation resolves
              // to a different account and falls through to a second lookup
              // below, exactly as before. The internal .catch means the
              // promise never rejects, so discarding it is safe.
              const loadAccountRow = (accountId: string) =>
                readWithTimeout((signal) =>
                  supabase
                    .from('accounts')
                    // default_currency added in migration 021; narrowed to the
                    // USD fallback below for older schemas where it reads null.
                    .select('id, name, default_currency')
                    .eq('id', accountId)
                    .abortSignal(signal)
                    .maybeSingle()
                ).catch(() => ({
                  data: null,
                  error: {
                    message: 'Account summary could not be loaded',
                    details: '',
                    hint: '',
                    code: 'READ_FAILED',
                  },
                }));
              const earlyAccountPromise = data.account_id
                ? loadAccountRow(data.account_id)
                : null;

              // Fired in parallel with the profile fetch above — by
              // now it has usually already resolved.
              const resolved = await rbacPromise;
              if (resolved.error || !resolved.data)
                throw new Error('Could not load access');
              const sessionAccess = resolved.data as RbacSession;
              let accountRow: AccountSummary | null = null;
              if (sessionAccess.account) {
                const wantedId = sessionAccess.account.id;
                const accountResult = await (
                  earlyAccountPromise && wantedId === data.account_id
                    ? earlyAccountPromise
                    : loadAccountRow(wantedId)
                );
                const account = accountResult.data;
                const accountErr = accountResult.error;
                if (accountErr) {
                  console.error('[AuthProvider] fetchAccount error:', {
                    message: accountErr.message,
                    details: accountErr.details,
                    hint: accountErr.hint,
                    code: accountErr.code,
                  });
                } else if (account) {
                  accountRow = {
                    id: account.id,
                    name: account.name,
                    default_currency:
                      account.default_currency ?? DEFAULT_CURRENCY,
                  };
                }
              }

              // Narrow the DB enum into our AccountRole union. The DB
              // constraint should make this unconditional, but a future
              // migration that broadens the enum without updating TS would
              // otherwise crash here — fall back to null and let UI gates
              // treat the caller as least-privileged.
              const accountRole = legacyRoleFor(sessionAccess);

              if (!isCurrent()) return;
              lastInitializedUserIdRef.current = userId;
              setAccess(sessionAccess);
              setProfile({
                id: data.id,
                full_name: data.full_name,
                email: data.email,
                avatar_url: data.avatar_url,
                role: null,
                // `beta_features` is `NOT NULL DEFAULT ARRAY[]` in the DB, but
                // narrow defensively in case the column hasn't been migrated yet
                // (older deployments running 011 lazily) — `null` reads as no
                // opt-ins, which is the safe default for any future beta gate.
                beta_features: data.beta_features ?? [],
                account_id: sessionAccess.membership?.account_id ?? null,
                account_role: accountRole,
              });
              setAccount(accountRow);
              if (!sessionAccess.membership && !sessionAccess.isPlatformOwner) {
                // The row exists but carries no tenancy. Migration 017 made
                // both columns NOT NULL for new signups, so this is a user
                // whose bootstrap didn't complete (handle_new_user swallows a
                // failure as a WARNING) or one predating that migration.
                // Every insert and update they attempt will be denied by RLS.
                setStatusDetail('Waiting for an organization invitation');
              }
            } else {
              if (isCurrent()) {
                setAccess(null);
                lastInitializedUserIdRef.current = null;
                setStatusDetail('no profiles row for the signed-in user');
              }
            }
          } catch (err) {
            console.error('[AuthProvider] fetchProfile threw:', err);
            if (isCurrent()) {
              setAccess(null);
              lastInitializedUserIdRef.current = null;
              setStatusDetail(
                err instanceof Error ? err.message : 'profile fetch failed'
              );
            }
          } finally {
            if (isCurrent()) setProfileLoading(false);
          }
        },
        () => {}
      );
    },
    [profileInitialization]
  );

  const applyAuthUser = useCallback(
    (currentUser: User | null) => {
      const nextUserId = currentUser?.id ?? null;
      const userChanged = profileInitialization.setActiveUser(nextUserId);
      setUser(currentUser);

      if (!currentUser) {
        lastInitializedUserIdRef.current = null;
        setProfile(null);
        setAccount(null);
        setAccess(null);
        setStatusDetail(null);
        setProfileLoading(false);
      } else {
        if (userChanged) {
          lastInitializedUserIdRef.current = null;
          setProfile(null);
          setAccount(null);
          setAccess(null);
        }
        if (currentUser.id !== lastInitializedUserIdRef.current) {
          void fetchProfile(currentUser.id);
        }
      }

      setLoading(false);
    },
    [fetchProfile, profileInitialization]
  );

  useEffect(() => {
    const supabase = createClient();
    let mounted = true;

    const safetyTimer = setTimeout(() => {
      if (mounted) {
        console.warn('[AuthProvider] getSession() timed out after 3s');
        setLoading(false);
        setProfileLoading(false);
      }
    }, 3000);

    const init = async () => {
      const eventVersionAtStart = authEventVersionRef.current;
      try {
        const {
          data: { session },
          error,
        } = await supabase.auth.getSession();

        if (error)
          console.error('[AuthProvider] getSession error:', error.message);

        if (!mounted || eventVersionAtStart !== authEventVersionRef.current)
          return;
        const currentUser = session?.user ?? null;
        applyAuthUser(currentUser);
      } catch (err) {
        console.error('[AuthProvider] init threw:', err);
      } finally {
        if (mounted) setLoading(false);
        clearTimeout(safetyTimer);
      }
    };

    init();

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!mounted) return;
      // A resolved auth event supersedes getSession; don't let its watchdog
      // prematurely mark an in-flight profile read as finished.
      clearTimeout(safetyTimer);
      authEventVersionRef.current += 1;
      const currentUser = session?.user ?? null;
      applyAuthUser(currentUser);
    });

    return () => {
      mounted = false;
      profileInitialization.invalidate();
      clearTimeout(safetyTimer);
      subscription.unsubscribe();
    };
  }, [applyAuthUser, profileInitialization]);

  const signOut = useCallback(async () => {
    const supabase = createClient();
    await supabase.auth.signOut();
    setUser(null);
    setProfile(null);
    setAccount(null);
    setAccess(null);
    window.location.href = '/login';
  }, []);

  const refreshProfile = useCallback(async () => {
    if (!user?.id) return;
    await fetchProfile(user.id, { background: true });
  }, [user?.id, fetchProfile]);

  // Derive the role booleans once per profile change rather than on
  // every consumer render. Cheap regardless, but the memo also gives
  // each derived value a stable identity for React.memo / useEffect
  // dependencies downstream.
  const derived = useMemo(() => {
    const role = profile?.account_role ?? null;
    return {
      accountRole: role,
      accountId: profile?.account_id ?? null,
      isOwner: role === 'owner',
      isAdmin: role === 'admin',
      isAgent: role === 'agent',
      isViewer: role === 'viewer',
      canManageMembers: hasSessionPermission(access, 'members.permissions'),
      canEditSettings: hasSessionPermission(access, 'settings.manage'),
      canSendMessages: hasSessionPermission(access, 'inbox.send'),
    };
  }, [profile?.account_role, profile?.account_id, access]);

  // Signed out is not a broken account — the shell redirects to /login
  // before anything reads this.
  const accountStatus: AccountStatus = !user
    ? 'loading'
    : profileLoading
      ? 'loading'
      : access?.isPlatformOwner && !access?.impersonating
        ? 'platform'
        : access?.account?.status === 'suspended' && !access?.impersonating
          ? 'suspended'
          : access?.membership?.status === 'deactivated'
            ? 'deactivated'
            : access && !access.membership
              ? 'pending'
              : !profile
                ? 'error'
                : derived.accountId && derived.accountRole
                  ? 'ready'
                  : 'unlinked';

  return (
    <AuthContext.Provider
      value={{
        access,
        isPlatformOwner: access?.isPlatformOwner ?? false,
        user,
        profile,
        loading,
        profileLoading,
        signOut,
        refreshProfile,
        account,
        defaultCurrency: account?.default_currency ?? DEFAULT_CURRENCY,
        accountStatus,
        accountStatusDetail: statusDetail,
        ...derived,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

/**
 * useAuth — read the shared auth state from context.
 * Must be used inside an <AuthProvider>.
 */
export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    // Fallback for components rendered outside the provider (shouldn't
    // happen in normal flow, but don't crash the page). Account state
    // collapses to least-privileged null — every `canX` boolean is
    // false so UI gates fail closed.
    return {
      access: null,
      isPlatformOwner: false,
      user: null,
      profile: null,
      loading: false,
      profileLoading: false,
      signOut: async () => {
        window.location.href = '/login';
      },
      refreshProfile: async () => {},
      account: null,
      defaultCurrency: DEFAULT_CURRENCY,
      // Outside the provider there is nothing to resolve yet — 'loading'
      // keeps the access alert from firing on, say, the login page.
      accountStatus: 'loading',
      accountStatusDetail: null,
      accountId: null,
      accountRole: null,
      isOwner: false,
      isAdmin: false,
      isAgent: false,
      isViewer: false,
      canManageMembers: false,
      canEditSettings: false,
      canSendMessages: false,
    };
  }
  return ctx;
}
