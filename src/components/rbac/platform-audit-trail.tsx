'use client';

import { useEffect, useMemo, useState } from 'react';
import { format, formatDistanceToNow } from 'date-fns';
import {
  Activity,
  AlertCircle,
  Building2,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Eye,
  Handshake,
  History,
  ListTree,
  Loader2,
  Phone,
  PhoneOff,
  RefreshCw,
  ScrollText,
  Search,
  Settings2,
  Shield,
  ShieldCheck,
  UserCog,
  UserMinus,
  UserPlus,
  X,
} from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { cn } from '@/lib/utils';
import {
  AUDIT_CATEGORIES,
  AUDIT_RANGES,
  categoryCounts,
  describeAuditEvent,
  describeWorkspaceGroup,
  groupAuditEvents,
  rangeToBounds,
  type AuditActorKind,
  type AuditCategory,
  type AuditChange,
  type AuditIconKey,
  type AuditRange,
  type AuditRefs,
  type AuditTone,
  type AuditWorkspaceGroup,
  type PlatformAuditActor,
  type PlatformAuditEvent,
  type PlatformAuditResponse,
} from '@/lib/platform/audit-presentation';

const PAGE_SIZE = 100;
const ALL_PEOPLE = '__all_people__';

const ACTOR_KIND_LABELS: Record<AuditActorKind, string> = {
  platform_owner: 'Platform Owner',
  member: 'Member',
  system: 'System',
};

const ICONS: Record<AuditIconKey, typeof Activity> = {
  invite: UserPlus,
  remove: UserMinus,
  role: UserCog,
  permissions: ShieldCheck,
  lines: Phone,
  organization: Building2,
  whatsapp: Handshake,
  workspace: ScrollText,
  settings: Settings2,
  registry: ListTree,
  view: Eye,
  disconnect: PhoneOff,
  waba: Handshake,
  owner: Shield,
  status: Activity,
  generic: History,
};

const TONE_CLASSES: Record<AuditTone, string> = {
  neutral: 'bg-muted text-muted-foreground',
  positive: 'bg-green-500/10 text-green-700 dark:text-green-400',
  warning: 'bg-amber-500/10 text-amber-700 dark:text-amber-400',
  danger: 'bg-red-500/10 text-red-700 dark:text-red-400',
  info: 'bg-primary-soft text-primary',
};

const CHANGE_CLASSES: Record<AuditChange['kind'], string> = {
  added: 'bg-green-500/15 text-green-700 dark:text-green-400',
  removed: 'bg-red-500/15 text-red-700 dark:text-red-400',
  changed: 'bg-amber-500/15 text-amber-700 dark:text-amber-400',
  info: 'bg-muted text-muted-foreground',
};

function changeMarker(kind: AuditChange['kind']): string {
  if (kind === 'added') return '+';
  if (kind === 'removed') return '−';
  if (kind === 'changed') return '→';
  return '•';
}

function relativeTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  if (Date.now() - date.getTime() < 60_000) return 'just now';
  return formatDistanceToNow(date, { addSuffix: true });
}

function exactTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return format(date, 'MMM d, yyyy, h:mm:ss a');
}

function shortTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return format(date, 'MMM d, h:mm a');
}

function formatRange(start: string, end: string): string {
  const from = new Date(start);
  const to = new Date(end);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) return '';
  return from.toDateString() === to.toDateString()
    ? `${format(from, 'MMM d, h:mm a')} – ${format(to, 'h:mm a')}`
    : `${format(from, 'MMM d, h:mm a')} – ${format(to, 'MMM d, h:mm a')}`;
}

function actorKey(actor: PlatformAuditActor): string {
  return actor.id ? `id:${actor.id}` : `kind:${actor.kind}`;
}

async function fetchAudit(
  params: {
    account: string;
    limit: number;
    offset: number;
    search: string;
    category: AuditCategory;
    actor: string;
    range: AuditRange;
  },
  signal?: AbortSignal
): Promise<PlatformAuditResponse> {
  const query = new URLSearchParams({
    limit: String(params.limit),
    offset: String(params.offset),
    category: params.category,
  });
  if (params.account) query.set('account_id', params.account);
  if (params.search) query.set('search', params.search);
  if (params.actor.startsWith('id:')) {
    query.set('actor_id', params.actor.slice(3));
  } else if (params.actor.startsWith('kind:')) {
    query.set('actor_kind', params.actor.slice(5));
  }
  const bounds = rangeToBounds(params.range);
  if (bounds.from) query.set('from', bounds.from);
  if (bounds.to) query.set('to', bounds.to);
  const response = await fetch(`/api/platform/audit?${query}`, {
    cache: 'no-store',
    signal,
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(body.error || 'Could not load the audit trail');
  }
  const data = body.data;
  if (!data || !Array.isArray(data.rows)) {
    throw new Error('Unexpected audit trail response');
  }
  return data as PlatformAuditResponse;
}

function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      title={`Copy ${label}`}
      aria-label={`Copy ${label}`}
      className="text-muted-foreground hover:bg-muted hover:text-foreground inline-flex size-5 shrink-0 items-center justify-center rounded transition-colors"
      onClick={() => {
        void navigator.clipboard.writeText(value);
        setCopied(true);
        setTimeout(() => setCopied(false), 1200);
      }}
    >
      {copied ? (
        <Check className="size-3 text-green-600" />
      ) : (
        <Copy className="size-3" />
      )}
    </button>
  );
}

export function AuditEventCard({
  row,
  refs,
  expanded,
  onToggle,
}: {
  row: PlatformAuditEvent;
  refs: AuditRefs;
  expanded: boolean;
  onToggle: () => void;
}) {
  const description = useMemo(() => describeAuditEvent(row, refs), [row, refs]);
  const Icon = ICONS[description.icon] ?? History;
  const hasDetails =
    description.changes.length > 0 || description.technical.length > 0;

  return (
    <article className="flex gap-3 px-4 py-3.5 sm:px-5">
      <div
        className={cn(
          'mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl',
          TONE_CLASSES[description.tone]
        )}
      >
        <Icon className="size-4" aria-hidden />
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-foreground text-sm leading-6">
          <span className="font-semibold">{description.actorName}</span>{' '}
          <span className="text-foreground/90">{description.headline}</span>
        </p>
        {description.summary ? (
          <p className="text-muted-foreground mt-0.5 text-xs">
            {description.summary}
          </p>
        ) : null}
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          {row.account_name ? (
            <Badge variant="secondary" className="max-w-56 truncate">
              {row.account_name}
            </Badge>
          ) : null}
          <Badge variant="outline">
            {ACTOR_KIND_LABELS[row.actor_kind] ?? row.actor_kind}
          </Badge>
          <span
            className="text-muted-foreground text-xs"
            title={exactTime(row.created_at)}
          >
            {relativeTime(row.created_at)}
          </span>
        </div>

        {hasDetails ? (
          <div className="mt-2">
            <button
              type="button"
              onClick={onToggle}
              aria-expanded={expanded}
              className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-xs font-medium transition-colors"
            >
              {expanded ? 'Hide details' : 'Details'}
              {expanded ? (
                <ChevronUp className="size-3.5" />
              ) : (
                <ChevronDown className="size-3.5" />
              )}
            </button>
            {expanded ? (
              <div className="border-border bg-muted/30 mt-2 space-y-2 rounded-lg border p-3">
                {description.changes.length > 0 ? (
                  <div>
                    <p className="text-muted-foreground text-[11px] font-semibold tracking-[0.08em] uppercase">
                      What changed
                    </p>
                    <ul className="mt-1.5 space-y-1">
                      {description.changes.map((change, index) => (
                        <li
                          key={`${change.kind}-${index}-${change.text}`}
                          className="flex items-start gap-1.5 text-xs"
                        >
                          <span
                            className={cn(
                              'mt-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded-full text-[10px] font-bold',
                              CHANGE_CLASSES[change.kind]
                            )}
                            aria-hidden
                          >
                            {changeMarker(change.kind)}
                          </span>
                          <span className="text-foreground/90 break-words">
                            {change.text}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                <details className="group/technical">
                  <summary className="text-muted-foreground hover:text-foreground cursor-pointer text-xs font-medium">
                    Technical details
                  </summary>
                  <div className="mt-2 space-y-1.5">
                    {description.technical.map((field) =>
                      field.label === 'Raw details' ? (
                        <div key={field.label}>
                          <p className="text-muted-foreground text-[11px] font-medium">
                            {field.label}
                          </p>
                          <pre className="bg-background border-border mt-1 max-h-64 overflow-auto rounded-md border p-2 font-mono text-[11px] leading-5 break-all whitespace-pre-wrap">
                            {field.value}
                          </pre>
                        </div>
                      ) : (
                        <div
                          key={field.label}
                          className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[11px]"
                        >
                          <span className="text-muted-foreground font-medium">
                            {field.label}
                          </span>
                          <span className="font-mono break-all">
                            {field.value}
                          </span>
                          {field.label === 'Event ID' ? (
                            <CopyButton value={field.value} label="event ID" />
                          ) : null}
                        </div>
                      )
                    )}
                  </div>
                </details>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </article>
  );
}

export function WorkspaceGroupCard({
  group,
  refs,
  expanded,
  onToggle,
}: {
  group: AuditWorkspaceGroup;
  refs: AuditRefs;
  expanded: boolean;
  onToggle: () => void;
}) {
  const description = describeWorkspaceGroup(group);
  const Icon = ICONS[description.icon] ?? ScrollText;
  const children = useMemo(() => [...group.rows].reverse(), [group.rows]);

  return (
    <article className="flex gap-3 px-4 py-3.5 sm:px-5">
      <div
        className={cn(
          'mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl',
          TONE_CLASSES[description.tone]
        )}
      >
        <Icon className="size-4" aria-hidden />
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-foreground text-sm leading-6">
          <span className="font-semibold">{description.actorName}</span>{' '}
          <span className="text-foreground/90">{description.headline}</span>
        </p>
        <p className="text-muted-foreground mt-0.5 text-xs">
          {description.summary}
        </p>
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          {group.accountName ? (
            <Badge variant="secondary" className="max-w-56 truncate">
              {group.accountName}
            </Badge>
          ) : null}
          <Badge variant="outline">
            {ACTOR_KIND_LABELS[group.actorKind] ?? group.actorKind}
          </Badge>
          <span
            className="text-muted-foreground text-xs"
            title={exactTime(group.end)}
          >
            {formatRange(group.start, group.end)}
          </span>
        </div>

        <div className="mt-2">
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={expanded}
            className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-xs font-medium transition-colors"
          >
            {expanded
              ? 'Hide activity'
              : `Show ${group.rows.length} event${group.rows.length === 1 ? '' : 's'}`}
            {expanded ? (
              <ChevronUp className="size-3.5" />
            ) : (
              <ChevronDown className="size-3.5" />
            )}
          </button>
          {expanded ? (
            <ol className="border-border bg-muted/30 mt-2 space-y-1.5 rounded-lg border p-3">
              {children.map((row) => {
                const child = describeAuditEvent(row, refs);
                const ChildIcon = ICONS[child.icon] ?? History;
                return (
                  <li key={row.id} className="flex items-start gap-2 text-xs">
                    <ChildIcon
                      className="text-muted-foreground mt-0.5 size-3.5 shrink-0"
                      aria-hidden
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-foreground/90">{child.headline}</p>
                      <p
                        className="text-muted-foreground text-[11px]"
                        title={exactTime(row.created_at)}
                      >
                        {shortTime(row.created_at)}
                      </p>
                    </div>
                  </li>
                );
              })}
            </ol>
          ) : null}
        </div>
      </div>
    </article>
  );
}

function AuditSkeleton() {
  return (
    <div className="space-y-4 p-4 sm:p-5" aria-label="Loading audit activity">
      {Array.from({ length: 5 }).map((_, index) => (
        <div key={index} className="flex gap-3">
          <div className="bg-muted size-9 shrink-0 animate-pulse rounded-xl" />
          <div className="min-w-0 flex-1 space-y-2">
            <div className="bg-muted h-4 w-3/4 animate-pulse rounded" />
            <div className="bg-muted h-3 w-1/3 animate-pulse rounded" />
            <div className="flex gap-1.5">
              <div className="bg-muted h-5 w-24 animate-pulse rounded-full" />
              <div className="bg-muted h-5 w-20 animate-pulse rounded-full" />
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

function EmptyAuditState({
  filtered,
  onClear,
}: {
  filtered: boolean;
  onClear: () => void;
}) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
      <div className="bg-muted text-muted-foreground flex size-11 items-center justify-center rounded-2xl">
        <ScrollText className="size-5" />
      </div>
      <h3 className="text-foreground mt-4 text-sm font-semibold">
        {filtered ? 'No activity matches these filters' : 'No audit events yet'}
      </h3>
      <p className="text-muted-foreground mt-1 max-w-sm text-sm">
        {filtered
          ? 'Try a different search term, person, date range, or category.'
          : 'Changes made across organizations and the platform will appear here as they happen.'}
      </p>
      {filtered ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mt-4"
          onClick={onClear}
        >
          Clear filters
        </Button>
      ) : null}
    </div>
  );
}

export function PlatformAuditTrail({ account }: { account: string }) {
  const [searchInput, setSearchInput] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [category, setCategory] = useState<AuditCategory>('all');
  const [actorFilter, setActorFilter] = useState('');
  const [range, setRange] = useState<AuditRange>('all');
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState<PlatformAuditResponse | null>(null);
  const [actorOptions, setActorOptions] = useState<PlatformAuditActor[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadTick, setReloadTick] = useState(0);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  useEffect(() => {
    const trimmed = searchInput.trim();
    if (trimmed === searchTerm) return;
    const timer = setTimeout(() => {
      setLoading(true);
      setError('');
      setSearchTerm(trimmed);
      setOffset(0);
      setExpanded(new Set());
    }, 300);
    return () => clearTimeout(timer);
  }, [searchInput, searchTerm]);

  useEffect(() => {
    const controller = new AbortController();
    fetchAudit(
      {
        account,
        limit: PAGE_SIZE,
        offset,
        search: searchTerm,
        category,
        actor: actorFilter,
        range,
      },
      controller.signal
    )
      .then((result) => {
        if (controller.signal.aborted) return;
        setError('');
        setData(result);
        setActorOptions((current) => {
          const map = new Map<string, PlatformAuditActor>();
          for (const actor of current) map.set(actorKey(actor), actor);
          for (const actor of result.actors ?? []) {
            map.set(actorKey(actor), actor);
          }
          return [...map.values()].sort(
            (a, b) =>
              a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name)
          );
        });
        if (result.rows.length === 0 && offset > 0 && result.total > 0) {
          setLoading(true);
          setOffset(
            Math.max(0, Math.floor((result.total - 1) / PAGE_SIZE) * PAGE_SIZE)
          );
        }
      })
      .catch((cause) => {
        if (!controller.signal.aborted) {
          setError(
            cause instanceof Error
              ? cause.message
              : 'Could not load the audit trail'
          );
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [account, offset, searchTerm, category, actorFilter, range, reloadTick]);

  const counts = useMemo(
    () => categoryCounts(data?.action_counts ?? {}),
    [data?.action_counts]
  );
  const refs = useMemo<AuditRefs>(
    () => ({
      lineLabels: data?.line_labels ?? {},
      roleLabels: data?.role_labels ?? {},
    }),
    [data?.line_labels, data?.role_labels]
  );
  const feed = useMemo(() => groupAuditEvents(data?.rows ?? []), [data?.rows]);
  const activeFilters =
    searchInput.trim() !== '' ||
    category !== 'all' ||
    actorFilter !== '' ||
    range !== 'all';

  function toggleExpanded(key: string) {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function beginFetch() {
    setLoading(true);
    setError('');
  }

  function resetFilters() {
    const needsFetch =
      searchTerm !== '' ||
      category !== 'all' ||
      actorFilter !== '' ||
      range !== 'all' ||
      offset !== 0;
    if (needsFetch) beginFetch();
    setSearchInput('');
    setSearchTerm('');
    setCategory('all');
    setActorFilter('');
    setRange('all');
    setOffset(0);
    setExpanded(new Set());
  }

  function selectCategory(next: AuditCategory) {
    if (next === category && offset === 0) return;
    beginFetch();
    setCategory(next);
    setOffset(0);
    setExpanded(new Set());
  }

  const shownFrom = data && data.rows.length > 0 ? offset + 1 : 0;
  const shownTo = data ? offset + data.rows.length : 0;
  const hasNext = Boolean(data && offset + data.rows.length < data.total);

  return (
    <Card className="gap-0 overflow-hidden py-0">
      <CardHeader className="border-border gap-0 border-b px-4 py-4 sm:px-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <CardTitle className="flex items-center gap-2 text-base">
              <ScrollText className="size-4" />
              Activity history
            </CardTitle>
            <CardDescription className="mt-1 max-w-2xl text-xs leading-5">
              A plain-language record of changes across organizations and the
              platform. Routine page views are kept separately so real changes
              stand out.
            </CardDescription>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={loading}
            onClick={() => {
              beginFetch();
              setReloadTick((value) => value + 1);
            }}
          >
            <RefreshCw className={cn('size-3.5', loading && 'animate-spin')} />
            Refresh
          </Button>
        </div>

        <div className="mt-4 space-y-3">
          <div
            className="flex flex-wrap gap-1.5"
            role="group"
            aria-label="Activity categories"
          >
            {AUDIT_CATEGORIES.map((item) => {
              const isActive = category === item.id;
              const count = counts[item.id];
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => selectCategory(item.id)}
                  aria-pressed={isActive}
                  title={item.description}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors',
                    isActive
                      ? 'border-primary/40 bg-primary-soft text-primary'
                      : 'border-border text-muted-foreground hover:bg-muted hover:text-foreground'
                  )}
                >
                  {item.label}
                  {data ? (
                    <span
                      className={cn(
                        'rounded-full px-1.5 py-0.5 text-[10px] tabular-nums',
                        isActive ? 'bg-primary/15' : 'bg-muted'
                      )}
                    >
                      {count}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>

          <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <div className="min-w-0 flex-1">
              <Label htmlFor="audit-search" className="sr-only">
                Search audit trail
              </Label>
              <div className="relative">
                <Search
                  className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2"
                  aria-hidden
                />
                <Input
                  id="audit-search"
                  value={searchInput}
                  onChange={(event) => {
                    const next = event.target.value;
                    setSearchInput(next);
                    if (!next.trim()) {
                      if (searchTerm !== '' || offset !== 0) beginFetch();
                      setSearchTerm('');
                      setOffset(0);
                      setExpanded(new Set());
                    }
                  }}
                  placeholder="Search people, organizations, emails, or actions…"
                  className="h-9 pr-8 pl-8"
                  maxLength={100}
                />
                {searchInput ? (
                  <button
                    type="button"
                    aria-label="Clear search"
                    onClick={() => {
                      if (searchTerm !== '' || offset !== 0) beginFetch();
                      setSearchInput('');
                      setSearchTerm('');
                      setOffset(0);
                      setExpanded(new Set());
                    }}
                    className="text-muted-foreground hover:text-foreground absolute top-1/2 right-2 inline-flex size-5 -translate-y-1/2 items-center justify-center rounded transition-colors"
                  >
                    <X className="size-3.5" />
                  </button>
                ) : null}
              </div>
            </div>
            <div className="w-full sm:w-60">
              <Label
                htmlFor="audit-actor"
                className="text-muted-foreground mb-1 block text-xs"
              >
                Person
              </Label>
              <Select
                value={actorFilter || ALL_PEOPLE}
                onValueChange={(value) => {
                  const next = value ? String(value) : ALL_PEOPLE;
                  const nextFilter = next === ALL_PEOPLE ? '' : next;
                  if (nextFilter === actorFilter && offset === 0) return;
                  beginFetch();
                  setActorFilter(nextFilter);
                  setOffset(0);
                  setExpanded(new Set());
                }}
              >
                <SelectTrigger id="audit-actor" className="h-9 w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL_PEOPLE}>Everyone</SelectItem>
                  {actorOptions.map((actor) => (
                    <SelectItem key={actorKey(actor)} value={actorKey(actor)}>
                      {actor.name}
                      {actor.email && actor.email !== actor.name
                        ? ` — ${actor.email}`
                        : ''}{' '}
                      · {ACTOR_KIND_LABELS[actor.kind] ?? actor.kind}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="w-full sm:w-40">
              <Label
                htmlFor="audit-range"
                className="text-muted-foreground mb-1 block text-xs"
              >
                Date range
              </Label>
              <Select
                value={range}
                onValueChange={(value) => {
                  const next = (value ? String(value) : 'all') as AuditRange;
                  if (next === range && offset === 0) return;
                  beginFetch();
                  setRange(next);
                  setOffset(0);
                  setExpanded(new Set());
                }}
              >
                <SelectTrigger id="audit-range" className="h-9 w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {AUDIT_RANGES.map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {activeFilters ? (
            <div className="flex items-center justify-between gap-2">
              <p className="text-muted-foreground text-xs">
                {data
                  ? `${data.total} matching event${data.total === 1 ? '' : 's'}`
                  : 'Filtering…'}
              </p>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={resetFilters}
              >
                <X className="size-3.5" />
                Clear filters
              </Button>
            </div>
          ) : null}
        </div>
      </CardHeader>

      {error ? (
        <div className="p-4 sm:p-5">
          <Alert variant="destructive">
            <AlertCircle />
            <AlertTitle>Could not load the audit trail</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        </div>
      ) : null}

      {loading && !data ? (
        <AuditSkeleton />
      ) : !data ? (
        error ? null : (
          <EmptyAuditState filtered={activeFilters} onClear={resetFilters} />
        )
      ) : data.rows.length === 0 ? (
        <EmptyAuditState filtered={activeFilters} onClear={resetFilters} />
      ) : (
        <ul className="divide-border divide-y">
          {feed.map((item) =>
            item.kind === 'workspace' ? (
              <li key={item.key}>
                <WorkspaceGroupCard
                  group={item}
                  refs={refs}
                  expanded={expanded.has(item.key)}
                  onToggle={() => toggleExpanded(item.key)}
                />
              </li>
            ) : (
              <li key={item.key}>
                <AuditEventCard
                  row={item.row}
                  refs={refs}
                  expanded={expanded.has(item.key)}
                  onToggle={() => toggleExpanded(item.key)}
                />
              </li>
            )
          )}
        </ul>
      )}

      <CardFooter className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-5">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={offset === 0 || loading}
          onClick={() => {
            beginFetch();
            setOffset(Math.max(0, offset - PAGE_SIZE));
            setExpanded(new Set());
          }}
        >
          Previous
        </Button>
        <span className="text-muted-foreground text-xs">
          {data && data.total > 0
            ? `Showing ${shownFrom}–${shownTo} of ${data.total} event${data.total === 1 ? '' : 's'}`
            : 'No events'}
          {loading ? (
            <Loader2 className="ml-1.5 inline size-3 animate-spin" />
          ) : null}
        </span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!hasNext || loading}
          onClick={() => {
            beginFetch();
            setOffset(offset + PAGE_SIZE);
            setExpanded(new Set());
          }}
        >
          Next
        </Button>
      </CardFooter>
    </Card>
  );
}
