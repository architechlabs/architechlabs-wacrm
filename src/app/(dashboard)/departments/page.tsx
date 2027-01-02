'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/hooks/use-auth';
import { DepartmentsSettings } from '@/components/settings/departments-settings';

/**
 * Departments — owner/admin tier only. The sidebar hides this entry for
 * other users and the API/RLS independently requires settings.manage for
 * writes (and settings.view for reads); this client gate is only the UX
 * layer.
 */
export default function DepartmentsPage() {
  const { access, user, loading, profileLoading } = useAuth();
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
  if (!access || !isOrgAdmin) {
    return (
      <div className="p-8">
        <h1 className="text-lg font-semibold">Departments</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Only organization Admins and the Owner can manage departments.
        </p>
      </div>
    );
  }
  return (
    <div className="p-6 lg:p-8">
      <DepartmentsSettings />
    </div>
  );
}
