import { redirect } from 'next/navigation';
import { loadSessionAccess } from '@/lib/auth/permissions';
import { UnauthorizedError } from '@/lib/auth/account';
import { PendingMembership } from '@/components/rbac/pending-membership';

export const metadata = {
  title: 'Waiting for invitation',
  robots: { index: false, follow: false },
};
export const dynamic = 'force-dynamic';
export default async function WaitingPage() {
  const access = await loadSessionAccess().catch((error) => {
    if (error instanceof UnauthorizedError) redirect('/login');
    throw error;
  });
  if (access.isPlatformOwner) redirect('/platform');
  if (access.membership) redirect('/dashboard');
  return <PendingMembership />;
}
