'use client';

import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/hooks/use-auth';
import { usePermission } from '@/hooks/use-permission';
import type { PhoneNumbersView } from '@/lib/phone/types';

// One request shared by the sidebar, the call buttons and the Phone page.
let cache: { key: string; view: Promise<PhoneNumbersView | null> } | null =
  null;

function load(key: string) {
  if (cache?.key !== key) {
    const view = fetch('/api/phone-numbers')
      .then((res) =>
        res.ok ? (res.json() as Promise<PhoneNumbersView>) : null
      )
      .catch(() => null)
      .then((result) => {
        // Retry on the next mount instead of remembering a failure.
        if (!result && cache?.view === view) cache = null;
        return result;
      });
    cache = { key, view };
  }
  return cache.view;
}

/** The phone numbers this member can use. `view` is null when unavailable. */
export function usePhoneNumbers() {
  const { user, accountId } = useAuth();
  const canView = usePermission('calls.view');
  const canMake = usePermission('calls.make');
  const canReceive = usePermission('calls.receive');
  const key =
    user && accountId && (canView || canMake || canReceive)
      ? `${user.id}:${accountId}`
      : null;
  const [state, setState] = useState<{
    key: string;
    view: PhoneNumbersView | null;
  } | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!key) return;
    let current = true;
    void load(key).then((view) => {
      if (current) setState({ key, view });
    });
    return () => {
      current = false;
    };
  }, [key, version]);

  const reload = useCallback(() => {
    cache = null;
    setVersion((value) => value + 1);
  }, []);

  const ready = state !== null && state.key === key;
  return {
    view: ready ? state.view : null,
    loading: Boolean(key) && !ready,
    /** The list could not be loaded, as opposed to being empty. */
    failed: ready && state.view === null,
    /** This member's role has no calling permission at all. */
    noAccess: Boolean(user && accountId) && !key,
    reload,
  };
}
