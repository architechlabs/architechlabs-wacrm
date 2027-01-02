'use client';

import { useEffect, useMemo, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/hooks/use-auth';

export interface DepartmentOption {
  id: string;
  name: string;
  slug: string;
  color: string | null;
}

/**
 * The departments the signed-in member can read, RLS-scoped server-side:
 * admins (settings.view) see every department of the account, agents see
 * only the ones they belong to (migration 112). Used by the inbox for
 * department badges/filters and manual routing, so a missing entry simply
 * means the chip doesn't render — never a crash.
 */
export function useDepartments() {
  const { user, accountId } = useAuth();
  const [departments, setDepartments] = useState<DepartmentOption[]>([]);

  useEffect(() => {
    // No reset on sign-out: the dashboard tree unmounts on logout anyway,
    // matching how the inbox loads its tag definitions.
    if (!user || !accountId) return;
    let cancelled = false;
    const supabase = createClient();
    void (async () => {
      const { data } = await supabase
        .from('departments')
        .select('id, name, slug, color')
        .order('name');
      if (!cancelled) {
        setDepartments((data as DepartmentOption[] | null) ?? []);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user, accountId]);

  const byId = useMemo(() => {
    const map = new Map<string, DepartmentOption>();
    for (const d of departments) map.set(d.id, d);
    return map;
  }, [departments]);

  return { departments, byId };
}
