import { notFound, redirect, unstable_rethrow } from 'next/navigation';
import { requirePlatformOwner } from '@/lib/auth/permissions';
import { UnauthorizedError } from '@/lib/auth/account';
import { PlatformConsole } from '@/components/rbac/platform-console';

export const metadata = {
  title: 'Platform governance',
  robots: { index: false, follow: false },
};
export const dynamic = 'force-dynamic';
export default async function PlatformPage() {
  try {
    await requirePlatformOwner();
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof UnauthorizedError) redirect('/login');
    notFound();
  }
  return <PlatformConsole />;
}
