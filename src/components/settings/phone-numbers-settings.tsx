'use client';

import Link from 'next/link';
import { Loader2 } from 'lucide-react';
import { NumberOffers } from '@/components/phone/number-offers';
import { SettingsPanelHead } from '@/components/settings/settings-panel-head';
import { Badge } from '@/components/ui/badge';
import { useAuth } from '@/hooks/use-auth';
import { usePhoneNumbers } from '@/hooks/use-phone-numbers';
import { PHONE_KIND_LABEL, type PhoneNumbersView } from '@/lib/phone/types';

const CARD_CLASS = 'border-border bg-card/80 rounded-lg border p-4';

/** Why there is nothing to buy, when there is nothing to buy. */
function emptyReason(view: PhoneNumbersView) {
  if (view.setupPending)
    return 'Phone numbers are still being set up. Please check back soon.';
  if (view.contactUs) return 'To get a phone number, please contact us.';
  if (view.offers.length === 0)
    return 'There are no numbers on sale right now. Please contact us to get one.';
  return null;
}

export function PhoneNumbersSettings() {
  const { isPlatformOwner } = useAuth();
  const { view, loading, failed, reload } = usePhoneNumbers();
  const numbers = view?.numbers ?? [];
  const reason = view ? emptyReason(view) : null;

  return (
    <section>
      <SettingsPanelHead
        title="Phone numbers"
        description="Numbers your organization can call from and be called on. Buy a new one here."
      />

      {loading && !view && (
        <Loader2 className="text-primary h-5 w-5 animate-spin" />
      )}
      {failed && (
        <p className={`${CARD_CLASS} text-muted-foreground text-sm`}>
          Phone numbers could not be loaded. Refresh the page to try again.
        </p>
      )}

      {view && (
        <div className="space-y-6">
          {numbers.length > 0 && (
            <div className="space-y-2">
              <h2 className="text-sm font-semibold">Your numbers</h2>
              <ul className="space-y-2">
                {numbers.map((number) => (
                  <li
                    key={number.id}
                    className={`${CARD_CLASS} flex items-center justify-between gap-3`}
                  >
                    <div>
                      <p className="text-base font-semibold">{number.number}</p>
                      <p className="text-muted-foreground text-xs">
                        {PHONE_KIND_LABEL[number.kind]}
                      </p>
                    </div>
                    <Badge variant="secondary">
                      {number.paused ? 'Paused' : 'Active'}
                    </Badge>
                  </li>
                ))}
              </ul>
              <p className="text-muted-foreground text-sm">
                <Link href="/phone" className="text-primary underline">
                  Open Phone
                </Link>{' '}
                to make calls and choose who can use each number.
              </p>
            </div>
          )}

          <NumberOffers offers={view.offers} onBought={reload} />

          {reason && (
            <p className={`${CARD_CLASS} text-muted-foreground text-sm`}>
              {reason}
            </p>
          )}

          {isPlatformOwner && (
            <p className="text-muted-foreground text-sm">
              <Link href="/platform" className="text-primary underline">
                Platform console
              </Link>
              : give numbers to organizations.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
