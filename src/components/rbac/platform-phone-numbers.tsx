'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { money } from '@/lib/phone/money';
import {
  PHONE_KIND_LABEL,
  type PhoneOffer,
  type PlatformPhoneView,
} from '@/lib/phone/types';

const SELECT_CLASS =
  'border-border bg-muted text-foreground focus:border-primary/50 h-9 w-full rounded-md border px-3 text-sm outline-none';
const URL = '/api/platform/phone-numbers';

/** Platform owner: give a number to any organization. */
export function PlatformPhoneNumbers({
  organizations,
}: {
  organizations: { id: string; name: string }[];
}) {
  const [view, setView] = useState<PlatformPhoneView | null>(null);
  const [error, setError] = useState('');
  const [accountId, setAccountId] = useState('');
  const [offerId, setOfferId] = useState('');
  const [confirming, setConfirming] = useState<PhoneOffer | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch(URL, { cache: 'no-store' }).catch(() => null);
    const body = (await res?.json().catch(() => null)) as
      (PlatformPhoneView & { error?: string }) | null;
    if (res?.ok && body) {
      setView(body);
      setError('');
    } else {
      setError(body?.error || 'Could not load phone numbers.');
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => void load());
    return () => clearTimeout(timer);
  }, [load]);

  const offer = view?.offers.find((item) => item.offerId === offerId);
  const organization = organizations.find((item) => item.id === accountId);
  const nameOf = (id: string) =>
    organizations.find((item) => item.id === id)?.name ?? id;

  function review(event: FormEvent) {
    event.preventDefault();
    if (offer && organization) setConfirming(offer);
  }

  async function assign() {
    if (!confirming || !organization) return;
    setBusy(true);
    const res = await fetch(URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        account_id: organization.id,
        offer_id: confirming.offerId,
        expected_credits: confirming.credits,
      }),
    }).catch(() => null);
    if (res?.ok) {
      toast.success(
        `${confirming.number} now belongs to ${organization.name}.`
      );
      setOfferId('');
    } else {
      const body = (await res?.json().catch(() => null)) as {
        error?: string;
      } | null;
      toast.error(body?.error || 'The number was not assigned. Try again.');
    }
    setConfirming(null);
    await load();
    setBusy(false);
  }

  if (error || !view)
    return (
      <Card>
        <CardContent className="flex items-center justify-between gap-3 py-4 text-sm">
          {error ? (
            <>
              <p className="text-muted-foreground">{error}</p>
              <Button size="sm" variant="secondary" onClick={() => void load()}>
                Try again
              </Button>
            </>
          ) : (
            <Loader2 className="text-primary h-5 w-5 animate-spin" />
          )}
        </CardContent>
      </Card>
    );

  if (!view.available)
    return (
      <Card>
        <CardContent className="text-muted-foreground py-4 text-sm">
          Phone numbers are not switched on for this deployment. Ask Simson to
          allow this app to sell numbers, and check SIMSON_API_TOKEN.
        </CardContent>
      </Card>
    );

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>Assign a number</CardTitle>
          <CardDescription>
            Uses your Simson credit ({money(view.balance, view.currency)}{' '}
            available). Numbers cannot be released or moved afterwards.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {!view.ready ? (
            <p className="text-muted-foreground text-sm">
              The database is not ready for phone numbers yet. Apply migration
              100, then reload.
            </p>
          ) : view.offers.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              No numbers are available to assign. Add a number offer for this
              app in Simson and make sure its gateway is online.
            </p>
          ) : (
            <form
              onSubmit={review}
              className="grid gap-3 lg:grid-cols-[1fr_1fr_auto]"
            >
              <select
                aria-label="Organization"
                value={accountId}
                onChange={(event) => setAccountId(event.target.value)}
                className={SELECT_CLASS}
              >
                <option value="">Choose an organization…</option>
                {organizations.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
              <select
                aria-label="Number"
                value={offerId}
                onChange={(event) => setOfferId(event.target.value)}
                className={SELECT_CLASS}
              >
                <option value="">Choose a number…</option>
                {view.offers.map((item) => (
                  <option key={item.offerId} value={item.offerId}>
                    {item.number} · {PHONE_KIND_LABEL[item.kind]} ·{' '}
                    {money(item.price, item.currency)}
                  </option>
                ))}
              </select>
              <Button type="submit" disabled={!offer || !organization}>
                Review
              </Button>
            </form>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Assigned numbers</CardTitle>
        </CardHeader>
        <CardContent>
          {view.lines.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              No organization has a number yet.
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Number</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Organization</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {view.lines.map((line) => (
                  <TableRow key={line.id}>
                    <TableCell className="font-medium">{line.number}</TableCell>
                    <TableCell>{PHONE_KIND_LABEL[line.kind]}</TableCell>
                    <TableCell>{nameOf(line.accountId)}</TableCell>
                    <TableCell>
                      <Badge variant="outline">
                        {line.paused
                          ? 'Paused'
                          : line.canRingHere
                            ? 'Ready'
                            : 'Incoming calls not set up'}
                      </Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {confirming && organization && (
        <Dialog
          open
          onOpenChange={(open) => !open && !busy && setConfirming(null)}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>
                Assign {confirming.number} to {organization.name}?
              </DialogTitle>
              <DialogDescription>
                {money(confirming.price, confirming.currency)} is taken from
                your Simson credit now. Each answered call then costs{' '}
                {money(confirming.perOutgoingCall, confirming.currency)}{' '}
                outgoing and{' '}
                {money(confirming.perIncomingCall, confirming.currency)}{' '}
                incoming. This cannot be undone.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => setConfirming(null)}
              >
                Cancel
              </Button>
              <Button disabled={busy} onClick={() => void assign()}>
                {busy && <Loader2 className="size-4 animate-spin" />}
                Assign number
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
