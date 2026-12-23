'use client';

import { PhoneOutgoing } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useVoiceCallContext } from '@/contexts/voice-call-context';
import { usePermission } from '@/hooks/use-permission';
import { usePhoneNumbers } from '@/hooks/use-phone-numbers';

const TERMINAL = new Set(['ended', 'rejected', 'cancelled']);
const COMPACT =
  'inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50';

interface PhoneCallButtonProps {
  contactName: string;
  toNumber: string;
  conversationId?: string;
  contactId?: string;
  /** Icon only, for the chat header. */
  compact?: boolean;
}

/**
 * Call a contact from one of the account's phone numbers. Renders nothing
 * unless the member can make calls and has a number to call from.
 */
export function PhoneCallButton({
  contactName,
  toNumber,
  conversationId,
  contactId,
  compact,
}: PhoneCallButtonProps) {
  const canMakeCalls = usePermission('calls.make');
  const numbers = (usePhoneNumbers().view?.numbers ?? []).filter(
    (number) => !number.paused
  );
  const { activeCall, startCall } = useVoiceCallContext();
  if (!canMakeCalls || !numbers.length) return null;

  const busy = Boolean(activeCall && !TERMINAL.has(activeCall.state));
  // Called straight from the click so the browser allows audio to start.
  const call = (phoneLineId: string) =>
    void startCall({
      phoneLineId,
      conversationId,
      contactId,
      phone: toNumber,
      contactName,
      toNumber,
    });
  const only = numbers.length === 1 ? numbers[0] : null;
  const label = only ? `Call from ${only.number}` : 'Call from a phone number';
  const content = (
    <>
      <PhoneOutgoing className={compact ? 'h-3.5 w-3.5' : 'size-4'} />
      {!compact && 'Phone call'}
    </>
  );
  const trigger = compact ? (
    <button type="button" className={COMPACT} />
  ) : (
    <Button size="sm" variant="secondary" />
  );

  if (only)
    return compact ? (
      <button
        type="button"
        className={COMPACT}
        disabled={busy}
        aria-label={label}
        title={label}
        onClick={() => call(only.id)}
      >
        {content}
      </button>
    ) : (
      <Button
        size="sm"
        variant="secondary"
        disabled={busy}
        title={label}
        onClick={() => call(only.id)}
      >
        {content}
      </Button>
    );

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={trigger}
        disabled={busy}
        aria-label={label}
        title={label}
      >
        {content}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-56">
        {numbers.map((number) => (
          <DropdownMenuItem key={number.id} onClick={() => call(number.id)}>
            Call from {number.number}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
