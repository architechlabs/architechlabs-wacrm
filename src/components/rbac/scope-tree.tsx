'use client';

import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';

/**
 * Reusable GitHub-style permission scope tree: categorized checkbox groups
 * with tri-state parent checkboxes, select/clear-all per category, expandable
 * descriptions, and read/write/admin level badges. Purely controlled — the
 * parent owns the selected key set.
 */

export type ScopeLevel = 'read' | 'write' | 'admin';

export interface ScopeDefinition {
  key: string;
  module: string;
  action: string;
  name: string;
  description: string;
}

export function scopeLevel(action: string): ScopeLevel {
  if (action === 'view') return 'read';
  if (['delete', 'manage', 'configure', 'permissions', 'deactivate'].includes(action))
    return 'admin';
  return 'write';
}

const LEVEL_STYLES: Record<ScopeLevel, string> = {
  read: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300',
  write: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300',
  admin: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300',
};

function TriStateBox({
  state,
  onToggle,
  disabled,
  label,
}: {
  state: 'checked' | 'unchecked' | 'indeterminate';
  onToggle: () => void;
  disabled?: boolean;
  label: string;
}) {
  return (
    <input
      type="checkbox"
      aria-label={label}
      checked={state === 'checked'}
      ref={(el) => {
        if (el) el.indeterminate = state === 'indeterminate';
      }}
      disabled={disabled}
      onChange={onToggle}
      className="h-4 w-4 shrink-0 cursor-pointer accent-violet-600 disabled:cursor-not-allowed disabled:opacity-50"
    />
  );
}

export function ScopeTree({
  scopes,
  selected,
  onChange,
  disabled = false,
}: {
  scopes: ScopeDefinition[];
  selected: ReadonlySet<string>;
  onChange: (next: Set<string>) => void;
  disabled?: boolean;
}) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const groups = useMemo(() => {
    const map = new Map<string, ScopeDefinition[]>();
    for (const s of scopes) {
      const list = map.get(s.module) ?? [];
      list.push(s);
      map.set(s.module, list);
    }
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [scopes]);

  const toggleOne = (key: string) => {
    if (disabled) return;
    const next = new Set(selected);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    onChange(next);
  };

  const setGroup = (keys: string[], on: boolean) => {
    if (disabled) return;
    const next = new Set(selected);
    for (const k of keys) {
      if (on) next.add(k);
      else next.delete(k);
    }
    onChange(next);
  };

  const toggleExpanded = (module: string) => {
    const next = new Set(expanded);
    if (next.has(module)) next.delete(module);
    else next.add(module);
    setExpanded(next);
  };

  return (
    <div className="divide-y rounded-lg border">
      {groups.map(([module, items]) => {
        const keys = items.map((i) => i.key);
        const count = keys.filter((k) => selected.has(k)).length;
        const state =
          count === 0 ? 'unchecked' : count === keys.length ? 'checked' : 'indeterminate';
        const open = expanded.has(module);
        return (
          <div key={module} className="bg-card">
            <div className="flex items-center gap-3 px-4 py-3">
              <TriStateBox
                state={state}
                disabled={disabled}
                label={`Toggle all ${module} scopes`}
                onToggle={() => setGroup(keys, state !== 'checked')}
              />
              <button
                type="button"
                onClick={() => toggleExpanded(module)}
                className="flex flex-1 items-center gap-2 text-left"
                aria-expanded={open}
              >
                {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                <span className="font-semibold capitalize">{module.replaceAll('_', ' ')}</span>
                <span className="text-xs text-muted-foreground">
                  {count}/{keys.length} selected
                </span>
              </button>
              {!disabled && (
                <span className="flex gap-2 text-xs">
                  <button
                    type="button"
                    className="text-violet-600 hover:underline"
                    onClick={() => setGroup(keys, true)}
                  >
                    Select all
                  </button>
                  <button
                    type="button"
                    className="text-muted-foreground hover:underline"
                    onClick={() => setGroup(keys, false)}
                  >
                    Clear
                  </button>
                </span>
              )}
            </div>
            {open && (
              <ul className="divide-y border-t">
                {items.map((item) => {
                  const level = scopeLevel(item.action);
                  const on = selected.has(item.key);
                  return (
                    <li key={item.key} className="flex items-start gap-3 px-4 py-2.5 pl-11">
                      <TriStateBox
                        state={on ? 'checked' : 'unchecked'}
                        disabled={disabled}
                        label={`Toggle ${item.name}`}
                        onToggle={() => toggleOne(item.key)}
                      />
                      <div className="flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-medium">{item.name}</span>
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${LEVEL_STYLES[level]}`}
                          >
                            {level === 'read' ? 'Read-only' : level === 'write' ? 'Read & write' : 'Admin'}
                          </span>
                          <code className="text-[10px] text-muted-foreground">{item.key}</code>
                        </div>
                        <p className="mt-0.5 text-xs text-muted-foreground">{item.description}</p>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        );
      })}
    </div>
  );
}
