import { PERMISSIONS } from '@/lib/auth/permission-registry';

export type AuditActorKind = 'member' | 'platform_owner' | 'system';
export type AuditTargetKind =
  'user' | 'invitation' | 'role' | 'waba_request' | 'line' | 'record';
export type AuditCategory =
  | 'all'
  | 'people'
  | 'organizations'
  | 'whatsapp'
  | 'workspace'
  | 'platform'
  | 'views';
export type AuditActionCategory = Exclude<AuditCategory, 'all'> | 'other';
export type AuditTone = 'neutral' | 'positive' | 'warning' | 'danger' | 'info';
export type AuditIconKey =
  | 'invite'
  | 'remove'
  | 'role'
  | 'permissions'
  | 'lines'
  | 'organization'
  | 'whatsapp'
  | 'workspace'
  | 'settings'
  | 'registry'
  | 'view'
  | 'disconnect'
  | 'waba'
  | 'owner'
  | 'status'
  | 'generic';

export interface PlatformAuditEvent {
  id: string;
  account_id: string | null;
  account_name: string | null;
  actor_id: string | null;
  actor_kind: AuditActorKind;
  actor_name: string | null;
  actor_email: string | null;
  action: string;
  resource: string | null;
  row_count: number | null;
  details: Record<string, unknown>;
  created_at: string;
  target_kind: AuditTargetKind | null;
  target_id: string | null;
  target_label: string | null;
  target_email: string | null;
}

export interface PlatformAuditActor {
  id: string | null;
  kind: AuditActorKind;
  name: string;
  email: string | null;
}

export interface PlatformAuditResponse {
  rows: PlatformAuditEvent[];
  total: number;
  action_counts: Record<string, number>;
  actors: PlatformAuditActor[];
  line_labels: Record<string, string>;
  role_labels: Record<string, string>;
}

export interface AuditRefs {
  lineLabels: Record<string, string>;
  roleLabels: Record<string, string>;
}

export interface AuditChange {
  kind: 'added' | 'removed' | 'changed' | 'info';
  text: string;
}

export interface AuditTechnicalField {
  label: string;
  value: string;
}

export interface AuditDescription {
  actorName: string;
  headline: string;
  summary?: string;
  tone: AuditTone;
  icon: AuditIconKey;
  changes: AuditChange[];
  technical: AuditTechnicalField[];
}

export interface AuditWorkspaceGroup {
  kind: 'workspace';
  key: string;
  actorName: string;
  actorKind: AuditActorKind;
  actorEmail: string | null;
  accountId: string | null;
  accountName: string | null;
  rows: PlatformAuditEvent[];
  start: string;
  end: string;
  changeCount: number;
  hasEnter: boolean;
  hasExit: boolean;
  resourceCounts: { resource: string; label: string; count: number }[];
}

export interface AuditEventItem {
  kind: 'event';
  key: string;
  row: PlatformAuditEvent;
}

export type AuditFeedItem = AuditEventItem | AuditWorkspaceGroup;

export type AuditRange = 'all' | 'today' | '7d' | '30d';

export const AUDIT_CATEGORIES: readonly {
  id: AuditCategory;
  label: string;
  description: string;
}[] = [
  {
    id: 'all',
    label: 'All activity',
    description: 'Changes across organizations and the platform',
  },
  {
    id: 'people',
    label: 'People & access',
    description: 'Members, roles, permissions and line access',
  },
  {
    id: 'organizations',
    label: 'Organizations',
    description: 'Organization creation, invitations and status',
  },
  {
    id: 'whatsapp',
    label: 'WhatsApp',
    description: 'Line disconnects and WABA onboarding',
  },
  {
    id: 'workspace',
    label: 'Workspace activity',
    description: 'Platform owner workspace sessions and record changes',
  },
  {
    id: 'platform',
    label: 'Platform settings',
    description: 'Permission registry and global settings',
  },
  {
    id: 'views',
    label: 'Page views',
    description: 'Routine console reads',
  },
];

export const AUDIT_RANGES: readonly { id: AuditRange; label: string }[] = [
  { id: 'all', label: 'All time' },
  { id: 'today', label: 'Today' },
  { id: '7d', label: 'Last 7 days' },
  { id: '30d', label: 'Last 30 days' },
];

const CATEGORY_ACTIONS: Record<
  Exclude<AuditCategory, 'all'>,
  readonly string[]
> = {
  people: [
    'invite',
    'revoke_invitation',
    'invitation.redeemed',
    'role',
    'rename_member',
    'status',
    'remove_member',
    'overrides',
    'lines',
    'save_role',
    'delete_role',
    'transfer_ownership',
    'platform.appoint_admin',
    'platform.admin_status',
    'platform.assign_member',
    'platform.owner_assigned',
    'platform.owner_transferred',
    'platform.owner_removed',
    'platform.set_platform_permission',
  ],
  organizations: [
    'platform.create_organization',
    'platform.invite_organization',
    'platform.revoke_invitation',
    'platform.status',
  ],
  whatsapp: [
    'platform.line_disconnect',
    'platform.request_waba_onboarding',
    'platform.assign_waba_onboarding',
    'platform.cancel_waba_onboarding',
    'platform.waba_provision',
  ],
  workspace: [
    'platform.workspace_enter',
    'platform.workspace_exit',
    'platform.workspace_write',
  ],
  platform: ['platform.registry', 'platform.settings'],
  views: ['platform.read'],
};

const ACTION_KEYWORDS: Record<string, string> = {
  invite: 'invited invite invitation join member email team access',
  revoke_invitation: 'revoked revoke cancelled cancel invitation member email',
  'invitation.redeemed': 'accepted redeemed invitation joined join member',
  role: 'role changed updated member permissions access voice calls',
  rename_member: 'renamed rename name member',
  status: 'activated deactivated status member disabled enabled',
  remove_member: 'removed remove deleted member team',
  overrides:
    'permissions permission overrides grant granted deny denied access voice calls',
  lines: 'whatsapp lines line phone numbers access granted removed',
  save_role: 'role created updated saved permissions access voice calls',
  delete_role: 'role deleted removed permissions access voice calls',
  transfer_ownership: 'ownership owner transferred transfer',
  'platform.create_organization': 'created organization org client workspace',
  'platform.invite_organization':
    'created organization invited invite owner client email',
  'platform.revoke_invitation': 'revoked invitation organization owner client',
  'platform.status':
    'suspended suspend reactivated activated status organization',
  'platform.appoint_admin': 'appointed admin organization',
  'platform.admin_status': 'admin activated deactivated status',
  'platform.assign_member': 'assigned assign member organization role user access',
  'platform.registry': 'permission registry updated',
  'platform.settings':
    'global setting settings updated maintenance support url',
  'platform.workspace_enter': 'entered workspace organization impersonation',
  'platform.workspace_exit': 'exited workspace organization',
  'platform.workspace_write':
    'workspace changed created updated deleted conversation contact template broadcast deal pipeline automation flow line',
  'platform.request_waba_onboarding':
    'waba onboarding request whatsapp client business',
  'platform.assign_waba_onboarding': 'waba onboarding assigned whatsapp client',
  'platform.cancel_waba_onboarding':
    'waba onboarding cancelled canceled whatsapp client',
  'platform.line_disconnect':
    'disconnected disconnect whatsapp line number phone',
  'platform.waba_provision': 'waba provisioned provisioning numbers whatsapp',
  'platform.owner_assigned': 'platform owner assigned',
  'platform.owner_transferred': 'platform owner transferred',
  'platform.owner_removed': 'platform owner removed revoked',
  'platform.set_platform_permission':
    'permission granted revoked delete recording recordings calls access',
  'recording.delete': 'deleted recording call recordings audio drive',
  'phone_number.purchase': 'phone number bought assigned added credits',
  'platform.read': 'viewed view read page views',
};

const VIEW_RESOURCE_LABELS: Record<string, string> = {
  organizations: 'Organizations list',
  members: 'Members list',
  pending: 'Pending users list',
  roles: 'Roles list',
  lines: 'WhatsApp lines list',
  invitations: 'Invitations list',
  waba_onboarding: 'WABA onboarding list',
  registry: 'Permission registry',
  settings: 'Global settings',
  audit: 'Audit trail',
};

const RECORD_RESOURCE_LABELS: Record<string, [string, string]> = {
  conversations: ['conversation', 'conversations'],
  contacts: ['contact', 'contacts'],
  message_templates: ['message template', 'message templates'],
  whatsapp_config: ['WhatsApp line', 'WhatsApp lines'],
  broadcasts: ['broadcast', 'broadcasts'],
  automations: ['automation', 'automations'],
  flows: ['flow', 'flows'],
  deals: ['deal', 'deals'],
  pipelines: ['pipeline', 'pipelines'],
  account_members: ['member', 'members'],
  organization_roles: ['role', 'roles'],
  account_invitations: ['invitation', 'invitations'],
  member_permission_overrides: ['permission override', 'permission overrides'],
  member_line_grants: ['line grant', 'line grants'],
};

const SETTING_LABELS: Record<string, string> = {
  maintenance_notice: 'Maintenance notice',
  support_url: 'Support URL',
};

const PERMISSION_NAMES = new Map<string, string>(
  PERMISSIONS.map((permission) => [String(permission.key), permission.name])
);

const WORKSPACE_ACTIONS = new Set([
  'platform.workspace_enter',
  'platform.workspace_exit',
  'platform.workspace_write',
]);

const WORKSPACE_GROUP_GAP_MS = 30 * 60 * 1000;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asText(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value);
}

function stringList(value: unknown): string[] {
  return asArray(value).filter(
    (item): item is string => typeof item === 'string'
  );
}

function humanizeToken(value: string): string {
  const cleaned = value
    .replace(/[._-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return 'Unknown';
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

function humanizeAction(action: string): string {
  return action
    .replace(/[._-]+/g, ' ')
    .trim()
    .toLowerCase();
}

function plural(count: number, singular: string, pluralForm?: string) {
  return `${count} ${count === 1 ? singular : (pluralForm ?? `${singular}s`)}`;
}

function effectLabel(effect: string): string {
  if (effect === 'grant') return 'Granted';
  if (effect === 'deny') return 'Denied';
  return humanizeToken(effect);
}

export function permissionShortName(key: string): string {
  return PERMISSION_NAMES.get(key) ?? humanizeToken(key);
}

export function permissionDisplay(key: string): string {
  const name = PERMISSION_NAMES.get(key);
  return name ? `${name} (${key})` : humanizeToken(key);
}

function roleLabel(
  role: unknown,
  roleId: unknown,
  refs: AuditRefs
): string | null {
  const roleText = asText(role);
  const base =
    roleText === 'owner'
      ? 'Owner'
      : roleText === 'admin'
        ? 'Admin'
        : roleText === 'member'
          ? 'Member'
          : roleText
            ? humanizeToken(roleText)
            : null;
  const custom = asText(roleId) ? refs.roleLabels[asText(roleId)] : null;
  if (base && custom && custom.toLowerCase() !== base.toLowerCase()) {
    return `${base} (${custom})`;
  }
  return base ?? custom ?? null;
}

function statusLabel(status: string): string {
  if (status === 'active') return 'Active';
  if (status === 'deactivated') return 'Deactivated';
  if (status === 'suspended') return 'Suspended';
  return humanizeToken(status);
}

function lineLabel(id: string, refs: AuditRefs): string {
  return refs.lineLabels[id] ?? `WhatsApp line ${id.slice(0, 8)}`;
}

function recordResourceLabel(resource: string | null, pluralForm = false) {
  const pair = resource ? RECORD_RESOURCE_LABELS[resource] : null;
  if (pair) return pluralForm ? pair[1] : pair[0];
  const fallback = humanizeToken(resource ?? 'record').toLowerCase();
  return pluralForm ? `${fallback}s` : fallback;
}

function viewResourceLabel(resource: string | null): string {
  if (!resource) return 'platform data';
  return VIEW_RESOURCE_LABELS[resource] ?? humanizeToken(resource);
}

function actorDisplay(row: PlatformAuditEvent): string {
  return (
    row.actor_name ||
    row.actor_email ||
    (row.actor_kind === 'platform_owner'
      ? 'Platform Owner'
      : row.actor_kind === 'system'
        ? 'System'
        : 'Former member')
  );
}

function optionalTarget(row: PlatformAuditEvent): string | null {
  return row.target_label || row.target_email || null;
}

function targetDisplay(row: PlatformAuditEvent, fallback: string): string {
  return optionalTarget(row) ?? fallback;
}

function orgDisplay(row: PlatformAuditEvent): string | null {
  return row.account_name || null;
}

function diffSummary(
  added: number,
  removed: number,
  changed: number,
  singular: string,
  pluralForm?: string
): string {
  const noun = (count: number) =>
    count === 1 ? singular : (pluralForm ?? `${singular}s`);
  const parts: string[] = [];
  if (added > 0) parts.push(`${added} ${noun(added)} added`);
  if (removed > 0) parts.push(`${removed} ${noun(removed)} removed`);
  if (changed > 0) parts.push(`${changed} ${noun(changed)} changed`);
  return parts.join(', ');
}

function diffLists(before: string[], after: string[]) {
  const beforeSet = new Set(before);
  const afterSet = new Set(after);
  return {
    added: after.filter((item) => !beforeSet.has(item)),
    removed: before.filter((item) => !afterSet.has(item)),
  };
}

interface OverrideEntry {
  permission_key: string;
  effect: string;
}

function overrideList(value: unknown): OverrideEntry[] {
  return asArray(value).flatMap((item) => {
    const record = asRecord(item);
    const permissionKey = asText(record?.permission_key);
    const effect = asText(record?.effect);
    return permissionKey && effect
      ? [{ permission_key: permissionKey, effect }]
      : [];
  });
}

function permissionChangeLines(
  before: string[],
  after: string[]
): { changes: AuditChange[]; summary: string } {
  const { added, removed } = diffLists(before, after);
  const changes: AuditChange[] = [
    ...[...added]
      .sort()
      .map((key) => ({ kind: 'added' as const, text: permissionDisplay(key) })),
    ...[...removed].sort().map((key) => ({
      kind: 'removed' as const,
      text: permissionDisplay(key),
    })),
  ];
  return {
    changes,
    summary: diffSummary(added.length, removed.length, 0, 'permission'),
  };
}

function overrideChangeLines(before: OverrideEntry[], after: OverrideEntry[]) {
  const beforeMap = new Map(
    before.map((entry) => [entry.permission_key, entry.effect])
  );
  const afterMap = new Map(
    after.map((entry) => [entry.permission_key, entry.effect])
  );
  const changes: AuditChange[] = [];
  let added = 0;
  let removed = 0;
  let changed = 0;

  for (const [key, effect] of [...afterMap.entries()].sort(([a], [b]) =>
    a.localeCompare(b)
  )) {
    if (!beforeMap.has(key)) {
      added += 1;
      changes.push({
        kind: 'added',
        text: `${effectLabel(effect)} ${permissionDisplay(key)}`,
      });
    } else if (beforeMap.get(key) !== effect) {
      changed += 1;
      changes.push({
        kind: 'changed',
        text: `Changed ${permissionDisplay(key)} from ${effectLabel(beforeMap.get(key) ?? '')} to ${effectLabel(effect)}`,
      });
    }
  }
  for (const [key, effect] of [...beforeMap.entries()].sort(([a], [b]) =>
    a.localeCompare(b)
  )) {
    if (!afterMap.has(key)) {
      removed += 1;
      changes.push({
        kind: 'removed',
        text: `Removed ${effect === 'grant' ? 'grant of' : effect === 'deny' ? 'denial of' : ''} ${permissionDisplay(key)}`.replace(
          /\s+/g,
          ' '
        ),
      });
    }
  }

  return {
    changes,
    summary: diffSummary(added, removed, changed, 'permission'),
  };
}

function presentationFor(action: string): {
  tone: AuditTone;
  icon: AuditIconKey;
} {
  switch (action) {
    case 'invite':
    case 'invitation.redeemed':
      return { tone: 'positive', icon: 'invite' };
    case 'revoke_invitation':
    case 'platform.revoke_invitation':
      return { tone: 'warning', icon: 'remove' };
    case 'role':
    case 'overrides':
    case 'lines':
      return { tone: 'neutral', icon: 'permissions' };
    case 'rename_member':
      return { tone: 'neutral', icon: 'role' };
    case 'status':
      return { tone: 'warning', icon: 'status' };
    case 'remove_member':
      return { tone: 'danger', icon: 'remove' };
    case 'save_role':
      return { tone: 'neutral', icon: 'role' };
    case 'delete_role':
      return { tone: 'danger', icon: 'role' };
    case 'transfer_ownership':
      return { tone: 'neutral', icon: 'owner' };
    case 'platform.create_organization':
    case 'platform.invite_organization':
      return { tone: 'positive', icon: 'organization' };
    case 'platform.status':
      return { tone: 'warning', icon: 'organization' };
    case 'platform.appoint_admin':
    case 'platform.assign_member':
      return { tone: 'positive', icon: 'role' };
    case 'platform.admin_status':
      return { tone: 'warning', icon: 'status' };
    case 'platform.registry':
      return { tone: 'neutral', icon: 'registry' };
    case 'platform.settings':
      return { tone: 'neutral', icon: 'settings' };
    case 'platform.workspace_enter':
    case 'platform.workspace_exit':
    case 'platform.workspace_write':
      return { tone: 'info', icon: 'workspace' };
    case 'platform.line_disconnect':
      return { tone: 'danger', icon: 'disconnect' };
    case 'platform.request_waba_onboarding':
    case 'platform.assign_waba_onboarding':
    case 'platform.cancel_waba_onboarding':
    case 'platform.waba_provision':
      return { tone: 'neutral', icon: 'waba' };
    case 'platform.owner_assigned':
    case 'platform.owner_transferred':
      return { tone: 'neutral', icon: 'owner' };
    case 'platform.owner_removed':
      return { tone: 'warning', icon: 'owner' };
    case 'platform.set_platform_permission':
      return { tone: 'neutral', icon: 'permissions' };
    case 'recording.delete':
      return { tone: 'warning', icon: 'remove' };
    case 'phone_number.purchase':
      return { tone: 'positive', icon: 'lines' };
    case 'platform.read':
      return { tone: 'info', icon: 'view' };
    default:
      return { tone: 'neutral', icon: 'generic' };
  }
}

function technicalFields(row: PlatformAuditEvent): AuditTechnicalField[] {
  const fields: AuditTechnicalField[] = [
    { label: 'Event ID', value: row.id },
    { label: 'Action', value: row.action },
  ];
  if (row.resource) fields.push({ label: 'Resource', value: row.resource });
  fields.push({ label: 'Actor kind', value: row.actor_kind });
  if (row.actor_id) fields.push({ label: 'Actor ID', value: row.actor_id });
  if (row.account_id) {
    fields.push({ label: 'Organization ID', value: row.account_id });
  }
  if (row.target_kind) {
    fields.push({ label: 'Target kind', value: row.target_kind });
  }
  if (row.target_id) fields.push({ label: 'Target ID', value: row.target_id });
  fields.push({ label: 'Created at', value: row.created_at });
  fields.push({
    label: 'Raw details',
    value: JSON.stringify(row.details ?? {}, null, 2),
  });
  return fields;
}

export function describeAuditEvent(
  row: PlatformAuditEvent,
  refs: AuditRefs = { lineLabels: {}, roleLabels: {} }
): AuditDescription {
  const actorName = actorDisplay(row);
  const details = asRecord(row.details) ?? {};
  const base = presentationFor(row.action);
  let headline = `performed ${humanizeAction(row.action)}`;
  let summary: string | undefined;
  const changes: AuditChange[] = [];
  let tone = base.tone;

  const before = asRecord(details.before);
  const after = asRecord(details.after);

  switch (row.action) {
    case 'invite': {
      const email =
        row.target_email ||
        row.target_label ||
        asText(after?.email) ||
        'a new member';
      const role = roleLabel(after?.membership_role, after?.role_id, refs);
      const org = orgDisplay(row);
      headline = `invited ${email}${org ? ` to join ${org}` : ''}${role ? ` as ${role}` : ''}`;
      if (role) changes.push({ kind: 'info', text: `Role: ${role}` });
      const lineIds = stringList(after?.line_ids);
      if (lineIds.length > 0) {
        changes.push({
          kind: 'info',
          text: `WhatsApp lines: ${lineIds.map((id) => lineLabel(id, refs)).join(', ')}`,
        });
      }
      break;
    }
    case 'revoke_invitation': {
      const email =
        row.target_email || row.target_label || asText(details.email);
      headline = email
        ? `revoked the invitation for ${email}`
        : 'revoked a pending invitation';
      break;
    }
    case 'invitation.redeemed': {
      const org = orgDisplay(row);
      headline = `accepted their invitation${org ? ` and joined ${org}` : ''}`;
      if (details.bootstrap === true) {
        changes.push({
          kind: 'info',
          text: 'Created the organization and became its Owner',
        });
      }
      break;
    }
    case 'role': {
      const target = targetDisplay(row, 'a member');
      const beforeRole = before
        ? roleLabel(before.membership_role, before.role_id, refs)
        : null;
      const afterRole = after
        ? roleLabel(after.membership_role, after.role_id, refs)
        : null;
      if (beforeRole && afterRole && beforeRole !== afterRole) {
        headline = `changed ${target}'s role from ${beforeRole} to ${afterRole}`;
        changes.push({
          kind: 'changed',
          text: `Role: ${beforeRole} → ${afterRole}`,
        });
      } else if (afterRole) {
        headline = `set ${target}'s role to ${afterRole}`;
        changes.push({ kind: 'changed', text: `Role: ${afterRole}` });
      } else {
        headline = `updated ${target}'s role`;
      }
      const afterRoleKind = asText(after?.membership_role);
      if (afterRoleKind !== 'admin' && afterRoleKind !== 'owner') {
        const permissionDiff = permissionChangeLines(
          stringList(before?.permissions),
          stringList(after?.permissions)
        );
        changes.push(...permissionDiff.changes);
        summary = permissionDiff.summary || undefined;
      }
      break;
    }
    case 'rename_member': {
      const oldName = asText(before?.full_name) || 'a member';
      const newName =
        asText(after?.full_name) || targetDisplay(row, 'a member');
      headline = `renamed ${oldName} to ${newName}`;
      changes.push({
        kind: 'changed',
        text: `Name: ${oldName} → ${newName}`,
      });
      break;
    }
    case 'status': {
      const target = targetDisplay(row, 'a member');
      const oldStatus = asText(before?.status);
      const newStatus = asText(after?.status);
      if (newStatus === 'deactivated') {
        headline = `deactivated ${target}`;
        tone = 'warning';
      } else if (newStatus === 'active') {
        headline = `reactivated ${target}`;
        tone = 'positive';
      } else {
        headline = `changed ${target}'s status`;
      }
      if (oldStatus || newStatus) {
        changes.push({
          kind: 'changed',
          text: `Status: ${oldStatus ? statusLabel(oldStatus) : '—'} → ${newStatus ? statusLabel(newStatus) : '—'}`,
        });
      }
      break;
    }
    case 'remove_member': {
      const target = targetDisplay(row, 'a member');
      const org = orgDisplay(row);
      headline = `removed ${target}${org ? ` from ${org}` : ''}`;
      const removedRole = before
        ? roleLabel(before.membership_role, before.role_id, refs)
        : null;
      if (removedRole) {
        changes.push({ kind: 'info', text: `Was ${removedRole}` });
      }
      break;
    }
    case 'overrides': {
      const target = targetDisplay(row, 'a member');
      headline = `changed permissions for ${target}`;
      const diff = overrideChangeLines(
        overrideList(before?.overrides),
        overrideList(after?.overrides)
      );
      changes.push(...diff.changes);
      summary = diff.summary || undefined;
      break;
    }
    case 'lines': {
      const target = targetDisplay(row, 'a member');
      headline = `updated WhatsApp line access for ${target}`;
      const { added, removed } = diffLists(
        stringList(before?.line_ids),
        stringList(after?.line_ids)
      );
      changes.push(
        ...added.map((id) => ({
          kind: 'added' as const,
          text: lineLabel(id, refs),
        })),
        ...removed.map((id) => ({
          kind: 'removed' as const,
          text: lineLabel(id, refs),
        }))
      );
      summary = diffSummary(added.length, removed.length, 0, 'line');
      break;
    }
    case 'save_role': {
      const name = asText(after?.name) || asText(before?.name) || 'a role';
      headline = before
        ? `updated the role "${name}"`
        : `created the role "${name}"`;
      const description = asText(after?.description);
      if (description) {
        changes.push({ kind: 'info', text: `Description: ${description}` });
      }
      const permissionDiff = permissionChangeLines(
        stringList(before?.permissions),
        stringList(after?.permissions)
      );
      changes.push(...permissionDiff.changes);
      summary = permissionDiff.summary || undefined;
      break;
    }
    case 'delete_role': {
      const name = asText(before?.name) || row.target_label || 'a custom role';
      headline = `deleted the role "${name}"`;
      const removedPermissions = stringList(before?.permissions).length;
      if (removedPermissions > 0) {
        summary = `${plural(removedPermissions, 'permission')} removed`;
      }
      break;
    }
    case 'transfer_ownership': {
      const target = targetDisplay(row, 'a new owner');
      const org = orgDisplay(row);
      headline = `transferred ownership${org ? ` of ${org}` : ''} to ${target}`;
      changes.push({
        kind: 'changed',
        text: `Owner: ${actorName} → ${target}`,
      });
      break;
    }
    case 'platform.create_organization': {
      const org =
        row.account_name || asText(details.name) || 'a new organization';
      const target = optionalTarget(row);
      headline = `created the organization ${org}${target ? ` for ${target}` : ''}`;
      break;
    }
    case 'platform.invite_organization': {
      const org =
        row.account_name || asText(details.name) || 'a new organization';
      const email =
        row.target_email ||
        row.target_label ||
        asText(details.email) ||
        'an owner';
      headline = `created the organization ${org} and invited ${email} to own it`;
      break;
    }
    case 'platform.revoke_invitation': {
      const email =
        row.target_email || row.target_label || asText(details.email);
      headline = email
        ? `revoked the invitation for ${email}`
        : 'revoked a pending organization invitation';
      break;
    }
    case 'platform.status': {
      const org = orgDisplay(row) || 'an organization';
      const status = asText(details.status);
      if (status === 'suspended') {
        headline = `suspended the organization ${org}`;
        tone = 'warning';
      } else if (status === 'active') {
        headline = `reactivated the organization ${org}`;
        tone = 'positive';
      } else {
        headline = `changed the status of the organization ${org}`;
      }
      if (status) {
        changes.push({
          kind: 'changed',
          text: `Status: ${statusLabel(status)}`,
        });
      }
      break;
    }
    case 'platform.appoint_admin': {
      const target = targetDisplay(row, 'a user');
      const org = orgDisplay(row);
      headline = `appointed ${target} as an organization Admin${org ? ` in ${org}` : ''}`;
      break;
    }
    case 'platform.assign_member': {
      const target = targetDisplay(row, 'a user');
      const org = orgDisplay(row) || 'an organization';
      const isAdmin = asText(details.membership_role) === 'admin';
      headline = `assigned ${target} to ${org} as ${isAdmin ? 'an organization Admin' : 'a User'}`;
      changes.push({
        kind: 'info',
        text: `Role: ${isAdmin ? 'Admin' : 'User'}`,
      });
      break;
    }
    case 'platform.admin_status': {
      const target = targetDisplay(row, 'an Admin');
      const status = asText(details.status);
      if (status === 'member') {
        headline = `converted Admin ${target} to a User`;
        tone = 'warning';
        changes.push({ kind: 'changed', text: 'Role: Admin → User' });
        break;
      }
      if (status === 'deactivated') {
        headline = `deactivated Admin ${target}`;
        tone = 'warning';
      } else if (status === 'active') {
        headline = `reactivated Admin ${target}`;
        tone = 'positive';
      } else {
        headline = `changed Admin status for ${target}`;
      }
      if (status) {
        changes.push({
          kind: 'changed',
          text: `Status: ${statusLabel(status)}`,
        });
      }
      break;
    }
    case 'platform.registry': {
      const key = asText(details.key);
      const name = asText(details.name);
      const display = key
        ? PERMISSION_NAMES.has(key)
          ? `${PERMISSION_NAMES.get(key)} (${key})`
          : humanizeToken(key)
        : name;
      headline = display
        ? `updated the permission "${display}" in the permission registry`
        : 'updated the permission registry';
      break;
    }
    case 'platform.set_platform_permission': {
      const key = asText(details.permission_key);
      const label = key ? permissionShortName(key) : 'permission';
      const target = targetDisplay(row, 'a user');
      const granted = details.granted === true || details.granted === 'true';
      headline = `${granted ? 'granted' : 'revoked'} ${label} ${granted ? 'to' : 'from'} ${target}`;
      tone = granted ? 'positive' : 'warning';
      changes.push({
        kind: granted ? 'added' : 'removed',
        text: `${label}: ${granted ? 'granted' : 'revoked'}`,
      });
      break;
    }
    case 'phone_number.purchase': {
      const org = orgDisplay(row);
      headline = `added phone number ${asText(details.number) || ''}${org ? ` to ${org}` : ''}`;
      if (typeof details.credits === 'number') {
        changes.push({ kind: 'info', text: `Cost: ${details.credits} credits` });
      }
      break;
    }
    case 'recording.delete': {
      headline = 'deleted a call recording';
      tone = 'warning';
      if (details.had_drive_export === true) {
        changes.push({ kind: 'info', text: 'Google Drive copy deleted' });
      }
      break;
    }
    case 'platform.settings': {
      const key = asText(details.key);
      const label = key ? (SETTING_LABELS[key] ?? humanizeToken(key)) : null;
      headline = label
        ? `updated the global setting "${label}"`
        : 'updated global settings';
      const value = details.value;
      const previous = details.previous_value;
      if (typeof value === 'string') {
        if (typeof previous === 'string' && previous !== value) {
          changes.push({
            kind: 'changed',
            text: `Value: "${previous}" → "${value}"`,
          });
        } else {
          changes.push({ kind: 'info', text: `New value: "${value}"` });
        }
      }
      break;
    }
    case 'platform.workspace_enter': {
      const org = orgDisplay(row) || 'an organization';
      headline = `entered the ${org} workspace`;
      break;
    }
    case 'platform.workspace_exit': {
      const org = orgDisplay(row) || 'an organization';
      headline = `exited the ${org} workspace`;
      break;
    }
    case 'platform.workspace_write': {
      const op = asText(details.op);
      const verb =
        op === 'INSERT'
          ? 'created'
          : op === 'UPDATE'
            ? 'updated'
            : op === 'DELETE'
              ? 'deleted'
              : 'changed';
      const label = recordResourceLabel(row.resource);
      const article = /^[aeiou]/i.test(label) ? 'an' : 'a';
      headline = `${verb} ${article} ${label}`;
      break;
    }
    case 'platform.line_disconnect': {
      const line = optionalTarget(row);
      headline = line
        ? `disconnected the WhatsApp line ${line}`
        : 'disconnected a WhatsApp line';
      const result = asRecord(details.result);
      if (result?.removed === true) {
        changes.push({ kind: 'info', text: 'Unused line removed' });
      } else if (result?.disconnected === true) {
        changes.push({
          kind: 'info',
          text: 'Line marked disconnected; existing conversations kept',
        });
      }
      break;
    }
    case 'platform.request_waba_onboarding': {
      const org = orgDisplay(row);
      headline = `recorded a client WABA onboarding request${org ? ` for ${org}` : ''}`;
      const businessId = asText(details.client_business_id);
      if (businessId) {
        changes.push({
          kind: 'info',
          text: `Client Business ID: ${businessId}`,
        });
      }
      const wabaName = asText(details.waba_name);
      if (wabaName) {
        changes.push({ kind: 'info', text: `WABA name: ${wabaName}` });
      }
      const contactEmail = asText(details.contact_email);
      if (contactEmail) {
        changes.push({ kind: 'info', text: `Contact email: ${contactEmail}` });
      }
      break;
    }
    case 'platform.assign_waba_onboarding': {
      const waba = optionalTarget(row) || 'a WABA request';
      const org = orgDisplay(row) || 'an organization';
      headline = `assigned the WABA ${waba} to ${org}`;
      break;
    }
    case 'platform.cancel_waba_onboarding': {
      const waba = optionalTarget(row);
      headline = `cancelled the WABA onboarding request${waba ? ` for ${waba}` : ''}`;
      break;
    }
    case 'platform.waba_provision': {
      const waba = optionalTarget(row) || 'a WABA';
      const provisioned = asArray(details.provisioned);
      headline =
        provisioned.length > 0
          ? `provisioned ${plural(provisioned.length, 'WhatsApp number')} from ${waba}`
          : `checked provisioning for ${waba}`;
      const wabaId = asText(details.waba_id);
      if (wabaId) {
        changes.push({ kind: 'info', text: `WABA ID: ${wabaId}` });
      }
      const syncStatus = asText(details.sync_status);
      if (syncStatus) {
        changes.push({
          kind: 'info',
          text: `Sync result: ${humanizeToken(syncStatus)}`,
        });
      }
      break;
    }
    case 'platform.owner_assigned': {
      const target = targetDisplay(row, 'a user');
      headline = `assigned the Platform Owner role to ${target}`;
      break;
    }
    case 'platform.owner_transferred': {
      const target = targetDisplay(row, 'a user');
      headline = `transferred Platform Owner to ${target}`;
      break;
    }
    case 'platform.owner_removed': {
      const target = targetDisplay(row, 'a user');
      headline = `removed the Platform Owner role from ${target}`;
      break;
    }
    case 'platform.read': {
      headline = `viewed the ${viewResourceLabel(row.resource)}`;
      if (row.row_count !== null) {
        summary = `${plural(row.row_count, 'record')} returned`;
      }
      break;
    }
    default: {
      headline = `performed ${humanizeAction(row.action)}`;
      if (row.resource) {
        changes.push({
          kind: 'info',
          text: `Resource: ${humanizeToken(row.resource)}`,
        });
      }
      break;
    }
  }

  return {
    actorName,
    headline,
    summary: summary || undefined,
    tone,
    icon: base.icon,
    changes,
    technical: technicalFields(row),
  };
}

export function isWorkspaceAction(action: string): boolean {
  return WORKSPACE_ACTIONS.has(action);
}

function buildWorkspaceGroup(rows: PlatformAuditEvent[]): AuditWorkspaceGroup {
  const first = rows[0];
  const last = rows[rows.length - 1];
  const resourceMap = new Map<string, number>();
  let changeCount = 0;
  let hasEnter = false;
  let hasExit = false;
  for (const row of rows) {
    if (row.action === 'platform.workspace_write') {
      changeCount += 1;
      const resource = row.resource ?? 'record';
      resourceMap.set(resource, (resourceMap.get(resource) ?? 0) + 1);
    } else if (row.action === 'platform.workspace_enter') {
      hasEnter = true;
    } else if (row.action === 'platform.workspace_exit') {
      hasExit = true;
    }
  }
  return {
    kind: 'workspace',
    key: `workspace:${last.id}:${first.id}`,
    actorName: actorDisplay(first),
    actorKind: first.actor_kind,
    actorEmail: first.actor_email,
    accountId: first.account_id,
    accountName: first.account_name,
    rows,
    start: last.created_at,
    end: first.created_at,
    changeCount,
    hasEnter,
    hasExit,
    resourceCounts: [...resourceMap.entries()]
      .map(([resource, count]) => ({
        resource,
        label: recordResourceLabel(resource, count !== 1),
        count,
      }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)),
  };
}

export function groupAuditEvents(rows: PlatformAuditEvent[]): AuditFeedItem[] {
  const items: AuditFeedItem[] = [];
  let group: PlatformAuditEvent[] = [];

  const flush = () => {
    if (group.length === 0) return;
    if (group.length === 1) {
      items.push({ kind: 'event', key: group[0].id, row: group[0] });
    } else {
      items.push(buildWorkspaceGroup(group));
    }
    group = [];
  };

  for (const row of rows) {
    if (!isWorkspaceAction(row.action)) {
      flush();
      items.push({ kind: 'event', key: row.id, row });
      continue;
    }
    if (group.length === 0) {
      group.push(row);
      continue;
    }
    const previous = group[group.length - 1];
    const gap =
      new Date(previous.created_at).getTime() -
      new Date(row.created_at).getTime();
    const sameActor =
      previous.actor_id === row.actor_id &&
      previous.actor_kind === row.actor_kind;
    const sameAccount = previous.account_id === row.account_id;
    if (sameActor && sameAccount && gap >= 0 && gap <= WORKSPACE_GROUP_GAP_MS) {
      group.push(row);
    } else {
      flush();
      group.push(row);
    }
  }
  flush();
  return items;
}

export function describeWorkspaceGroup(group: AuditWorkspaceGroup): {
  actorName: string;
  headline: string;
  summary: string;
  tone: AuditTone;
  icon: AuditIconKey;
} {
  const org = group.accountName || 'the organization';
  const headline =
    group.changeCount > 0
      ? `worked in the ${org} workspace`
      : `entered and exited the ${org} workspace`;
  const resourceSummary = group.resourceCounts
    .map((entry) => `${entry.count} ${entry.label}`)
    .join(' · ');
  const summary =
    group.changeCount > 0
      ? `${plural(group.changeCount, 'change')}${resourceSummary ? ` · ${resourceSummary}` : ''}`
      : 'No record changes';
  return {
    actorName: group.actorName,
    headline,
    summary,
    tone: 'info',
    icon: 'workspace',
  };
}

export function actionsForCategory(category: AuditCategory): string[] | null {
  if (category === 'all') return null;
  return [...CATEGORY_ACTIONS[category]];
}

export function includeReadsForCategory(category: AuditCategory): boolean {
  return category === 'views';
}

export function categoryForAction(action: string): AuditActionCategory {
  for (const category of Object.keys(CATEGORY_ACTIONS) as Exclude<
    AuditCategory,
    'all'
  >[]) {
    if (CATEGORY_ACTIONS[category].includes(action)) return category;
  }
  return 'other';
}

export function categoryCounts(
  actionCounts: Record<string, number>
): Record<AuditCategory, number> {
  const counts: Record<AuditCategory, number> = {
    all: 0,
    people: 0,
    organizations: 0,
    whatsapp: 0,
    workspace: 0,
    platform: 0,
    views: 0,
  };
  for (const [action, count] of Object.entries(actionCounts)) {
    const safeCount = Number.isFinite(count) ? count : 0;
    const category = categoryForAction(action);
    if (category === 'views') {
      counts.views += safeCount;
    } else {
      counts.all += safeCount;
      if (category !== 'other') counts[category] += safeCount;
    }
  }
  return counts;
}

export function actionsMatchingSearch(term: string): string[] {
  const normalized = term.trim().toLowerCase();
  if (!normalized) return [];
  const words = normalized.split(/\s+/).filter(Boolean);
  return Object.entries(ACTION_KEYWORDS)
    .filter(
      ([, keywords]) =>
        keywords.includes(normalized) ||
        words.every((word) => keywords.includes(word))
    )
    .map(([action]) => action);
}

export function rangeToBounds(
  range: AuditRange,
  now: Date = new Date()
): { from: string | null; to: string | null } {
  if (range === 'all') return { from: null, to: null };
  const end = now;
  let start: Date;
  if (range === 'today') {
    start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  } else if (range === '7d') {
    start = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  } else {
    start = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  }
  return { from: start.toISOString(), to: end.toISOString() };
}
