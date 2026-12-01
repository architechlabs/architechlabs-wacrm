'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { ScopeTree, type ScopeDefinition } from './scope-tree';

type Role = {
  id: string;
  account_id: string | null;
  name: string;
  description: string;
  permissions: string[];
};

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
  return body;
}

export function ScopeManager() {
  const [roles, setRoles] = useState<Role[]>([]);
  const [scopes, setScopes] = useState<ScopeDefinition[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [r, s] = await Promise.all([
      api<{ data: Role[] }>('/api/account/access?resource=roles&limit=100&offset=0'),
      api<{ data: ScopeDefinition[] }>('/api/account/access?resource=registry&limit=500&offset=0'),
    ]);
    setRoles(r.data ?? []);
    setScopes((s.data ?? []).map((row) => ({ ...row })));
  }, []);

  useEffect(() => {
    load().catch((e) => setError(e.message));
  }, [load]);

  const active = useMemo(() => roles.find((r) => r.id === activeId) ?? null, [roles, activeId]);
  const isPreset = active?.account_id === null;
  const editing = creating || active !== null;
  const readOnly = !creating && isPreset;

  const pick = (role: Role) => {
    setCreating(false);
    setActiveId(role.id);
    setName(role.name);
    setDescription(role.description ?? '');
    setSelected(new Set(role.permissions ?? []));
    setMessage(null);
    setError(null);
  };

  const startCreate = () => {
    setCreating(true);
    setActiveId(null);
    setName('');
    setDescription('');
    setSelected(new Set());
    setMessage(null);
    setError(null);
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await api('/api/account/access', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'save_role',
          target: creating ? null : activeId,
          payload: { name, description, permissions: [...selected].sort() },
        }),
      });
      setMessage(creating ? 'Role created.' : 'Role updated.');
      setCreating(false);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!activeId || !confirm(`Delete the role "${name}"? Members using it lose its grants.`)) return;
    setBusy(true);
    setError(null);
    try {
      await api('/api/account/access', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'delete_role', target: activeId, payload: {} }),
      });
      setMessage('Role deleted.');
      setActiveId(null);
      setName('');
      setDescription('');
      setSelected(new Set());
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid gap-6 lg:grid-cols-[260px_1fr]">
      <aside className="space-y-1">
        <button
          type="button"
          onClick={startCreate}
          className="mb-3 flex w-full items-center gap-2 rounded-md bg-violet-600 px-3 py-2 text-sm font-medium text-white hover:bg-violet-700"
        >
          <Plus size={16} /> New role
        </button>
        {roles.map((role) => (
          <button
            key={role.id}
            type="button"
            onClick={() => pick(role)}
            className={`block w-full rounded-md px-3 py-2 text-left text-sm ${
              (creating ? null : activeId) === role.id
                ? 'bg-violet-100 font-medium text-violet-900 dark:bg-violet-950 dark:text-violet-100'
                : 'hover:bg-muted'
            }`}
          >
            <span className="block truncate">{role.name}</span>
            <span className="text-xs text-muted-foreground">
              {role.account_id === null ? 'Preset' : 'Custom'} · {(role.permissions ?? []).length} scopes
            </span>
          </button>
        ))}
      </aside>

      <section className="space-y-4">
        {!editing && (
          <p className="rounded-md border border-dashed p-8 text-center text-sm text-muted-foreground">
            Select a role to view its scopes, or create a new role. Preset roles are read-only;
            custom roles can be edited and deleted here.
          </p>
        )}
        {editing && (
          <>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block">
                <span className="text-xs font-medium text-muted-foreground">Role name</span>
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  disabled={readOnly}
                  maxLength={80}
                  className="mt-1 w-full rounded-md border bg-background px-3 py-2 text-sm disabled:opacity-60"
                />
              </label>
              <label className="block">
                <span className="text-xs font-medium text-muted-foreground">Description</span>
                <input
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  disabled={readOnly}
                  maxLength={1000}
                  className="mt-1 w-full rounded-md border bg-background px-3 py-2 text-sm disabled:opacity-60"
                />
              </label>
            </div>
            {isPreset && !creating && (
              <p className="text-xs text-muted-foreground">
                This is an immutable preset role. Create a custom role to change its scope set.
              </p>
            )}
            <ScopeTree scopes={scopes} selected={selected} onChange={setSelected} disabled={readOnly} />
            {message && <p className="text-sm text-emerald-600">{message}</p>}
            {error && <p className="text-sm text-red-600">{error}</p>}
            {!readOnly && (
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={save}
                  disabled={busy || !name.trim()}
                  className="rounded-md bg-violet-600 px-4 py-2 text-sm font-medium text-white hover:bg-violet-700 disabled:opacity-50"
                >
                  {busy ? 'Saving…' : creating ? 'Create role' : 'Save changes'}
                </button>
                {!creating && activeId && (
                  <button
                    type="button"
                    onClick={remove}
                    disabled={busy}
                    className="flex items-center gap-1.5 rounded-md border border-red-300 px-3 py-2 text-sm text-red-600 hover:bg-red-50 disabled:opacity-50 dark:hover:bg-red-950"
                  >
                    <Trash2 size={14} /> Delete
                  </button>
                )}
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
