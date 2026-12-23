'use client';

import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { money } from '@/lib/phone/money';
import { send } from '@/lib/phone/send';
import { PHONE_KIND_LABEL, type PhoneOffer } from '@/lib/phone/types';

/** Numbers on sale, and the confirmation before one is bought. */
export function NumberOffers({
  offers,
  onBought,
}: {
  offers: PhoneOffer[];
  onBought: () => void;
}) {
  const [offer, setOffer] = useState<PhoneOffer | null>(null);
  const [buying, setBuying] = useState(false);

  async function buy() {
    if (!offer) return;
    setBuying(true);
    const bought = await send('/api/phone-numbers', 'POST', {
      offer_id: offer.offerId,
      expected_credits: offer.credits,
    });
    if (bought)
      toast.success(
        `${offer.number} is now yours. Choose who can use it, then make a call.`
      );
    setBuying(false);
    setOffer(null);
    onBought();
  }

  return (
    <>
      {offers.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-sm font-semibold">Get a new number</h2>
          <ul className="space-y-2">
            {offers.map((item) => (
              <li
                key={item.offerId}
                className="border-border bg-card/80 flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4"
              >
                <div>
                  <p className="text-base font-semibold">{item.number}</p>
                  <p className="text-muted-foreground text-xs">
                    {PHONE_KIND_LABEL[item.kind]} ·{' '}
                    {money(item.price, item.currency)} once ·{' '}
                    {money(item.perOutgoingCall, item.currency)} per outgoing
                    call · {money(item.perIncomingCall, item.currency)} per
                    incoming call
                  </p>
                </div>
                <Button size="sm" onClick={() => setOffer(item)}>
                  Get this number
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <Dialog
        open={offer !== null}
        onOpenChange={(open) => !open && !buying && setOffer(null)}
      >
        {offer && (
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Get {offer.number}?</DialogTitle>
              <DialogDescription>
                {money(offer.price, offer.currency)} once. Each answered call
                costs {money(offer.perOutgoingCall, offer.currency)} outgoing
                and {money(offer.perIncomingCall, offer.currency)} incoming. The
                number is added to your organization straight away; you then
                choose who can use it. It cannot be released or swapped later.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button
                variant="outline"
                disabled={buying}
                onClick={() => setOffer(null)}
              >
                Cancel
              </Button>
              <Button disabled={buying} onClick={() => void buy()}>
                {buying && <Loader2 className="size-4 animate-spin" />}
                Get number
              </Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </>
  );
}
