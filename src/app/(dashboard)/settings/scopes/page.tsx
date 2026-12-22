'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/hooks/use-auth';
import { usePermission } from '@/hooks/use-permission';
import { PermissionMatrix } from '@/components/rbac/permission-matrix';

/**
 * Permission Scope Management — owner/admin tier only. The sidebar hides this
 * entry for other users and the backend RPC independently rejects non-admin
 * scope mutations; this client gate is only the UX layer. Access is granted
 * through members.permissions, which owner/admin always hold and which is the
 * same gate the rest of the access-management UI uses.
 */
export default function PermissionScopesPage() {
  const { access, user, loading, profileLoading } = useAuth();
  const canManage = usePermission('members.permissions');
  const isOrgAdmin = ['owner', 'admin'].includes(
    access?.membership?.membership_role ?? ''
  );
  const router = useRouter();
  const sessionSettled = !loading && !profileLoading;

  useEffect(() => {
    if (sessionSettled && !user) router.replace('/login');
  }, [sessionSettled, user, router]);

  if (!sessionSettled || !user) {
    return <div className="p-8 text-sm text-muted-foreground">Loading…</div>;
  }
  if (!access || !canManage || !isOrgAdmin) {
    return (
      <div className="p-8">
        <h1 className="text-lg font-semibold">User Permissions</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Only organization Admins and the Owner can manage user permissions.
        </p>
      </div>
    );
  }
  return (
    <div className="p-6 lg:p-8">
      <header className="mb-6">
        <h1 className="text-xl font-semibold">User Permissions</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Review organization users, rename them when needed, and select exactly
          which CRM features and WhatsApp numbers each User can access. Admins
          automatically have full access, except permissions controlled by the
          Platform Owner. Changes are saved through audited access-management
          RPCs and apply only to this organization.
        </p>
      </header>
      <PermissionMatrix />
    </div>
  );
}
