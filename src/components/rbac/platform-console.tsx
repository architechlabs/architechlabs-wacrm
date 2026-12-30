'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Building2,
  Check,
  Copy,
  ListTree,
  Loader2,
  LogIn,
  Mail,
  PauseCircle,
  Phone,
  PhoneCall,
  PlayCircle,
  RefreshCw,
  ScrollText,
  Settings2,
  Shield,
  ShieldCheck,
  Handshake,
  Unplug,
  UserPlus,
  Users,
} from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { createClient } from '@/lib/supabase/client';
import { cn } from '@/lib/utils';
import { PlatformAuditTrail } from './platform-audit-trail';
import { PlatformPhoneNumbers } from './platform-phone-numbers';

type Resource =
  | 'organizations'
  | 'members'
  | 'pending'
  | 'roles'
  | 'lines'
  | 'phone_numbers'
  | 'waba_onboarding'
  | 'invitations'
  | 'registry'
  | 'settings'
  | 'audit';
type Row = Record<string, unknown>;

const RESOURCE_META: Record<
  Resource,
  { icon: typeof Building2; blurb: string; title: string }
> = {
  organizations: {
    icon: Building2,
    title: 'Organizations',
    blurb: 'Tenant lifecycle, onboarding and workspace entry',
  },
  members: {
    icon: Users,
    title: 'Members',
    blurb: 'Membership roster across organizations',
  },
  pending: {
    icon: UserPlus,
    title: 'Pending users',
    blurb: 'Signed-up users waiting for an organization',
  },
  roles: {
    icon: Shield,
    title: 'Roles',
    blurb: 'Custom organization roles per tenant',
  },
  lines: {
    icon: Phone,
    title: 'WhatsApp lines',
    blurb: 'Line inventory and connection health across organizations',
  },
  phone_numbers: {
    icon: PhoneCall,
    title: 'Phone numbers',
    blurb: 'Assign carrier and SIM numbers to organizations',
  },
  waba_onboarding: {
    icon: Handshake,
    title: 'WABA onboarding',
    blurb: 'Partner-initiated client WABA requests and provisioning',
  },
  invitations: {
    icon: Mail,
    title: 'Invitations',
    blurb: 'Bootstrap and member invitation status',
  },
  registry: {
    icon: ListTree,
    title: 'Permission registry',
    blurb: 'Global permission definitions',
  },
  settings: {
    icon: Settings2,
    title: 'Global settings',
    blurb: 'Platform-wide operational settings',
  },
  audit: {
    icon: ScrollText,
    title: 'Audit trail',
    blurb:
      'Plain-language history of changes across organizations and the platform',
  },
};

const RESOURCE_GROUPS: { label: string; items: Resource[] }[] = [
  {
    label: 'Tenancy',
    items: ['organizations', 'members', 'pending', 'invitations', 'roles'],
  },
  {
    label: 'Infrastructure',
    items: ['lines', 'phone_numbers', 'waba_onboarding'],
  },
  { label: 'Governance', items: ['registry', 'settings', 'audit'] },
];

const SUMMARY_RESOURCES = [
  'organizations',
  'pending',
  'lines',
  'invitations',
] as const;
type SummaryResource = (typeof SUMMARY_RESOURCES)[number];
type SummaryState = Record<SummaryResource, Row[]>;

const EMPTY_SUMMARY: SummaryState = {
  organizations: [],
  pending: [],
  lines: [],
  invitations: [],
};

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/;
const ALL_ORGANIZATIONS = '__all_organizations__';
const GLOBAL_RESOURCES: Resource[] = [
  'pending',
  'phone_numbers',
  'registry',
  'settings',
];
// These panels load their own data instead of the audited table.
const PANEL_RESOURCES: Resource[] = ['audit', 'phone_numbers'];

function text(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value);
}

function primitive(value: unknown): string | boolean | number | null {
  if (value === null || value === undefined) return null;
  if (['string', 'boolean', 'number'].includes(typeof value)) {
    return value as string | boolean | number;
  }
  return JSON.stringify(value);
}

function formatDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatCount(rows: Row[]) {
  return rows.length >= 200 ? '200+' : rows.length.toLocaleString();
}

function resourceLabel(resource: Resource) {
  return RESOURCE_META[resource].title;
}

function isPendingInvitation(row: Row) {
  return !row.accepted_at && !row.revoked_at;
}

function userLabelFromRow(row: Row) {
  const name = text(row.full_name);
  const email = text(row.email);
  if (name && email) return `${name} — ${email}`;
  return name || email || null;
}

async function fetchPlatformResource(
  resource: Resource | SummaryResource,
  {
    limit,
    offset,
    account,
    signal,
  }: { limit: number; offset: number; account?: string; signal?: AbortSignal }
): Promise<Row[]> {
  const params = new URLSearchParams({
    resource,
    limit: String(limit),
    offset: String(offset),
  });
  if (account) params.set('account_id', account);
  const response = await fetch(`/api/platform?${params}`, {
    cache: 'no-store',
    signal,
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || 'Platform read failed');
  return Array.isArray(body.data) ? (body.data as Row[]) : [];
}

function StatusBadge({ value }: { value: string }) {
  const v = value.toLowerCase();
  if (v === 'active' || v === 'accepted' || v === 'connected') {
    return (
      <Badge className="border-green-600/30 bg-green-500/10 text-green-700 dark:text-green-400">
        {value}
      </Badge>
    );
  }
  if (
    v === 'suspended' ||
    v === 'deactivated' ||
    v === 'revoked' ||
    v === 'disconnected'
  ) {
    return <Badge variant="destructive">{value}</Badge>;
  }
  if (v === 'pending' || v === 'waiting')
    return <Badge variant="secondary">{value}</Badge>;
  return <Badge variant="outline">{value}</Badge>;
}

function Cell({
  column,
  value,
  row,
  orgNameById,
}: {
  column: string;
  value: unknown;
  row: Row;
  orgNameById: Map<string, string>;
}) {
  const [copied, setCopied] = useState(false);
  const cellValue = primitive(value);
  if (cellValue === null)
    return <span className="text-muted-foreground">—</span>;
  if (typeof cellValue === 'boolean') {
    return cellValue ? (
      <Badge variant="secondary">yes</Badge>
    ) : (
      <span className="text-muted-foreground">no</span>
    );
  }

  const valueText = String(cellValue);
  if (column === 'status') return <StatusBadge value={valueText} />;
  if (UUID_RE.test(valueText)) {
    const friendlyLabel =
      column === 'account_id'
        ? orgNameById.get(valueText)
        : column === 'user_id'
          ? userLabelFromRow(row)
          : null;
    return (
      <span className="inline-flex max-w-[280px] items-center gap-1.5 align-middle">
        {friendlyLabel ? (
          <span className="text-foreground truncate" title={friendlyLabel}>
            {friendlyLabel}
          </span>
        ) : (
          <span className="text-muted-foreground font-mono text-xs">
            {valueText.slice(0, 8)}…
          </span>
        )}
        <button
          type="button"
          title={`Copy ${valueText}`}
          aria-label={`Copy ${column}`}
          className="text-muted-foreground hover:bg-muted hover:text-foreground inline-flex size-5 shrink-0 items-center justify-center rounded transition-colors"
          onClick={() => {
            void navigator.clipboard.writeText(valueText);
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
      </span>
    );
  }
  if (DATE_RE.test(valueText)) {
    return <span className="whitespace-nowrap">{formatDate(valueText)}</span>;
  }
  return (
    <span
      className="inline-block max-w-[320px] truncate align-bottom"
      title={valueText}
    >
      {valueText}
    </span>
  );
}

function Hero({ onSignOut }: { onSignOut: () => void }) {
  return (
    <section className="border-border bg-card relative overflow-hidden rounded-3xl border shadow-sm">
      <div
        aria-hidden
        className="absolute inset-0 bg-[radial-gradient(circle_at_top_right,var(--primary-soft),transparent_42%),linear-gradient(135deg,transparent,color-mix(in_srgb,var(--card-2)_65%,transparent))]"
      />
      <div className="relative flex flex-col gap-6 p-5 sm:p-7 lg:flex-row lg:items-end lg:justify-between">
        <div className="max-w-3xl">
          <Badge
            variant="outline"
            className="border-primary/30 bg-primary-soft text-primary"
          >
            <ShieldCheck className="size-3" />
            Platform owner console
          </Badge>
          <h1 className="text-foreground mt-4 text-2xl font-semibold tracking-tight sm:text-3xl">
            Platform control center
          </h1>
          <p className="text-muted-foreground mt-2 max-w-2xl text-sm leading-6">
            Provision client organizations, govern access, inspect WhatsApp
            infrastructure, and audit sensitive platform operations from one
            internal console.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="secondary" className="h-7 px-2.5">
            Audited access
          </Badge>
          <Button variant="outline" onClick={onSignOut}>
            Sign out
          </Button>
        </div>
      </div>
    </section>
  );
}

function SummaryCards({
  summary,
  loading,
}: {
  summary: SummaryState;
  loading: boolean;
}) {
  const activeOrganizations = summary.organizations.filter(
    (row) => text(row.status).toLowerCase() === 'active'
  ).length;
  const connectedLines = summary.lines.filter(
    (row) => text(row.status).toLowerCase() === 'connected'
  ).length;
  const openInvitations =
    summary.invitations.filter(isPendingInvitation).length;

  const cards = [
    {
      icon: Building2,
      label: 'Organizations',
      value: formatCount(summary.organizations),
      detail: `${activeOrganizations} active`,
    },
    {
      icon: UserPlus,
      label: 'Pending onboarding',
      value: formatCount(summary.pending),
      detail: 'users waiting for an organization',
    },
    {
      icon: Phone,
      label: 'WhatsApp lines',
      value: formatCount(summary.lines),
      detail: `${connectedLines} connected`,
    },
    {
      icon: Mail,
      label: 'Open invitations',
      value: formatCount(summary.invitations.filter(isPendingInvitation)),
      detail: `${openInvitations} awaiting acceptance`,
    },
  ];

  return (
    <div className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      {cards.map((card) => {
        const Icon = card.icon;
        return (
          <Card key={card.label} className="gap-0 overflow-hidden py-0">
            <CardContent className="flex items-start justify-between gap-3 p-4">
              <div className="min-w-0">
                <p className="text-muted-foreground text-xs font-medium tracking-[0.08em] uppercase">
                  {card.label}
                </p>
                {loading ? (
                  <div className="bg-muted mt-3 h-7 w-14 animate-pulse rounded-md" />
                ) : (
                  <p className="text-foreground mt-2 text-2xl font-semibold tracking-tight">
                    {card.value}
                  </p>
                )}
                <p className="text-muted-foreground mt-1 truncate text-xs">
                  {card.detail}
                </p>
              </div>
              <div className="bg-primary-soft text-primary flex size-9 shrink-0 items-center justify-center rounded-xl">
                <Icon className="size-4" />
              </div>
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}

function ResourceNav({
  active,
  onSelect,
}: {
  active: Resource;
  onSelect: (resource: Resource) => void;
}) {
  const activeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (window.matchMedia('(min-width: 1024px)').matches) return;
    activeRef.current?.scrollIntoView({
      inline: 'center',
      block: 'nearest',
      behavior: 'smooth',
    });
  }, [active]);

  return (
    <nav
      aria-label="Platform resources"
      className="border-border flex [scrollbar-width:none] gap-1 overflow-x-auto border-b pb-2 lg:sticky lg:top-4 lg:flex-col lg:gap-4 lg:overflow-visible lg:border-b-0 lg:pb-0 [&::-webkit-scrollbar]:hidden"
    >
      {RESOURCE_GROUPS.map((group) => (
        <div
          key={group.label}
          className="flex shrink-0 gap-1 lg:flex-col lg:gap-0.5"
        >
          <div className="text-muted-foreground hidden px-3 pb-1.5 text-[11px] font-semibold tracking-[0.09em] uppercase lg:block">
            {group.label}
          </div>
          {group.items.map((item) => {
            const meta = RESOURCE_META[item];
            const Icon = meta.icon;
            const isActive = item === active;
            return (
              <button
                key={item}
                ref={isActive ? activeRef : undefined}
                type="button"
                onClick={() => onSelect(item)}
                aria-current={isActive ? 'page' : undefined}
                className={cn(
                  'flex shrink-0 items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm font-medium whitespace-nowrap transition-colors lg:w-full',
                  isActive
                    ? 'bg-primary-soft text-primary'
                    : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                )}
              >
                <Icon className="size-4 shrink-0" />
                <span className="flex-1">{meta.title}</span>
              </button>
            );
          })}
        </div>
      ))}
    </nav>
  );
}

function EmptyState({
  resource,
  filtered,
}: {
  resource: Resource;
  filtered: boolean;
}) {
  const Icon = RESOURCE_META[resource].icon;
  return (
    <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
      <div className="bg-muted text-muted-foreground flex size-11 items-center justify-center rounded-2xl">
        <Icon className="size-5" />
      </div>
      <h3 className="text-foreground mt-4 text-sm font-semibold">
        No records found
      </h3>
      <p className="text-muted-foreground mt-1 max-w-sm text-sm">
        {filtered
          ? 'No records match the selected organization scope.'
          : `There are no ${resourceLabel(resource).toLowerCase()} records in this read model yet.`}
      </p>
    </div>
  );
}

function TableSkeleton() {
  return (
    <div className="space-y-3 p-4" aria-label="Loading records">
      {Array.from({ length: 6 }).map((_, index) => (
        <div key={index} className="flex gap-3">
          <div className="bg-muted h-4 flex-1 animate-pulse rounded" />
          <div className="bg-muted h-4 w-24 animate-pulse rounded" />
          <div className="bg-muted hidden h-4 w-32 animate-pulse rounded sm:block" />
        </div>
      ))}
    </div>
  );
}

export function PlatformConsole() {
  const [resource, setResource] = useState<Resource>('organizations');
  const [account, setAccount] = useState('');
  const [offset, setOffset] = useState(0);
  const [rows, setRows] = useState<Row[]>([]);
  const [summary, setSummary] = useState<SummaryState>(EMPTY_SUMMARY);
  const [summaryLoading, setSummaryLoading] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [tableBusy, setTableBusy] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [revision, setRevision] = useState(0);

  const [orgName, setOrgName] = useState('');
  const [ownerUser, setOwnerUser] = useState<string | null>(null);
  const [adminCandidate, setAdminCandidate] = useState<string | null>(null);
  const [settingKey, setSettingKey] = useState('maintenance_notice');
  const [settingValue, setSettingValue] = useState('');
  const [permissionKey, setPermissionKey] = useState('');
  const [permissionName, setPermissionName] = useState('');
  const [description, setDescription] = useState('');
  const [delegable, setDelegable] = useState(true);
  const [platformOnly, setPlatformOnly] = useState(false);
  const [wabaOrg, setWabaOrg] = useState('');
  const [wabaBusinessId, setWabaBusinessId] = useState('');
  const [wabaName, setWabaName] = useState('');
  const [wabaEmail, setWabaEmail] = useState('');

  const supportsAccountFilter = !GLOBAL_RESOURCES.includes(resource);
  const effectiveAccount = supportsAccountFilter ? account : '';

  // Low-volume platform overview. These reads use the same audited read model
  // as the table below and power both the metric cards and human-friendly
  // pickers (organization names instead of pasted UUIDs).
  useEffect(() => {
    let cancelled = false;
    setSummaryLoading(true);
    Promise.allSettled(
      SUMMARY_RESOURCES.map((item) =>
        fetchPlatformResource(item, { limit: 200, offset: 0 })
      )
    ).then((results) => {
      if (cancelled) return;
      const next: SummaryState = { ...EMPTY_SUMMARY };
      results.forEach((result, index) => {
        if (result.status === 'fulfilled') {
          next[SUMMARY_RESOURCES[index]] = result.value;
        }
      });
      setSummary(next);
      setSummaryLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [revision]);

  useEffect(() => {
    if (PANEL_RESOURCES.includes(resource)) {
      setTableBusy(false);
      setRows([]);
      return;
    }
    const controller = new AbortController();
    setTableBusy(true);
    setError('');
    fetchPlatformResource(resource, {
      limit: 100,
      offset,
      account: effectiveAccount,
      signal: controller.signal,
    })
      .then((data) => setRows(data))
      .catch((e) => {
        if (!controller.signal.aborted) {
          setError(e instanceof Error ? e.message : 'Platform read failed');
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setTableBusy(false);
      });
    return () => controller.abort();
  }, [resource, effectiveAccount, offset, revision]);

  const columns = useMemo(() => {
    const keys = new Set<string>();
    for (const row of rows) {
      for (const column of Object.keys(row)) {
        if (column !== 'details') keys.add(column);
      }
    }
    return [...keys];
  }, [rows]);

  const orgOptions = useMemo(
    () =>
      summary.organizations
        .map((row) => ({ id: text(row.id), name: text(row.name) }))
        .filter((row) => row.id && row.name),
    [summary.organizations]
  );

  const orgNameById = useMemo(
    () => new Map(orgOptions.map((org) => [org.id, org.name])),
    [orgOptions]
  );

  const pendingUsers = useMemo(
    () =>
      summary.pending
        .map((row) => ({
          user_id: text(row.user_id),
          email: text(row.email),
          full_name: text(row.full_name) || null,
        }))
        .filter((row) => row.user_id && row.email),
    [summary.pending]
  );

  const memberCandidates = useMemo(() => {
    if (resource !== 'members') return [];
    const candidates = new Map<
      string,
      { id: string; label: string; detail: string }
    >();
    for (const user of pendingUsers) {
      candidates.set(user.user_id, {
        id: user.user_id,
        label: user.full_name
          ? `${user.full_name} — ${user.email}`
          : user.email,
        detail: 'Pending signup',
      });
    }
    for (const row of rows) {
      const userId = text(row.user_id);
      if (!userId || text(row.membership_role) !== 'member') continue;
      const label = userLabelFromRow(row) || userId;
      candidates.set(userId, {
        id: userId,
        label,
        detail: 'Current member',
      });
    }
    return [...candidates.values()];
  }, [resource, rows, pendingUsers]);

  const filteredOrgName = account ? orgNameById.get(account) : null;
  const hasActions = [
    'organizations',
    'members',
    'pending',
    'lines',
    'waba_onboarding',
    'invitations',
  ].includes(resource);
  const meta = RESOURCE_META[resource];

  function selectResource(next: Resource) {
    setResource(next);
    setOffset(0);
    setError('');
    setSuccess('');
  }

  async function mutate(
    action: string,
    accountId: string | null,
    userId: string | null,
    payload: object = {}
  ) {
    setActionBusy(true);
    setError('');
    setSuccess('');
    try {
      const response = await fetch('/api/platform', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          account_id: accountId,
          target: userId,
          payload,
        }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok)
        throw new Error(body.error || 'Platform operation failed');
      if (action === 'transfer_owner') {
        window.location.assign('/login');
        return null;
      }
      setRevision((value) => value + 1);
      return body as { data?: unknown; url?: string };
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Platform operation failed');
      return null;
    } finally {
      setActionBusy(false);
    }
  }

  async function enterWorkspace(accountId: string) {
    setError('');
    setActionBusy(true);
    try {
      const response = await fetch('/api/platform/workspace', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ account_id: accountId }),
      });
      if (response.ok) {
        window.location.assign('/dashboard');
        return;
      }
      const body = await response.json().catch(() => ({}));
      setError(body.error || 'Could not enter workspace');
    } catch {
      setError('Could not enter workspace');
    } finally {
      setActionBusy(false);
    }
  }

  async function disconnectLine(accountId: string, configId: string) {
    setError('');
    setActionBusy(true);
    try {
      const response = await fetch('/api/platform/lines/disconnect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ account_id: accountId, config_id: configId }),
      });
      if (response.ok) {
        setSuccess('Line disconnected.');
        setRevision((value) => value + 1);
      } else {
        const body = await response.json().catch(() => ({}));
        setError(body.error || 'Disconnect failed');
      }
    } catch {
      setError('Disconnect failed');
    } finally {
      setActionBusy(false);
    }
  }

  async function submitCreateOrganization(e: React.FormEvent) {
    e.preventDefault();
    const result = await mutate('create_organization', null, ownerUser, {
      name: orgName,
    });
    if (!result) return;
    setSuccess('Organization created for the selected pending user.');
    setOrgName('');
    setOwnerUser(null);
  }

  async function submitAppointAdmin(e: React.FormEvent) {
    e.preventDefault();
    const result = await mutate('appoint_admin', account, adminCandidate);
    if (!result) return;
    setSuccess('Organization Admin appointed.');
    setAdminCandidate(null);
  }

  async function submitPermission(e: React.FormEvent) {
    e.preventDefault();
    const [module, action] = permissionKey.split('.');
    const result = await mutate('registry', null, null, {
      key: permissionKey,
      module,
      action,
      name: permissionName,
      description,
      delegable: platformOnly ? false : delegable,
      platform_only: platformOnly,
    });
    if (!result) return;
    setSuccess('Permission definition saved.');
    setPermissionKey('');
    setPermissionName('');
    setDescription('');
  }

  async function submitSetting(e: React.FormEvent) {
    e.preventDefault();
    const result = await mutate('settings', null, null, {
      key: settingKey,
      value: settingValue,
    });
    if (!result) return;
    setSuccess('Global setting saved.');
  }

  async function submitWabaOnboarding(e: React.FormEvent) {
    e.preventDefault();
    const result = await mutate('request_waba_onboarding', wabaOrg, null, {
      client_business_id: wabaBusinessId.trim(),
      waba_name: wabaName.trim(),
      contact_email: wabaEmail.trim(),
    });
    if (!result) return;
    setSuccess(
      'WABA onboarding request recorded. Next, request the WABA in Meta Business Suite — once the client accepts, numbers provision automatically.'
    );
    setWabaOrg('');
    setWabaBusinessId('');
    setWabaName('');
    setWabaEmail('');
  }

  async function provisionWaba(requestId: string) {
    setActionBusy(true);
    setError('');
    setSuccess('');
    try {
      const response = await fetch('/api/platform/waba-onboarding/provision', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ request_id: requestId }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(body.error || 'Provisioning failed');
      }
      const provisioned = Array.isArray(body?.result?.provisioned)
        ? body.result.provisioned.length
        : 0;
      setSuccess(
        provisioned > 0
          ? `Provisioned ${provisioned} WhatsApp number${provisioned === 1 ? '' : 's'}.`
          : 'Sync completed — Meta reported no new numbers yet.'
      );
      setRevision((value) => value + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Provisioning failed');
    } finally {
      setActionBusy(false);
    }
  }

  async function assignWaba(requestId: string, accountId: string) {
    const result = await mutate('assign_waba_onboarding', null, requestId, {
      account_id: accountId,
    });
    if (!result) return;
    await provisionWaba(requestId);
  }

  async function signOut() {
    await createClient().auth.signOut();
    window.location.assign('/login');
  }

  return (
    <main className="bg-background min-h-screen">
      <div className="mx-auto max-w-[1440px] px-4 py-5 sm:px-6 sm:py-7 lg:px-8">
        <Hero onSignOut={() => void signOut()} />
        <SummaryCards summary={summary} loading={summaryLoading} />

        <div className="mt-7 grid gap-6 lg:grid-cols-[236px_minmax(0,1fr)] lg:items-start">
          <ResourceNav active={resource} onSelect={selectResource} />

          <div className="min-w-0 space-y-5">
            <section className="border-border bg-card rounded-2xl border p-4 sm:p-5">
              <div className="flex flex-col gap-4 xl:flex-row xl:items-end xl:justify-between">
                <div className="flex min-w-0 items-start gap-3">
                  <div className="bg-primary-soft text-primary flex size-10 shrink-0 items-center justify-center rounded-xl">
                    <meta.icon className="size-5" />
                  </div>
                  <div className="min-w-0">
                    <h2 className="text-foreground text-lg font-semibold tracking-tight">
                      {meta.title}
                    </h2>
                    <p className="text-muted-foreground mt-1 text-sm">
                      {meta.blurb}
                    </p>
                  </div>
                </div>

                <div className="w-full xl:w-[320px]">
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <Label
                      htmlFor="org-filter"
                      className="text-muted-foreground"
                    >
                      Organization scope
                    </Label>
                    {!supportsAccountFilter ? (
                      <Badge variant="secondary">Global</Badge>
                    ) : filteredOrgName ? (
                      <Badge variant="secondary" className="max-w-36 truncate">
                        {filteredOrgName}
                      </Badge>
                    ) : null}
                  </div>
                  <Select
                    value={
                      supportsAccountFilter
                        ? account || ALL_ORGANIZATIONS
                        : ALL_ORGANIZATIONS
                    }
                    onValueChange={(value) => {
                      const next = value ? String(value) : ALL_ORGANIZATIONS;
                      setAccount(next === ALL_ORGANIZATIONS ? '' : next);
                      setOffset(0);
                    }}
                    disabled={!supportsAccountFilter || !orgOptions.length}
                  >
                    <SelectTrigger id="org-filter" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={ALL_ORGANIZATIONS}>
                        All organizations
                      </SelectItem>
                      {orgOptions.map((org) => (
                        <SelectItem key={org.id} value={org.id}>
                          {org.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </section>

            {error ? (
              <Alert variant="destructive">
                <AlertCircle />
                <AlertTitle>Platform operation failed</AlertTitle>
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            ) : null}

            {success ? (
              <Alert className="border-green-600/30 bg-green-500/10 text-green-700 dark:text-green-400">
                <Check />
                <AlertTitle>Success</AlertTitle>
                <AlertDescription className="text-green-700/90 dark:text-green-400/90">
                  {success}
                </AlertDescription>
              </Alert>
            ) : null}

            {resource === 'organizations' ? (
              <Card>
                <CardHeader>
                  <CardTitle>Create organization</CardTitle>
                  <CardDescription>
                    The client signs up first, appears in the pending list, and
                    you create their organization here. They become its Owner
                    with full control; the organization starts empty.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  {pendingUsers.length === 0 ? (
                    <p className="border-border text-muted-foreground rounded-xl border border-dashed p-4 text-sm">
                      No pending users right now. Ask the client to create their
                      account first — once signed up, they appear in this
                      picker.
                    </p>
                  ) : (
                    <form
                      className="grid gap-3 lg:grid-cols-[1fr_1fr_auto]"
                      onSubmit={(e) => void submitCreateOrganization(e)}
                    >
                      <div className="space-y-1.5">
                        <Label htmlFor="organization-name">
                          Organization name
                        </Label>
                        <Input
                          id="organization-name"
                          required
                          maxLength={80}
                          value={orgName}
                          onChange={(e) => setOrgName(e.target.value)}
                          placeholder="Acme Industries"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label>Owner — pending user</Label>
                        <Select
                          value={ownerUser}
                          onValueChange={(value) =>
                            setOwnerUser(value ? String(value) : null)
                          }
                        >
                          <SelectTrigger className="w-full">
                            <SelectValue placeholder="Select the client owner…" />
                          </SelectTrigger>
                          <SelectContent>
                            {pendingUsers.map((user) => (
                              <SelectItem
                                key={user.user_id}
                                value={user.user_id}
                              >
                                {user.full_name ? `${user.full_name} — ` : ''}
                                {user.email}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <Button
                        type="submit"
                        className="self-end"
                        disabled={actionBusy || !ownerUser}
                      >
                        {actionBusy ? (
                          <Loader2 className="animate-spin" />
                        ) : (
                          <Building2 />
                        )}
                        Create organization
                      </Button>
                    </form>
                  )}
                </CardContent>
              </Card>
            ) : null}

            {resource === 'members' ? (
              <Card>
                <CardHeader>
                  <CardTitle>Appoint an organization Admin</CardTitle>
                  <CardDescription>
                    Choose a pending signup or an existing member of the
                    selected organization. The console resolves the user ID for
                    you — no UUID copying required.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  {!account ? (
                    <p className="border-border text-muted-foreground rounded-xl border border-dashed p-4 text-sm">
                      Select an organization scope above before appointing an
                      admin.
                    </p>
                  ) : memberCandidates.length === 0 ? (
                    <p className="border-border text-muted-foreground rounded-xl border border-dashed p-4 text-sm">
                      No eligible pending users or regular members are visible
                      on this page of the members read model.
                    </p>
                  ) : (
                    <form
                      className="grid gap-3 sm:grid-cols-[1fr_auto]"
                      onSubmit={(e) => void submitAppointAdmin(e)}
                    >
                      <div className="space-y-1.5">
                        <Label>User</Label>
                        <Select
                          value={adminCandidate}
                          onValueChange={(value) =>
                            setAdminCandidate(value ? String(value) : null)
                          }
                        >
                          <SelectTrigger className="w-full">
                            <SelectValue placeholder="Select a user…" />
                          </SelectTrigger>
                          <SelectContent>
                            {memberCandidates.map((candidate) => (
                              <SelectItem
                                key={candidate.id}
                                value={candidate.id}
                              >
                                {candidate.label} · {candidate.detail}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <Button
                        type="submit"
                        className="self-end"
                        disabled={actionBusy || !adminCandidate}
                      >
                        Appoint Org Admin
                      </Button>
                    </form>
                  )}
                </CardContent>
              </Card>
            ) : null}

            {resource === 'registry' ? (
              <Card>
                <CardHeader>
                  <CardTitle>Permission definition</CardTitle>
                  <CardDescription>
                    Registry changes apply platform-wide. Platform-only keys
                    never reach organization roles.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <form
                    className="space-y-4"
                    onSubmit={(e) => void submitPermission(e)}
                  >
                    <div className="grid gap-3 lg:grid-cols-3">
                      <div className="space-y-1.5">
                        <Label htmlFor="permission-key">Key</Label>
                        <Input
                          id="permission-key"
                          required
                          pattern="[a-z_]+[.][a-z_]+"
                          value={permissionKey}
                          onChange={(e) => setPermissionKey(e.target.value)}
                          placeholder="module.action"
                        />
                        <p className="text-muted-foreground text-xs">
                          Format: module.action
                        </p>
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="permission-name">Display name</Label>
                        <Input
                          id="permission-name"
                          required
                          value={permissionName}
                          onChange={(e) => setPermissionName(e.target.value)}
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="permission-description">
                          Description
                        </Label>
                        <Input
                          id="permission-description"
                          required
                          value={description}
                          onChange={(e) => setDescription(e.target.value)}
                        />
                      </div>
                    </div>
                    <div className="border-border flex flex-wrap gap-4 rounded-xl border p-3">
                      <label className="flex items-center gap-2.5 text-sm">
                        <Checkbox
                          checked={platformOnly}
                          onCheckedChange={(checked) =>
                            setPlatformOnly(checked)
                          }
                        />
                        Platform only
                      </label>
                      <label
                        className={cn(
                          'flex items-center gap-2.5 text-sm',
                          platformOnly && 'opacity-50'
                        )}
                      >
                        <Checkbox
                          checked={!platformOnly && delegable}
                          disabled={platformOnly}
                          onCheckedChange={(checked) => setDelegable(checked)}
                        />
                        Delegable to organizations
                      </label>
                    </div>
                    <Button type="submit" disabled={actionBusy}>
                      Save permission definition
                    </Button>
                  </form>
                </CardContent>
              </Card>
            ) : null}

            {resource === 'settings' ? (
              <Card>
                <CardHeader>
                  <CardTitle>Global settings</CardTitle>
                  <CardDescription>
                    Applied to every organization on the platform.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <form
                    className="space-y-4"
                    onSubmit={(e) => void submitSetting(e)}
                  >
                    <div className="grid gap-3 lg:grid-cols-[280px_1fr]">
                      <div className="space-y-1.5">
                        <Label>Setting</Label>
                        <Select
                          value={settingKey}
                          onValueChange={(value) => {
                            if (!value) return;
                            setSettingKey(String(value));
                          }}
                        >
                          <SelectTrigger className="w-full">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="maintenance_notice">
                              Maintenance notice
                            </SelectItem>
                            <SelectItem value="support_url">
                              Support URL
                            </SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="setting-value">Value</Label>
                        <Textarea
                          id="setting-value"
                          value={settingValue}
                          maxLength={2000}
                          onChange={(e) => setSettingValue(e.target.value)}
                          placeholder={
                            settingKey === 'support_url'
                              ? 'https://support.example.com'
                              : 'Planned maintenance message…'
                          }
                        />
                      </div>
                    </div>
                    <Button type="submit" disabled={actionBusy}>
                      Save global setting
                    </Button>
                  </form>
                </CardContent>
              </Card>
            ) : null}

            {resource === 'waba_onboarding' ? (
              <Card>
                <CardHeader>
                  <CardTitle>Request client WABA onboarding</CardTitle>
                  <CardDescription>
                    Partner-initiated flow for a brand-new client WABA. Record
                    the intent here, then in Meta Business Suite go to Settings
                    → Accounts → WhatsApp accounts → Add → Request a new
                    WhatsApp Business account for a client. When the client
                    accepts, the webhook provisions every number on the WABA
                    into the selected organization automatically — no IDs to
                    copy.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <form
                    className="grid gap-3 lg:grid-cols-[1fr_1fr_1fr_1fr_auto]"
                    onSubmit={(e) => void submitWabaOnboarding(e)}
                  >
                    <div className="space-y-1.5">
                      <Label>Organization</Label>
                      <Select
                        value={wabaOrg}
                        onValueChange={(value) =>
                          setWabaOrg(value ? String(value) : '')
                        }
                      >
                        <SelectTrigger className="w-full">
                          <SelectValue placeholder="Select the client org…" />
                        </SelectTrigger>
                        <SelectContent>
                          {orgOptions.map((org) => (
                            <SelectItem key={org.id} value={org.id}>
                              {org.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="waba-business-id">
                        Client Business Portfolio ID
                      </Label>
                      <Input
                        id="waba-business-id"
                        required
                        inputMode="numeric"
                        pattern="[0-9]+"
                        value={wabaBusinessId}
                        onChange={(e) => setWabaBusinessId(e.target.value)}
                        placeholder="123456789012345"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="waba-name">WABA name (optional)</Label>
                      <Input
                        id="waba-name"
                        maxLength={120}
                        value={wabaName}
                        onChange={(e) => setWabaName(e.target.value)}
                        placeholder="Acme support line"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="waba-email">
                        Client contact email (optional)
                      </Label>
                      <Input
                        id="waba-email"
                        type="email"
                        maxLength={200}
                        value={wabaEmail}
                        onChange={(e) => setWabaEmail(e.target.value)}
                        placeholder="ops@client.com"
                      />
                    </div>
                    <Button
                      type="submit"
                      className="self-end"
                      disabled={
                        actionBusy || !wabaOrg || !wabaBusinessId.trim()
                      }
                    >
                      {actionBusy ? <Loader2 className="animate-spin" /> : null}
                      Record request
                    </Button>
                  </form>
                </CardContent>
              </Card>
            ) : null}

            {resource === 'phone_numbers' ? (
              <PlatformPhoneNumbers organizations={orgOptions} />
            ) : null}

            {resource === 'audit' ? (
              <PlatformAuditTrail
                key={effectiveAccount || 'all'}
                account={effectiveAccount}
              />
            ) : null}

            {!PANEL_RESOURCES.includes(resource) ? (
              <Card className="gap-0 overflow-hidden py-0">
                <div className="border-border flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3">
                  <div>
                    <h3 className="text-foreground text-sm font-semibold">
                      Audited records
                    </h3>
                    <p className="text-muted-foreground mt-0.5 text-xs">
                      {tableBusy ? (
                        <span className="inline-flex items-center gap-1.5">
                          <Loader2 className="size-3 animate-spin" /> Loading{' '}
                          {meta.title.toLowerCase()}…
                        </span>
                      ) : (
                        `${rows.length} record${rows.length === 1 ? '' : 's'} on this page`
                      )}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge variant="outline" className="capitalize">
                      {resource} · audited read
                    </Badge>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={tableBusy}
                      onClick={() => setRevision((value) => value + 1)}
                    >
                      <RefreshCw
                        className={tableBusy ? 'animate-spin' : undefined}
                      />
                      Refresh
                    </Button>
                  </div>
                </div>

                {tableBusy && rows.length === 0 ? (
                  <TableSkeleton />
                ) : rows.length === 0 ? (
                  <EmptyState resource={resource} filtered={Boolean(account)} />
                ) : (
                  <Table
                    className="min-w-full"
                    style={{
                      minWidth: Math.max(
                        760,
                        columns.length * 155 + (hasActions ? 190 : 0)
                      ),
                    }}
                  >
                    <TableHeader>
                      <TableRow className="bg-muted/50 hover:bg-muted/50">
                        {columns.map((column) => (
                          <TableHead
                            className="font-medium whitespace-nowrap"
                            key={column}
                          >
                            {column.replaceAll('_', ' ')}
                          </TableHead>
                        ))}
                        {hasActions ? (
                          <TableHead className="bg-muted sticky right-0 z-10 text-right shadow-[inset_1px_0_0_var(--border)]">
                            Actions
                          </TableHead>
                        ) : null}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {rows.map((row, index) => (
                        <TableRow
                          key={
                            text(row.id) ||
                            text(row.user_id) ||
                            text(row.key) ||
                            index
                          }
                        >
                          {columns.map((column) => (
                            <TableCell className="max-w-md" key={column}>
                              <Cell
                                column={column}
                                value={row[column]}
                                row={row}
                                orgNameById={orgNameById}
                              />
                            </TableCell>
                          ))}
                          {resource === 'organizations' ? (
                            <TableCell className="bg-card sticky right-0 z-10 text-right shadow-[inset_1px_0_0_var(--border)]">
                              <div className="flex flex-wrap justify-end gap-1.5">
                                <Button
                                  size="sm"
                                  disabled={actionBusy}
                                  onClick={() =>
                                    void enterWorkspace(text(row.id))
                                  }
                                >
                                  <LogIn />
                                  Enter workspace
                                </Button>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  disabled={actionBusy}
                                  onClick={() => {
                                    const nextStatus =
                                      text(row.status) === 'active'
                                        ? 'suspended'
                                        : 'active';
                                    if (
                                      window.confirm(
                                        `${text(row.status) === 'active' ? 'Suspend' : 'Reactivate'} ${text(row.name)}?`
                                      )
                                    ) {
                                      void mutate(
                                        'status',
                                        text(row.id),
                                        null,
                                        {
                                          status: nextStatus,
                                        }
                                      ).then((result) => {
                                        if (result) {
                                          setSuccess(
                                            `Organization ${nextStatus === 'active' ? 'reactivated' : 'suspended'}.`
                                          );
                                        }
                                      });
                                    }
                                  }}
                                >
                                  {text(row.status) === 'active' ? (
                                    <>
                                      <PauseCircle /> Suspend
                                    </>
                                  ) : (
                                    <>
                                      <PlayCircle /> Reactivate
                                    </>
                                  )}
                                </Button>
                              </div>
                            </TableCell>
                          ) : null}
                          {resource === 'pending' ? (
                            <TableCell className="bg-card sticky right-0 z-10 text-right shadow-[inset_1px_0_0_var(--border)]">
                              <PendingUserAssignActions
                                userId={text(row.user_id)}
                                orgOptions={orgOptions}
                                busy={actionBusy}
                                onAssign={(orgId, orgName, role) =>
                                  void mutate('assign_member', orgId, text(row.user_id), {
                                    membership_role: role,
                                  }).then((result) => {
                                    if (result) {
                                      setSuccess(
                                        `User assigned to ${orgName} as ${
                                          role === 'admin'
                                            ? 'Organization Admin'
                                            : 'User (no permissions)'
                                        }.`
                                      );
                                    }
                                  })
                                }
                              />
                            </TableCell>
                          ) : null}
                          {resource === 'lines' ? (
                            <TableCell className="bg-card sticky right-0 z-10 text-right shadow-[inset_1px_0_0_var(--border)]">
                              {text(row.status) === 'disconnected' ? (
                                <span className="text-muted-foreground text-xs">
                                  Disconnected
                                </span>
                              ) : (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  disabled={actionBusy}
                                  onClick={async () => {
                                    if (
                                      !window.confirm(
                                        `Disconnect ${text(row.display_phone_number) || text(row.phone_number_id)} from this organization? In-use lines are marked disconnected; unused lines are removed.`
                                      )
                                    ) {
                                      return;
                                    }
                                    await disconnectLine(
                                      text(row.account_id),
                                      text(row.id)
                                    );
                                  }}
                                >
                                  <Unplug />
                                  Disconnect
                                </Button>
                              )}
                            </TableCell>
                          ) : null}
                          {resource === 'members' ? (
                            <TableCell className="bg-card sticky right-0 z-10 text-right shadow-[inset_1px_0_0_var(--border)]">
                              {text(row.membership_role) === 'admin' ? (
                                <div className="flex justify-end gap-2">
                                  {text(row.status) !== 'active' && (
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      disabled={actionBusy}
                                      onClick={() => {
                                        if (
                                          window.confirm(
                                            'Reactivate this Admin? The last active Admin is protected.'
                                          )
                                        ) {
                                          void mutate(
                                            'admin_status',
                                            text(row.account_id),
                                            text(row.user_id),
                                            { status: 'active' }
                                          ).then((result) => {
                                            if (result) {
                                              setSuccess('Admin reactivated.');
                                            }
                                          });
                                        }
                                      }}
                                    >
                                      Reactivate Admin
                                    </Button>
                                  )}
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    disabled={actionBusy}
                                    onClick={() => {
                                      if (
                                        window.confirm(
                                          "Convert this Admin to a regular User in the organization? They keep access with the organization's User role (no permissions until granted). The last active Admin is protected."
                                        )
                                      ) {
                                        void mutate(
                                          'admin_status',
                                          text(row.account_id),
                                          text(row.user_id),
                                          { status: 'member' }
                                        ).then((result) => {
                                          if (result) {
                                            setSuccess(
                                              'Admin converted to a User.'
                                            );
                                          }
                                        });
                                      }
                                    }}
                                  >
                                    Convert to User
                                  </Button>
                                </div>
                              ) : (
                                <span className="text-muted-foreground text-xs">
                                  Read only
                                </span>
                              )}
                            </TableCell>
                          ) : null}
                          {resource === 'invitations' ? (
                            <TableCell className="bg-card sticky right-0 z-10 text-right shadow-[inset_1px_0_0_var(--border)]">
                              {isPendingInvitation(row) ? (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  disabled={actionBusy}
                                  onClick={() => {
                                    if (
                                      !window.confirm(
                                        `Revoke the invitation for ${text(row.email)}?`
                                      )
                                    ) {
                                      return;
                                    }
                                    void mutate(
                                      'revoke_invitation',
                                      text(row.account_id),
                                      text(row.id)
                                    ).then((result) => {
                                      if (result)
                                        setSuccess('Invitation revoked.');
                                    });
                                  }}
                                >
                                  Revoke
                                </Button>
                              ) : (
                                <span className="text-muted-foreground text-xs">
                                  Closed
                                </span>
                              )}
                            </TableCell>
                          ) : null}
                          {resource === 'waba_onboarding' ? (
                            <TableCell className="bg-card sticky right-0 z-10 text-right shadow-[inset_1px_0_0_var(--border)]">
                              <WabaOnboardingActions
                                row={row}
                                orgOptions={orgOptions}
                                busy={actionBusy}
                                onAssign={(requestId, accountId) =>
                                  void assignWaba(requestId, accountId)
                                }
                                onProvision={(requestId) =>
                                  void provisionWaba(requestId)
                                }
                                onCancel={(requestId) =>
                                  void mutate(
                                    'cancel_waba_onboarding',
                                    null,
                                    requestId
                                  ).then((result) => {
                                    if (result) {
                                      setSuccess(
                                        'WABA onboarding request cancelled.'
                                      );
                                    }
                                  })
                                }
                              />
                            </TableCell>
                          ) : null}
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}

                <CardFooter className="flex flex-wrap items-center justify-between gap-3">
                  <Button
                    variant="outline"
                    disabled={offset === 0 || tableBusy}
                    onClick={() => setOffset(Math.max(0, offset - 100))}
                  >
                    Previous
                  </Button>
                  <span className="text-muted-foreground text-sm">
                    Page {Math.floor(offset / 100) + 1} · {rows.length} records
                  </span>
                  <Button
                    variant="outline"
                    disabled={rows.length < 100 || tableBusy}
                    onClick={() => setOffset(offset + 100)}
                  >
                    Next
                  </Button>
                </CardFooter>
              </Card>
            ) : null}
          </div>
        </div>
      </div>
    </main>
  );
}

const WABA_PENDING_STATUSES = new Set([
  'awaiting_meta_acceptance',
  'awaiting_number',
  'unassigned',
]);

function PendingUserAssignActions({
  userId,
  orgOptions,
  busy,
  onAssign,
}: {
  userId: string;
  orgOptions: { id: string; name: string }[];
  busy: boolean;
  onAssign: (orgId: string, orgName: string, role: 'admin' | 'member') => void;
}) {
  const [targetOrg, setTargetOrg] = useState('');
  const [access, setAccess] = useState<'admin' | 'member'>('member');

  return (
    <div className="flex flex-wrap items-center justify-end gap-1.5">
      <Select
        value={targetOrg}
        onValueChange={(value) => setTargetOrg(value ? String(value) : '')}
      >
        <SelectTrigger className="h-8 w-40 text-xs">
          <SelectValue placeholder="Assign to org…" />
        </SelectTrigger>
        <SelectContent>
          {orgOptions.map((org) => (
            <SelectItem key={org.id} value={org.id}>
              {org.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Select
        value={access}
        onValueChange={(value) =>
          setAccess(value === 'admin' ? 'admin' : 'member')
        }
      >
        <SelectTrigger className="h-8 w-36 text-xs">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="member">User (no permissions)</SelectItem>
          <SelectItem value="admin">Organization Admin</SelectItem>
        </SelectContent>
      </Select>
      <Button
        size="sm"
        variant="outline"
        disabled={busy || !targetOrg || !userId}
        onClick={() => {
          const org = orgOptions.find((item) => item.id === targetOrg);
          if (!org) return;
          if (
            window.confirm(
              `Assign this user to ${org.name} as ${
                access === 'admin'
                  ? 'an Organization Admin'
                  : 'a User (no permissions)'
              }?`
            )
          ) {
            onAssign(org.id, org.name, access);
          }
        }}
      >
        Assign
      </Button>
    </div>
  );
}

function WabaOnboardingActions({
  row,
  orgOptions,
  busy,
  onAssign,
  onProvision,
  onCancel,
}: {
  row: Row;
  orgOptions: { id: string; name: string }[];
  busy: boolean;
  onAssign: (requestId: string, accountId: string) => void;
  onProvision: (requestId: string) => void;
  onCancel: (requestId: string) => void;
}) {
  const [targetOrg, setTargetOrg] = useState('');
  const requestId = text(row.id);
  const status = text(row.status);
  const wabaId = text(row.waba_id);

  if (status === 'unassigned') {
    return (
      <div className="flex flex-wrap items-center justify-end gap-1.5">
        <Select
          value={targetOrg}
          onValueChange={(value) => setTargetOrg(value ? String(value) : '')}
        >
          <SelectTrigger className="h-8 w-44 text-xs">
            <SelectValue placeholder="Assign to org…" />
          </SelectTrigger>
          <SelectContent>
            {orgOptions.map((org) => (
              <SelectItem key={org.id} value={org.id}>
                {org.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button
          size="sm"
          variant="outline"
          disabled={busy || !targetOrg}
          onClick={() => {
            if (
              window.confirm(
                'Assign this WABA to the selected organization and provision its numbers now?'
              )
            ) {
              onAssign(requestId, targetOrg);
            }
          }}
        >
          Assign &amp; provision
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() => {
            if (window.confirm('Cancel this WABA onboarding request?')) {
              onCancel(requestId);
            }
          }}
        >
          Cancel
        </Button>
      </div>
    );
  }

  const canProvision =
    Boolean(wabaId) && status !== 'cancelled' && status !== 'failed';
  const provisionLabel =
    status === 'provisioned' ? 'Re-sync numbers' : 'Provision now';

  return (
    <div className="flex flex-wrap items-center justify-end gap-1.5">
      {status === 'awaiting_meta_acceptance' && !wabaId ? (
        <span className="text-muted-foreground text-xs">
          Waiting for client acceptance in Meta Business Suite
        </span>
      ) : canProvision ? (
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => onProvision(requestId)}
        >
          <RefreshCw />
          {provisionLabel}
        </Button>
      ) : null}
      {WABA_PENDING_STATUSES.has(status) ? (
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() => {
            if (window.confirm('Cancel this WABA onboarding request?')) {
              onCancel(requestId);
            }
          }}
        >
          Cancel
        </Button>
      ) : null}
      {!WABA_PENDING_STATUSES.has(status) && !canProvision ? (
        <span className="text-muted-foreground text-xs capitalize">
          {status || '—'}
        </span>
      ) : null}
    </div>
  );
}
