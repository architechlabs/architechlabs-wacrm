'use client';
import { useAuth } from './use-auth';
import {
  hasSessionPermission,
  hasSessionLine,
} from '@/lib/auth/permission-model';
import type { PermissionKey } from '@/lib/auth/permission-registry';

export function usePermission(key: PermissionKey): boolean {
  const { access, profileLoading } = useAuth();
  return !profileLoading && hasSessionPermission(access, key);
}

export function useLinePermission(line: string | null): boolean {
  const { access, profileLoading } = useAuth();
  return !profileLoading && hasSessionLine(access, line);
}
