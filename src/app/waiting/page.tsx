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
  // Membership first: an impersonating Platform Owner carries a synthesized
  // workspace membership and belongs in the dashboard, not the console.
  if (access.membership) redirect('/dashboard');
  if (access.isPlatformOwner) redirect('/platform');
  return <PendingMembership />;
}
