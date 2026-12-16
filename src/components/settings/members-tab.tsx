'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Copy, Loader2, MailPlus, RotateCcw, Trash2 } from 'lucide-react';
import { useAuth } from '@/hooks/use-auth';
import { usePermission } from '@/hooks/use-permission';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

type Member = {
  account_id: string;
  user_id: string;
  full_name: string | null;
  email: string | null;
  membership_role: 'owner' | 'admin' | 'member' | string;
  status: 'active' | 'deactivated' | string;
  effective_permissions: string[];
  created_at: string;
};

type Invitation = {
  id: string;
  email: string;
  expires_at: string;
  created_at: string;
  accepted_at: string | null;
  revoked_at: string | null;
};

type Role = {
  id: string;
  account_id: string | null;
  name: string;
};

async function readAccess<T>(resource: string): Promise<T[]> {
  const response = await fetch(
    `/api/account/access?resource=${resource}&limit=200&offset=0`,
    { cache: 'no-store' }
  );
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(body.error ?? `Could not load ${resource}`);
  }
  return body.data ?? [];
}

async function mutateAccess(
  action: string,
  target: string | null,
  payload: object = {}
): Promise<{ url?: string; emailSent?: boolean; emailError?: string }> {
  const response = await fetch('/api/account/access', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, target, payload }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(body.error ?? 'Access change failed');
  }
  return body;
}

function memberDisplayName(member: Member) {
  return member.full_name || member.email || member.user_id;
}

function formatDate(value: string) {
  return new Date(value).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

export function MembersTab() {
  const { user, isOwner, isAdmin } = useAuth();
  const isOrgAdmin = isOwner || isAdmin;
  const canViewMembers = usePermission('members.view');
  const canInvite = usePermission('members.invite');
  const canEditMembers = usePermission('members.edit');
  const canDeactivateMembers = usePermission('members.deactivate');

  const [members, setMembers] = useState<Member[]>([]);
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [roles, setRoles] = useState<Role[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [editingMemberId, setEditingMemberId] = useState<string | null>(null);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [nameDraft, setNameDraft] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteUrl, setInviteUrl] = useState('');

  const load = useCallback(async () => {
    const [memberRows, invitationRows, roleRows] = await Promise.all([
      readAccess<Member>('members'),
      readAccess<Invitation>('invitations'),
      canInvite ? readAccess<Role>('roles') : Promise.resolve([]),
    ]);
    setMembers(memberRows);
    setInvitations(
      invitationRows.filter(
        (invitation) =>
          !invitation.accepted_at &&
          !invitation.revoked_at &&
          Date.parse(invitation.expires_at) > Date.now()
      )
    );
    setRoles(roleRows);
  }, [canInvite]);

  useEffect(() => {
    if (!canViewMembers) {
      setLoading(false);
      return;
    }
    setLoading(true);
    load()
      .catch((e) => setError(e instanceof Error ? e.message : 'Could not load members'))
      .finally(() => setLoading(false));
  }, [canViewMembers, load]);

  const sortedMembers = useMemo(
    () =>
      [...members].sort((a, b) => {
        const adminDelta =
          Number(['owner', 'admin'].includes(b.membership_role)) -
          Number(['owner', 'admin'].includes(a.membership_role));
        if (adminDelta) return adminDelta;
        return memberDisplayName(a).localeCompare(memberDisplayName(b));
      }),
    [members]
  );
  const userRole = roles.find(
    (role) => role.account_id !== null && role.name === 'User'
  );

  const runMutation = async (
    key: string,
    operation: () => Promise<void>
  ) => {
    setBusy(key);
    setError(null);
    setMessage(null);
    try {
      await operation();
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Access change failed');
    } finally {
      setBusy(null);
    }
  };

  const editableMember = (member: Member) =>
    member.membership_role === 'member' && member.user_id !== user?.id;

  const saveName = (member: Member) =>
    runMutation(`rename:${member.user_id}`, async () => {
      const fullName = nameDraft.trim();
      if (!fullName) throw new Error('Enter a display name');
      await mutateAccess('rename_member', member.user_id, { full_name: fullName });
      setEditingMemberId(null);
      setNameDraft('');
      setMessage('Member name updated.');
    });

  const changeStatus = (member: Member, status: 'active' | 'deactivated') =>
    runMutation(`status:${member.user_id}`, async () => {
      await mutateAccess('status', member.user_id, { status });
      setMessage(status === 'active' ? 'Member reactivated.' : 'Member deactivated.');
    });

  const removeMember = (member: Member) =>
    runMutation(`remove:${member.user_id}`, async () => {
      await mutateAccess('remove_member', member.user_id);
      setConfirmRemoveId(null);
      setMessage('Member removed from organization.');
    });

  const createInvitation = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!userRole) {
      setError('The zero-permission User role is missing in this organization.');
      return;
    }
    void runMutation('invite', async () => {
      const body = await mutateAccess('invite', null, {
        email: inviteEmail.trim(),
        membership_role: 'member',
        role_id: userRole.id,
        line_ids: [],
      });
      setInviteUrl(body.url ?? '');
      setInviteEmail('');
      setMessage(
        body.emailSent
          ? 'Invitation email sent. You can also copy the one-time link below.'
          : 'Invitation created. Copy the one-time link now.'
      );
    });
  };

  const revokeInvitation = (invitation: Invitation) =>
    runMutation(`revoke:${invitation.id}`, async () => {
      await mutateAccess('revoke_invitation', invitation.id);
      setMessage('Invitation revoked.');
    });

  if (!canViewMembers) {
    return (
      <section className="rounded-xl border bg-card p-5">
        <h2 className="font-semibold">Team members</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          You do not have permission to view organization members.
        </p>
      </section>
    );
  }

  if (loading) {
    return (
      <section className="flex items-center gap-2 rounded-xl border bg-card p-5 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" /> Loading team members…
      </section>
    );
  }

  return (
    <section className="space-y-5 rounded-xl border bg-card p-5">
      <header>
        <h2 className="font-semibold">Team members</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Organization users are either Admins or Users. Admins have full access;
          User permissions are managed from the User Permissions page.
        </p>
      </header>

      {error && (
        <p role="alert" className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-700 dark:bg-red-950/40 dark:text-red-300">
          {error}
        </p>
      )}
      {message && (
        <p role="status" className="rounded-md border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">
          {message}
        </p>
      )}

      {canInvite && (
        <form onSubmit={createInvitation} className="space-y-3 rounded-lg border p-4">
          <div>
            <h3 className="text-sm font-medium">Invite a User</h3>
            <p className="mt-1 text-xs text-muted-foreground">
              New users start with no feature permissions. Grant access after they join.
            </p>
          </div>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input
              type="email"
              required
              value={inviteEmail}
              onChange={(event) => setInviteEmail(event.target.value)}
              placeholder="user@example.com"
              aria-label="Invitation email"
            />
            <Button type="submit" disabled={busy !== null || !userRole}>
              {busy === 'invite' ? <Loader2 className="size-4 animate-spin" /> : <MailPlus className="size-4" />}
              Invite User
            </Button>
          </div>
          {!userRole && (
            <p className="text-xs text-amber-700 dark:text-amber-300">
              The zero-permission User role is missing, so invitations are unavailable in this local organization.
            </p>
          )}
          {inviteUrl && (
            <div className="space-y-2 rounded-md bg-muted p-3">
              <p className="text-xs text-muted-foreground">
                Copy this one-time invitation link now. It will not be shown again.
              </p>
              <div className="flex gap-2">
                <Input readOnly value={inviteUrl} onFocus={(event) => event.currentTarget.select()} />
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void navigator.clipboard.writeText(inviteUrl)}
                >
                  <Copy className="size-4" /> Copy
                </Button>
              </div>
            </div>
          )}
        </form>
      )}

      <div className="overflow-x-auto rounded-lg border">
        <table className="w-full min-w-[760px] text-sm">
          <thead className="bg-muted/60 text-left">
            <tr>
              <th className="px-3 py-2 font-medium">User</th>
              <th className="px-3 py-2 font-medium">Role</th>
              <th className="px-3 py-2 font-medium">Status</th>
              <th className="px-3 py-2 font-medium">Permissions</th>
              <th className="px-3 py-2 text-right font-medium">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {sortedMembers.map((member) => {
              const isAdmin = ['owner', 'admin'].includes(member.membership_role);
              const canRename = canEditMembers && editableMember(member);
              const canChangeStatus = canDeactivateMembers && editableMember(member);
              const canRemove = isOrgAdmin && canDeactivateMembers && editableMember(member);
              const editing = editingMemberId === member.user_id;
              const confirmingRemove = confirmRemoveId === member.user_id;
              return (
                <tr key={member.user_id}>
                  <td className="px-3 py-3">
                    {editing ? (
                      <div className="flex max-w-sm gap-2">
                        <Input
                          value={nameDraft}
                          maxLength={120}
                          onChange={(event) => setNameDraft(event.target.value)}
                          aria-label="Member display name"
                        />
                        <Button
                          type="button"
                          size="sm"
                          disabled={busy !== null || !nameDraft.trim()}
                          onClick={() => void saveName(member)}
                        >
                          Save
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setEditingMemberId(null);
                            setNameDraft('');
                          }}
                        >
                          Cancel
                        </Button>
                      </div>
                    ) : (
                      <>
                        <div className="font-medium">{memberDisplayName(member)}</div>
                        <div className="text-xs text-muted-foreground">{member.email}</div>
                      </>
                    )}
                  </td>
                  <td className="px-3 py-3">
                    <Badge variant={isAdmin ? 'default' : 'secondary'}>
                      {isAdmin ? 'Admin' : 'User'}
                    </Badge>
                  </td>
                  <td className="px-3 py-3">
                    <Badge variant={member.status === 'active' ? 'secondary' : 'destructive'}>
                      {member.status}
                    </Badge>
                  </td>
                  <td className="px-3 py-3 text-muted-foreground">
                    {isAdmin ? 'Full access' : `${member.effective_permissions.length} enabled`}
                  </td>
                  <td className="px-3 py-3">
                    <div className="flex justify-end gap-2">
                      {!editing && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={!canRename || busy !== null}
                          onClick={() => {
                            setEditingMemberId(member.user_id);
                            setNameDraft(member.full_name ?? '');
                          }}
                        >
                          Rename
                        </Button>
                      )}
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={!canChangeStatus || busy !== null}
                        onClick={() =>
                          void changeStatus(
                            member,
                            member.status === 'active' ? 'deactivated' : 'active'
                          )
                        }
                      >
                        {busy === `status:${member.user_id}` ? (
                          <Loader2 className="size-3.5 animate-spin" />
                        ) : member.status === 'active' ? (
                          'Deactivate'
                        ) : (
                          <RotateCcw className="size-3.5" />
                        )}
                        {member.status === 'active' ? '' : ' Reactivate'}
                      </Button>
                      {isOrgAdmin && (
                        confirmingRemove ? (
                          <>
                            <Button
                              type="button"
                              size="sm"
                              variant="destructive"
                              disabled={!canRemove || busy !== null}
                              onClick={() => void removeMember(member)}
                            >
                              {busy === `remove:${member.user_id}` ? (
                                <Loader2 className="size-3.5 animate-spin" />
                              ) : (
                                'Confirm remove'
                              )}
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={busy !== null}
                              onClick={() => setConfirmRemoveId(null)}
                            >
                              Cancel
                            </Button>
                          </>
                        ) : (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="text-destructive hover:text-destructive"
                            disabled={!canRemove || busy !== null}
                            onClick={() => setConfirmRemoveId(member.user_id)}
                          >
                            <Trash2 className="size-3.5" /> Remove
                          </Button>
                        )
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {invitations.length > 0 && (
        <div className="rounded-lg border">
          <div className="border-b px-3 py-2 text-sm font-medium">Pending invitations</div>
          <ul className="divide-y text-sm">
            {invitations.map((invitation) => (
              <li key={invitation.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                <div>
                  <div className="font-medium">{invitation.email}</div>
                  <div className="text-xs text-muted-foreground">
                    Expires {formatDate(invitation.expires_at)}
                  </div>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy !== null}
                  onClick={() => void revokeInvitation(invitation)}
                >
                  Revoke
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
