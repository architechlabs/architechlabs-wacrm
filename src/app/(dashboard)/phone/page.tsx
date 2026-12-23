'use client';

import {
  useCallback,
  useEffect,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import { format } from 'date-fns';
import {
  Loader2,
  Phone,
  PhoneIncoming,
  PhoneMissed,
  PhoneOutgoing,
  Users,
} from 'lucide-react';
import { toast } from 'sonner';
import { NumberTeamDialog } from '@/components/phone/number-team-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useVoiceCallContext } from '@/contexts/voice-call-context';
import { useAuth } from '@/hooks/use-auth';
import { usePermission } from '@/hooks/use-permission';
import { usePhoneNumbers } from '@/hooks/use-phone-numbers';
import {
  callDurationSeconds,
  callLogState,
  formatCallDuration,
  isNegativeCallState,
  type CallLogState,
} from '@/lib/inbox/call-timeline';
import { money } from '@/lib/phone/money';
import { numberStatus } from '@/lib/phone/status';
import {
  PHONE_KIND_LABEL,
  type IncomingChoice,
  type PhoneNumber,
  type PhoneOffer,
} from '@/lib/phone/types';
import { createClient } from '@/lib/supabase/client';
import { cn } from '@/lib/utils';
import type { VoiceCall } from '@/types';

type PhoneCallRow = VoiceCall & { contacts?: { name: string | null } | null };

const SELECT_CLASS =
  'border-border bg-muted text-foreground focus:border-primary/50 h-9 rounded-md border px-3 text-sm outline-none';
const CARD_CLASS = 'border-border bg-card/80 rounded-lg border p-4';
const TERMINAL = new Set(['ended', 'rejected', 'cancelled']);

const STATE_LABEL: Record<CallLogState, string> = {
  connecting: 'Connecting',
  ringing: 'Ringing',
  ongoing: 'In progress',
  completed: 'Answered',
  missed: 'Missed',
  no_answer: 'No answer',
  declined: 'Declined',
  cancelled: 'Cancelled',
  failed: 'Did not connect',
};

const INCOMING_LABEL: Record<IncomingChoice, string> = {
  always: 'Ring in this app',
  no_answer: 'Ring office phones first, then this app',
  site: 'Ring office phones only',
};

function Notice({ children }: { children: ReactNode }) {
  return (
    <p className={cn(CARD_CLASS, 'text-muted-foreground text-sm')}>
      {children}
    </p>
  );
}

async function send(url: string, method: string, body: unknown) {
  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (res.ok) return true;
  const data = (await res.json().catch(() => null)) as {
    error?: string;
  } | null;
  toast.error(data?.error || 'That did not work. Please try again.');
  return false;
}

export default function PhonePage() {
  const { accountId } = useAuth();
  const { view, loading, failed, noAccess, reload } = usePhoneNumbers();
  const canCall = usePermission('calls.make');
  const { activeCall, startCall } = useVoiceCallContext();
  const [fromId, setFromId] = useState('');
  const [to, setTo] = useState('');
  const [calls, setCalls] = useState<PhoneCallRow[]>([]);
  const [saving, setSaving] = useState<string | null>(null);
  const [offer, setOffer] = useState<PhoneOffer | null>(null);
  const [buying, setBuying] = useState(false);
  const [teamFor, setTeamFor] = useState<PhoneNumber | null>(null);

  const numbers = view?.numbers ?? [];
  const usable = numbers.filter((number) => !number.paused);
  const from = usable.find((number) => number.id === fromId) ?? usable[0];
  const busy = Boolean(activeCall && !TERMINAL.has(activeCall.state));
  const callState = activeCall?.state;
  const enabled = Boolean(view?.enabled);

  const loadCalls = useCallback(async () => {
    if (!accountId || !enabled) return;
    const { data } = await createClient()
      .from('voice_calls')
      .select('*, contacts(name)')
      .eq('account_id', accountId)
      .not('phone_line_id', 'is', null)
      .order('created_at', { ascending: false })
      .limit(30);
    setCalls((data ?? []) as PhoneCallRow[]);
  }, [accountId, enabled]);

  // Again whenever a call moves on, so history follows along.
  useEffect(() => {
    const timer = setTimeout(() => void loadCalls(), 500);
    return () => clearTimeout(timer);
  }, [loadCalls, callState]);

  function call(number: PhoneNumber, destination: string, name?: string) {
    void startCall({
      phoneLineId: number.id,
      phone: destination,
      contactName: name || destination,
      toNumber: destination,
    });
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (from && to.trim() && !busy) call(from, to.trim());
  }

  async function setIncoming(number: PhoneNumber, incoming: IncomingChoice) {
    setSaving(number.id);
    if (await send(`/api/phone-numbers/${number.id}`, 'PATCH', { incoming })) {
      toast.success('Saved. It can take a minute to take effect.');
    }
    reload();
    setSaving(null);
  }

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
    reload();
  }

  // Only the first load blanks the page; reloads keep what is on screen.
  if (loading && !view) {
    return (
      <div className="flex justify-center py-16">
        <Loader2 className="text-primary h-6 w-6 animate-spin" />
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-3xl space-y-6">
      <div>
        <h1 className="text-xl font-semibold">Phone</h1>
        <p className="text-muted-foreground text-sm">
          Call customers and take their calls on your own phone numbers, right
          here in the browser.
        </p>
      </div>

      {noAccess && (
        <Notice>
          Your role does not include calling. Ask your administrator to allow
          it.
        </Notice>
      )}

      {failed && (
        <div
          className={cn(
            CARD_CLASS,
            'flex flex-wrap items-center justify-between gap-3 text-sm'
          )}
        >
          <p className="text-muted-foreground">
            We could not load your phone numbers.
          </p>
          <Button size="sm" variant="secondary" onClick={reload}>
            Try again
          </Button>
        </div>
      )}

      {view?.setupPending && (
        <Notice>
          Phone numbers are still being set up. Nothing can be bought or called
          yet. Please try again later, or contact us.
        </Notice>
      )}

      {view && !view.enabled && !view.setupPending && (
        <Notice>
          {!view.isAdmin
            ? 'You have not been given a phone number yet. Ask your administrator to add you to one.'
            : 'There is no phone number available for your organization right now. Please contact us to get one.'}
        </Notice>
      )}

      {view?.isAdmin && numbers.length === 0 && view.offers.length > 0 && (
        <div className={cn(CARD_CLASS, 'text-sm')}>
          <p className="font-semibold">Get your first number</p>
          <ol className="text-muted-foreground mt-2 list-decimal space-y-1 pl-5">
            <li>Choose a number below.</li>
            <li>Pick who on your team can use it.</li>
            <li>Call a contact, right from this page or their profile.</li>
          </ol>
        </div>
      )}

      {numbers.length > 0 && !from && (
        <Notice>
          Calling is switched off on your numbers at the moment. Please contact
          us.
        </Notice>
      )}

      {from && !canCall && (
        <Notice>
          Your role does not allow making calls. Ask your administrator if you
          need it.
        </Notice>
      )}

      {canCall && from && (
        <form onSubmit={submit} className={cn(CARD_CLASS, 'space-y-3')}>
          <h2 className="text-sm font-semibold">Make a call</h2>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={from.id}
              onChange={(event) => setFromId(event.target.value)}
              aria-label="Call from"
              className={SELECT_CLASS}
            >
              {usable.map((number) => (
                <option key={number.id} value={number.id}>
                  From {number.number}
                </option>
              ))}
            </select>
            <Input
              type="tel"
              value={to}
              onChange={(event) => setTo(event.target.value)}
              aria-label="Number to call"
              placeholder="Number to call, e.g. +91 98765 43210"
              className="border-border bg-muted min-w-56 flex-1"
            />
            <Button type="submit" disabled={busy || !to.trim()}>
              <Phone className="size-4" />
              Call
            </Button>
          </div>
        </form>
      )}

      {numbers.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-sm font-semibold">Your numbers</h2>
          <ul className="space-y-2">
            {numbers.map((number) => {
              const status = numberStatus(number);
              return (
                <li
                  key={number.id}
                  className={cn(
                    CARD_CLASS,
                    'flex flex-wrap items-center justify-between gap-3'
                  )}
                >
                  <div className="min-w-0">
                    <p className="text-base font-semibold">{number.number}</p>
                    <p className="text-muted-foreground flex flex-wrap items-center gap-2 text-xs">
                      {PHONE_KIND_LABEL[number.kind]}
                      <Badge variant="outline">{status.label}</Badge>
                    </p>
                    <p className="text-muted-foreground mt-1 text-xs">
                      {status.detail}
                    </p>
                  </div>
                  {view?.isAdmin && (
                    <div className="flex flex-wrap items-end gap-2">
                      {number.canRingHere && !number.paused && (
                        <label className="text-muted-foreground flex flex-col gap-1 text-xs">
                          When someone calls this number
                          <select
                            value={number.incoming}
                            disabled={saving === number.id}
                            onChange={(event) =>
                              void setIncoming(
                                number,
                                event.target.value as IncomingChoice
                              )
                            }
                            className={SELECT_CLASS}
                          >
                            {Object.entries(INCOMING_LABEL).map(
                              ([value, label]) => (
                                <option key={value} value={value}>
                                  {label}
                                </option>
                              )
                            )}
                          </select>
                        </label>
                      )}
                      <Button
                        variant="secondary"
                        onClick={() => setTeamFor(number)}
                      >
                        <Users className="size-4" />
                        Who can use it
                      </Button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          {view?.isAdmin && (
            <p className="text-muted-foreground text-xs">
              Numbers stay with your organization. To release or move one,
              contact us.
            </p>
          )}
        </section>
      )}

      {numbers.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-sm font-semibold">Recent calls</h2>
          {calls.length === 0 ? (
            <p className={cn(CARD_CLASS, 'text-muted-foreground text-sm')}>
              No calls yet. Calls you make and receive show up here.
            </p>
          ) : (
            <ul className="space-y-2">
              {calls.map((row) => {
                const inbound = row.direction === 'inbound';
                const party = inbound ? row.from_number : row.to_number;
                const state = callLogState(row);
                const negative = isNegativeCallState(state);
                const duration = callDurationSeconds(row);
                const Icon = negative
                  ? PhoneMissed
                  : inbound
                    ? PhoneIncoming
                    : PhoneOutgoing;
                const line = usable.find((n) => n.id === row.phone_line_id);
                return (
                  <li
                    key={row.id}
                    className={cn(CARD_CLASS, 'flex items-center gap-3 py-3')}
                  >
                    <Icon
                      className={cn(
                        'h-4 w-4 shrink-0',
                        negative ? 'text-red-500' : 'text-muted-foreground'
                      )}
                    />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">
                        {row.contacts?.name || party}
                      </p>
                      <p className="text-muted-foreground truncate text-xs">
                        {[
                          inbound ? 'Incoming' : 'Outgoing',
                          STATE_LABEL[state],
                          duration === null
                            ? null
                            : formatCallDuration(duration),
                          inbound ? row.to_number : row.from_number,
                          format(new Date(row.created_at), 'd MMM, HH:mm'),
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                    </div>
                    {canCall && line && party.startsWith('+') && (
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={busy}
                        onClick={() =>
                          call(line, party, row.contacts?.name ?? undefined)
                        }
                      >
                        Call back
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}

      {view && view.offers.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-sm font-semibold">Get a new number</h2>
          <ul className="space-y-2">
            {view.offers.map((item) => (
              <li
                key={item.offerId}
                className={cn(
                  CARD_CLASS,
                  'flex flex-wrap items-center justify-between gap-3'
                )}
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

      {view?.contactUs && (
        <Notice>Want another phone number? Contact us to get a number.</Notice>
      )}

      {view?.canBuy && view.offers.length === 0 && numbers.length > 0 && (
        <Notice>
          No more numbers are available to buy right now. Contact us if you need
          one.
        </Notice>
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

      {teamFor && (
        <NumberTeamDialog
          key={teamFor.id}
          number={teamFor}
          onClose={() => setTeamFor(null)}
        />
      )}
    </div>
  );
}
