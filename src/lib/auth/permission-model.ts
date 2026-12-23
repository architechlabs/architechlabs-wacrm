import type {
  PermissionDefinition,
  PermissionKey,
} from './permission-registry';
import type { AccountRole } from './roles';

export interface RbacSession {
  isPlatformOwner: boolean;
  /**
   * True when the membership/account below are synthesized from the
   * Platform Owner's active workspace (migration 075) rather than a real
   * membership row. Optional because pre-075 RPC responses lack the key;
   * undefined reads as false, which is the correct legacy behavior.
   */
  impersonating?: boolean;
  membership: {
    account_id: string;
    user_id: string;
    membership_role: 'owner' | 'admin' | 'member';
    role_id: string | null;
    status: 'active' | 'deactivated';
    effective_permissions: string[];
  } | null;
  account: {
    id: string;
    name: string;
    owner_user_id: string | null;
    status: 'active' | 'suspended';
    default_currency: string;
  } | null;
  lineGrants: string[];
}

export function isActiveSession(session: RbacSession | null): boolean {
  return (
    !!session &&
    session.membership?.status === 'active' &&
    // An impersonating Platform Owner stays operational inside suspended
    // organizations — inspection and remediation are the point of the
    // workspace. Real memberships keep the hard suspension block.
    (session.account?.status === 'active' || !!session.impersonating) &&
    session.membership.account_id === session.account?.id
  );
}

export function hasSessionPermission(
  session: RbacSession | null,
  key: string
): boolean {
  return (
    isActiveSession(session) &&
    !key.startsWith('platform.') &&
    !!session?.membership?.effective_permissions.includes(key)
  );
}

export function hasSessionLine(
  session: RbacSession | null,
  id: string | null
): boolean {
  return (
    isActiveSession(session) &&
    (['owner', 'admin'].includes(session?.membership?.membership_role ?? '') ||
      (id !== null && !!session?.lineGrants.includes(id)))
  );
}

export function legacyRoleFor(session: RbacSession | null): AccountRole | null {
  if (!isActiveSession(session) || !session?.membership || !session.account)
    return null;
  if (
    session.membership.membership_role === 'owner' ||
    session.account.owner_user_id === session.membership.user_id
  )
    return 'owner';
  if (session.membership.membership_role === 'admin') return 'admin';
  return session.membership.effective_permissions.some(
    (key) => !key.endsWith('.view')
  )
    ? 'agent'
    : 'viewer';
}

export function canDelegatePermission(
  session: RbacSession | null,
  permission: PermissionDefinition
): boolean {
  return (
    permission.delegable &&
    !permission.platform_only &&
    hasSessionPermission(session, permission.key)
  );
}

export const LEGACY_CAPABILITIES = {
  'manage-members': 'members.permissions',
  'edit-settings': 'settings.manage',
  'send-messages': 'inbox.send',
} as const satisfies Record<string, PermissionKey>;

export const PAGE_PERMISSIONS: Record<string, PermissionKey> = {
  '/dashboard': 'dashboard.view',
  '/inbox': 'inbox.view',
  '/recordings': 'calls.recordings',
  '/instagram': 'instagram.view',
  '/linkedin': 'linkedin.view',
  '/contacts': 'contacts.view',
  '/pipelines': 'deals.view',
  '/broadcasts': 'campaigns.view',
  '/automations': 'automations.view',
  '/flows': 'automations.view',
  '/agents': 'ai.view',
};
