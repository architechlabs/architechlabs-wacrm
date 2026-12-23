'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { PhoneNumber, TeamMember } from '@/lib/phone/types';

const ROLE_LABEL = { owner: 'Owner', admin: 'Admin', member: 'Team member' };

function abilities({ canCall, canReceive }: TeamMember) {
  if (canCall && canReceive) return 'can call and receive';
  if (canCall) return 'can call, not receive';
  if (canReceive) return 'can receive, not call';
  return 'role does not allow calling yet';
}

/** Choose which team members can use one number. */
export function NumberTeamDialog({
  number,
  onClose,
}: {
  number: PhoneNumber;
  onClose: () => void;
}) {
  const url = `/api/phone-numbers/${number.id}/team`;
  const [members, setMembers] = useState<TeamMember[] | null>(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch(url, { cache: 'no-store' }).catch(() => null);
    const body = (await res?.json().catch(() => null)) as {
      members?: TeamMember[];
      error?: string;
    } | null;
    if (res?.ok && body?.members) {
      setMembers(body.members);
      setError('');
    } else {
      setError(body?.error || 'Could not load your team.');
    }
  }, [url]);

  useEffect(() => {
    const timer = setTimeout(() => void load());
    return () => clearTimeout(timer);
  }, [load]);

  async function toggle(member: TeamMember, allowed: boolean) {
    setSaving(member.userId);
    const res = await fetch(url, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: member.userId, allowed }),
    }).catch(() => null);
    if (!res?.ok) {
      const body = (await res?.json().catch(() => null)) as {
        error?: string;
      } | null;
      toast.error(body?.error || 'That did not work. Please try again.');
    }
    await load();
    setSaving(null);
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Who can use {number.number}</DialogTitle>
          <DialogDescription>
            Ticked people see this number and its calls. Whether they can call
            or receive depends on their role.
          </DialogDescription>
        </DialogHeader>

        {error ? (
          <div className="space-y-2 text-sm">
            <p className="text-muted-foreground">{error}</p>
            <Button size="sm" variant="secondary" onClick={() => void load()}>
              Try again
            </Button>
          </div>
        ) : members === null ? (
          <div className="flex justify-center py-6">
            <Loader2 className="text-primary h-5 w-5 animate-spin" />
          </div>
        ) : (
          <ul className="max-h-72 space-y-1 overflow-y-auto">
            {members.map((member) => (
              <li key={member.userId}>
                <label className="flex items-center gap-3 rounded-md px-1 py-2">
                  <Checkbox
                    checked={member.hasNumber}
                    disabled={!member.editable || saving !== null}
                    onCheckedChange={(checked) =>
                      void toggle(member, checked === true)
                    }
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">
                      {member.name}
                    </span>
                    <span className="text-muted-foreground block text-xs">
                      {ROLE_LABEL[member.role]}
                      {member.role === 'member'
                        ? ` · ${abilities(member)}`
                        : ' · always has access'}
                    </span>
                  </span>
                  {saving === member.userId && (
                    <Loader2 className="size-4 animate-spin" />
                  )}
                </label>
              </li>
            ))}
          </ul>
        )}

        {members && !members.some((member) => member.role === 'member') && (
          <p className="text-muted-foreground text-xs">
            There is nobody else to add yet.{' '}
            <Link href="/settings?tab=members" className="underline">
              Invite a team member
            </Link>
            .
          </p>
        )}
        <p className="text-muted-foreground text-xs">
          To let someone call or receive,{' '}
          <Link href="/settings/scopes" className="underline">
            change their permissions
          </Link>
          .
        </p>

        <DialogFooter>
          <Button onClick={onClose}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
