'use client';

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Loader2, Pencil, Plus, Trash2, X } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { useCan } from '@/hooks/use-can';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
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
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { SettingsPanelHead } from './settings-panel-head';

const PRESET_COLORS = [
  { name: 'red', value: '#ef4444' },
  { name: 'orange', value: '#f97316' },
  { name: 'amber', value: '#f59e0b' },
  { name: 'emerald', value: '#10b981' },
  { name: 'cyan', value: '#06b6d4' },
  { name: 'blue', value: '#3b82f6' },
  { name: 'violet', value: '#8b5cf6' },
  { name: 'pink', value: '#ec4899' },
];

const DEFAULT_COLOR = PRESET_COLORS[5].value;

interface DepartmentMemberView {
  user_id: string;
  full_name: string | null;
  avatar_url: string | null;
  level: number;
}

interface DepartmentView {
  id: string;
  name: string;
  slug: string;
  color: string | null;
  created_at: string;
  members: DepartmentMemberView[];
}

interface RosterMember {
  user_id: string;
  full_name: string | null;
  avatar_url: string | null;
}

interface EditState {
  id: string;
  name: string;
  slug: string;
  color: string;
}

function initialOf(name: string | null | undefined): string {
  return (name ?? '?').trim().charAt(0).toUpperCase() || '?';
}

/**
 * Departments — routing groups (Sales, Support, …) with members that
 * carry an escalation level (1-3). Read requires settings.view; the
 * editing controls are hidden without settings.manage.
 */
export function DepartmentsSettings() {
  const t = useTranslations('Settings.departments');
  const canEdit = useCan('edit-settings');

  const [loading, setLoading] = useState(true);
  const [departments, setDepartments] = useState<DepartmentView[]>([]);
  const [roster, setRoster] = useState<RosterMember[]>([]);

  const [newName, setNewName] = useState('');
  const [newColor, setNewColor] = useState(DEFAULT_COLOR);
  const [creating, setCreating] = useState(false);

  const [editing, setEditing] = useState<EditState | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<DepartmentView | null>(null);
  const [deleting, setDeleting] = useState(false);

  const [pendingMember, setPendingMember] = useState<Record<string, string>>({});
  const [pendingLevel, setPendingLevel] = useState<Record<string, string>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setLoading(true);
      const res = await fetch('/api/departments', { cache: 'no-store' });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error ?? 'Failed to load departments');
      setDepartments(
        (json?.departments ?? []).slice().sort((a: DepartmentView, b: DepartmentView) =>
          a.name.localeCompare(b.name)
        )
      );
      setRoster(json?.members ?? []);
    } catch (err) {
      console.error('Failed to fetch departments:', err);
      toast.error(t('failedToLoad'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleCreate() {
    const name = newName.trim();
    if (!name) return;
    try {
      setCreating(true);
      const res = await fetch('/api/departments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, color: newColor }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error ?? 'Failed to create department');
      setDepartments((prev) =>
        [...prev, json.department as DepartmentView].sort((a, b) =>
          a.name.localeCompare(b.name)
        )
      );
      setNewName('');
      setNewColor(DEFAULT_COLOR);
      toast.success(t('created'));
    } catch (err) {
      console.error('Create department error:', err);
      toast.error(err instanceof Error ? err.message : t('failedToSave'));
    } finally {
      setCreating(false);
    }
  }

  function openEdit(dept: DepartmentView) {
    setEditing({
      id: dept.id,
      name: dept.name,
      slug: dept.slug,
      color: dept.color ?? DEFAULT_COLOR,
    });
  }

  async function handleSaveEdit() {
    if (!editing) return;
    try {
      setSavingEdit(true);
      const res = await fetch(`/api/departments/${editing.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: editing.name,
          slug: editing.slug,
          color: editing.color,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error ?? 'Failed to update department');
      const updated = json.department as Omit<DepartmentView, 'members'>;
      setDepartments((prev) =>
        prev
          .map((dept) =>
            dept.id === updated.id ? { ...dept, ...updated } : dept
          )
          .sort((a, b) => a.name.localeCompare(b.name))
      );
      setEditing(null);
      toast.success(t('updated'));
    } catch (err) {
      console.error('Update department error:', err);
      toast.error(err instanceof Error ? err.message : t('failedToSave'));
    } finally {
      setSavingEdit(false);
    }
  }

  async function handleDelete() {
    if (!deleteTarget) return;
    try {
      setDeleting(true);
      const res = await fetch(`/api/departments/${deleteTarget.id}`, {
        method: 'DELETE',
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error ?? 'Failed to delete department');
      setDepartments((prev) => prev.filter((dept) => dept.id !== deleteTarget.id));
      setDeleteTarget(null);
      toast.success(t('deleted'));
    } catch (err) {
      console.error('Delete department error:', err);
      toast.error(err instanceof Error ? err.message : t('failedToSave'));
    } finally {
      setDeleting(false);
    }
  }

  async function saveMember(deptId: string, userId: string, level: number) {
    const res = await fetch(`/api/departments/${deptId}/members`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: userId, level }),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) throw new Error(json?.error ?? 'Failed to save member');
    return json.member as {
      department_id: string;
      user_id: string;
      level: number;
    };
  }

  async function handleAddMember(deptId: string) {
    const userId = pendingMember[deptId];
    if (!userId) return;
    const level = Number(pendingLevel[deptId] ?? '1');
    try {
      setBusyKey(`${deptId}:${userId}`);
      await saveMember(deptId, userId, level);
      const profile = roster.find((m) => m.user_id === userId);
      setDepartments((prev) =>
        prev.map((dept) =>
          dept.id === deptId
            ? {
                ...dept,
                members: [
                  ...dept.members,
                  {
                    user_id: userId,
                    full_name: profile?.full_name ?? null,
                    avatar_url: profile?.avatar_url ?? null,
                    level,
                  },
                ].sort((a, b) => (a.full_name ?? '').localeCompare(b.full_name ?? '')),
              }
            : dept
        )
      );
      setPendingMember((prev) => {
        const next = { ...prev };
        delete next[deptId];
        return next;
      });
      setPendingLevel((prev) => {
        const next = { ...prev };
        delete next[deptId];
        return next;
      });
      toast.success(t('memberAdded'));
    } catch (err) {
      console.error('Add member error:', err);
      toast.error(err instanceof Error ? err.message : t('failedToSave'));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleLevelChange(deptId: string, userId: string, level: number) {
    try {
      setBusyKey(`${deptId}:${userId}`);
      await saveMember(deptId, userId, level);
      setDepartments((prev) =>
        prev.map((dept) =>
          dept.id === deptId
            ? {
                ...dept,
                members: dept.members.map((m) =>
                  m.user_id === userId ? { ...m, level } : m
                ),
              }
            : dept
        )
      );
      toast.success(t('levelUpdated'));
    } catch (err) {
      console.error('Update member level error:', err);
      toast.error(err instanceof Error ? err.message : t('failedToSave'));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleRemoveMember(deptId: string, userId: string) {
    try {
      setBusyKey(`${deptId}:${userId}`);
      const res = await fetch(
        `/api/departments/${deptId}/members?user_id=${encodeURIComponent(userId)}`,
        { method: 'DELETE' }
      );
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error ?? 'Failed to remove member');
      setDepartments((prev) =>
        prev.map((dept) =>
          dept.id === deptId
            ? { ...dept, members: dept.members.filter((m) => m.user_id !== userId) }
            : dept
        )
      );
      toast.success(t('memberRemoved'));
    } catch (err) {
      console.error('Remove member error:', err);
      toast.error(err instanceof Error ? err.message : t('failedToSave'));
    } finally {
      setBusyKey(null);
    }
  }

  function levelLabel(level: number): string {
    if (level === 2) return t('level2');
    if (level === 3) return t('level3');
    return t('level1');
  }

  return (
    <section className="max-w-3xl animate-in fade-in-50 space-y-4 duration-200">
      <SettingsPanelHead title={t('title')} description={t('description')} />

      {canEdit ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t('addDepartment')}</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex flex-wrap items-center gap-2.5">
              <Input
                placeholder={t('addPlaceholder')}
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleCreate();
                }}
                disabled={creating}
                maxLength={60}
                className="min-w-[180px] flex-1"
              />
              <div className="flex gap-1.5">
                {PRESET_COLORS.map((color) => (
                  <button
                    key={color.value}
                    type="button"
                    onClick={() => setNewColor(color.value)}
                    aria-label={color.name}
                    aria-pressed={newColor === color.value}
                    className={cn(
                      'size-6 rounded-md transition-transform hover:scale-110',
                      newColor === color.value &&
                        'outline outline-2 outline-offset-2 outline-primary'
                    )}
                    style={{ backgroundColor: color.value }}
                    title={color.name}
                  />
                ))}
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() => void handleCreate()}
                disabled={creating || !newName.trim()}
              >
                {creating ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <Plus className="size-4" />
                )}
                {t('addDepartment')}
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : null}

      {loading ? (
        <div className="flex items-center justify-center py-10">
          <Loader2 className="size-6 animate-spin text-primary" />
        </div>
      ) : departments.length === 0 ? (
        <Card>
          <CardContent className="py-6">
            <p className="text-sm text-muted-foreground">{t('noDepartments')}</p>
          </CardContent>
        </Card>
      ) : (
        departments.map((dept) => {
          const candidates = roster.filter(
            (member) =>
              !dept.members.some((m) => m.user_id === member.user_id)
          );
          return (
            <Card key={dept.id}>
              <CardHeader className="flex flex-row items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className="size-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: dept.color ?? DEFAULT_COLOR }}
                    />
                    <CardTitle className="text-base">{dept.name}</CardTitle>
                    <span className="rounded-full border border-border px-2 py-0.5 font-mono text-xs text-muted-foreground">
                      {t('slugPreview', { slug: dept.slug })}
                    </span>
                  </div>
                  <CardDescription className="mt-1">
                    {t('membersCount', { count: dept.members.length })}
                  </CardDescription>
                </div>
                {canEdit ? (
                  <div className="flex shrink-0 gap-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => openEdit(dept)}
                      aria-label={t('editDepartment')}
                      title={t('editDepartment')}
                    >
                      <Pencil className="size-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setDeleteTarget(dept)}
                      aria-label={t('deleteDepartment')}
                      title={t('deleteDepartment')}
                    >
                      <Trash2 className="size-4 text-destructive" />
                    </Button>
                  </div>
                ) : null}
              </CardHeader>
              <CardContent className="space-y-3">
                {dept.members.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{t('noMembers')}</p>
                ) : (
                  <ul className="divide-y divide-border">
                    {dept.members.map((member) => {
                      const name = member.full_name || member.user_id;
                      const busy = busyKey === `${dept.id}:${member.user_id}`;
                      return (
                        <li
                          key={member.user_id}
                          className="flex flex-wrap items-center gap-3 py-2"
                        >
                          <Avatar className="size-8">
                            {member.avatar_url ? (
                              <AvatarImage src={member.avatar_url} alt={name} />
                            ) : null}
                            <AvatarFallback>
                              {initialOf(member.full_name)}
                            </AvatarFallback>
                          </Avatar>
                          <span className="min-w-0 flex-1 truncate text-sm">
                            {name}
                          </span>
                          {canEdit ? (
                            <>
                              <Select
                                value={String(member.level)}
                                onValueChange={(value) => {
                                  if (!value) return;
                                  void handleLevelChange(
                                    dept.id,
                                    member.user_id,
                                    Number(value)
                                  );
                                }}
                                disabled={busy}
                              >
                                <SelectTrigger
                                  className="h-8 w-[190px]"
                                  aria-label={t('level')}
                                >
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectItem value="1">{t('level1')}</SelectItem>
                                  <SelectItem value="2">{t('level2')}</SelectItem>
                                  <SelectItem value="3">{t('level3')}</SelectItem>
                                </SelectContent>
                              </Select>
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() =>
                                  void handleRemoveMember(dept.id, member.user_id)
                                }
                                disabled={busy}
                                aria-label={t('removeAria', { name })}
                                title={t('remove')}
                              >
                                <X className="size-4" />
                              </Button>
                            </>
                          ) : (
                            <span className="text-xs text-muted-foreground">
                              {levelLabel(member.level)}
                            </span>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}

                {canEdit && candidates.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <Select
                      value={pendingMember[dept.id] ?? ''}
                      onValueChange={(value) => {
                        if (!value) return;
                        setPendingMember((prev) => ({
                          ...prev,
                          [dept.id]: value,
                        }));
                      }}
                    >
                      <SelectTrigger
                        className="h-9 min-w-[180px] flex-1"
                        aria-label={t('selectMember')}
                      >
                        <SelectValue placeholder={t('selectMember')} />
                      </SelectTrigger>
                      <SelectContent>
                        {candidates.map((candidate) => (
                          <SelectItem
                            key={candidate.user_id}
                            value={candidate.user_id}
                          >
                            {candidate.full_name || candidate.user_id}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Select
                      value={pendingLevel[dept.id] ?? '1'}
                      onValueChange={(value) => {
                        if (!value) return;
                        setPendingLevel((prev) => ({
                          ...prev,
                          [dept.id]: value,
                        }));
                      }}
                    >
                      <SelectTrigger
                        className="h-9 w-[190px]"
                        aria-label={t('level')}
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="1">{t('level1')}</SelectItem>
                        <SelectItem value="2">{t('level2')}</SelectItem>
                        <SelectItem value="3">{t('level3')}</SelectItem>
                      </SelectContent>
                    </Select>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => void handleAddMember(dept.id)}
                      disabled={!pendingMember[dept.id] || busyKey !== null}
                    >
                      {busyKey !== null ? (
                        <Loader2 className="size-4 animate-spin" />
                      ) : (
                        <Plus className="size-4" />
                      )}
                      {t('addMember')}
                    </Button>
                  </div>
                ) : null}
              </CardContent>
            </Card>
          );
        })
      )}

      <Dialog
        open={editing !== null}
        onOpenChange={(open) => {
          if (!open) setEditing(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t('editDepartment')}</DialogTitle>
            <DialogDescription>{t('slugHint')}</DialogDescription>
          </DialogHeader>
          {editing ? (
            <div className="space-y-3">
              <label className="block space-y-1">
                <span className="text-xs font-medium text-muted-foreground">
                  {t('nameLabel')}
                </span>
                <Input
                  value={editing.name}
                  onChange={(e) =>
                    setEditing({ ...editing, name: e.target.value })
                  }
                  maxLength={60}
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-muted-foreground">
                  {t('slugLabel')}
                </span>
                <Input
                  value={editing.slug}
                  onChange={(e) =>
                    setEditing({ ...editing, slug: e.target.value })
                  }
                  maxLength={40}
                  className="font-mono"
                />
                <span className="block text-xs text-muted-foreground">
                  {t('slugPreview', { slug: editing.slug || '…' })}
                </span>
              </label>
              <div className="space-y-1">
                <span className="text-xs font-medium text-muted-foreground">
                  {t('colorLabel')}
                </span>
                <div className="flex gap-1.5">
                  {PRESET_COLORS.map((color) => (
                    <button
                      key={color.value}
                      type="button"
                      onClick={() =>
                        setEditing({ ...editing, color: color.value })
                      }
                      aria-label={color.name}
                      aria-pressed={editing.color === color.value}
                      className={cn(
                        'size-6 rounded-md transition-transform hover:scale-110',
                        editing.color === color.value &&
                          'outline outline-2 outline-offset-2 outline-primary'
                      )}
                      style={{ backgroundColor: color.value }}
                      title={color.name}
                    />
                  ))}
                </div>
              </div>
            </div>
          ) : null}
          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() => setEditing(null)}
              disabled={savingEdit}
            >
              {t('cancel')}
            </Button>
            <Button
              onClick={() => void handleSaveEdit()}
              disabled={savingEdit || !editing?.name.trim()}
            >
              {savingEdit ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  {t('saving')}
                </>
              ) : (
                t('save')
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
      >
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{t('deleteDepartment')}</DialogTitle>
            <DialogDescription>
              {deleteTarget
                ? t('deleteConfirm', { name: deleteTarget.name })
                : null}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() => setDeleteTarget(null)}
              disabled={deleting}
            >
              {t('cancel')}
            </Button>
            <Button
              variant="destructive"
              onClick={() => void handleDelete()}
              disabled={deleting}
            >
              {deleting ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  {t('deleting')}
                </>
              ) : (
                t('delete')
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
