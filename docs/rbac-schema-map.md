# RBAC Schema Map

Proposed database structure for Platform Owner, Organizations, Org Admins,
Members, custom roles, permission overrides, and WhatsApp line access.

## 1. Scope and Status

- Design only. No application code, migrations, or database changes.
- Source of truth: `rbac-implementation-plan.md`.
- `user-permissions-architecture.md` is supplementary; the implementation
  plan takes precedence where they differ.
- Existing `accounts` remain the organizations; do not introduce a separate
  `organizations` table.
- Platform Owner tenant reads use audited RPCs only, not direct tenant-table
  SELECT policies.
- Keep this document local and uncommitted for now.

Legend: PK = primary key, FK = foreign key, UK = unique constraint.

## 2. Entity Relationships

```mermaid
erDiagram
    AUTH_USERS ||--o| PROFILES : "has"
    AUTH_USERS ||--o| PLATFORM_OWNER : "may be"
    ACCOUNTS ||--o{ ACCOUNT_MEMBERS : "has"
    AUTH_USERS ||--o| ACCOUNT_MEMBERS : "one membership in v1"
    ACCOUNTS o|--o{ ORGANIZATION_ROLES : "owns custom roles"
    ORGANIZATION_ROLES o|--o{ ACCOUNT_MEMBERS : "assigned to members"
    ORGANIZATION_ROLES ||--o{ ROLE_PERMISSIONS : "contains"
    PERMISSIONS ||--o{ ROLE_PERMISSIONS : "included in"
    ACCOUNT_MEMBERS ||--o{ MEMBER_PERMISSION_OVERRIDES : "has"
    PERMISSIONS ||--o{ MEMBER_PERMISSION_OVERRIDES : "granted or denied"
    ACCOUNT_MEMBERS ||--o{ MEMBER_LINE_GRANTS : "has"
    ACCOUNTS ||--o{ WHATSAPP_CONFIG : "has lines"
    WHATSAPP_CONFIG ||--o{ MEMBER_LINE_GRANTS : "grants access to"
    ACCOUNTS ||--o{ ACCOUNT_INVITATIONS : "issues"
    ORGANIZATION_ROLES o|--o{ ACCOUNT_INVITATIONS : "proposes role"
    ACCOUNT_INVITATIONS ||--o{ INVITATION_LINE_GRANTS : "carries"
    WHATSAPP_CONFIG ||--o{ INVITATION_LINE_GRANTS : "grants access to"
    ACCOUNTS ||--o{ CONVERSATIONS : "owns"
    WHATSAPP_CONFIG o|--o{ CONVERSATIONS : "routes"
    CONVERSATIONS ||--o{ MESSAGES : "contains"
    ACCOUNTS ||--o{ API_KEYS : "owns"
    ACCOUNTS o|--o{ AUDIT_LOG : "scopes"
```

The diagram does not express every constraint. In particular,
`platform_owner` allows at most one row across the whole platform.

## 3. Table Inventory

| Table | Change | Purpose |
| --- | --- | --- |
| `platform_owner` | New | Optional singleton platform identity |
| `accounts` | Add status | Organization root |
| `profiles` | Retain during transition | User identity and legacy account fields |
| `account_members` | New | Membership source of truth |
| `permissions` | New | Permission registry |
| `organization_roles` | New | Built-in presets and organization custom roles |
| `role_permissions` | New | Permissions assigned to a role |
| `member_permission_overrides` | New | Per-member grants and denies |
| `member_line_grants` | New | Per-member WhatsApp line access |
| `account_invitations` | Add role reference and unique key | Invitations and acceptance history |
| `invitation_line_grants` | New | Line grants applied on redemption |
| `whatsapp_config` | Add composite unique key | Existing WhatsApp numbers |
| `conversations` | Policies change | Organization and line scope for chats |
| `messages` | Policies change | Inherits organization and line scope through conversation |
| `api_keys` | Authorization changes only | Organization-owned API keys |
| `audit_log` | New | Append-only security and platform access history |

## 4. Proposed Columns and Constraints

The following lists describe new columns and relevant existing columns,
not a replacement definition for every existing table.

### 4.1 Platform Owner: `platform_owner`

| Column | Type | Constraint / purpose |
| --- | --- | --- |
| `singleton` | boolean | PK, default true, CHECK value is true |
| `user_id` | uuid | NOT NULL, UK, FK to `auth.users(id)` |

- Empty at migration; assignment is a separate audited operation.
- The singleton PK and CHECK allow zero or one row.
- Ordinary users cannot assign themselves.
- No tenant access is granted by adding the owner to tenant SELECT policies.

### 4.2 Organizations: `accounts`

| Column | Type | Constraint / purpose |
| --- | --- | --- |
| `id` | uuid | Existing PK |
| `name` | text | Existing organization name |
| `owner_user_id` | uuid | Existing interim organization owner flag |
| `status` | text | NEW, NOT NULL, default active; active or suspended |
| `created_at`, `updated_at` | timestamptz | Existing timestamps |

Keep the existing owner flag and its unique index during transition.
Its long-term retention is a separate decision.

### 4.3 Profiles: `profiles`

- Keep existing name, email, avatar, and identity fields.
- `user_id` continues to identify the corresponding `auth.users` row.
- During transition, `account_id` and `account_role` remain compatibility
  fields synchronized with the new membership model.
- Pending signup eventually requires a profile with no organization.
  The existing NOT NULL constraint on `profiles.account_id` must therefore
  be addressed before that signup path is enabled.
- Drop legacy role fields only during the approved lockdown phase.

### 4.4 Memberships: `account_members`

| Column | Type | Constraint / purpose |
| --- | --- | --- |
| `account_id` | uuid | NOT NULL, PK part, FK to `accounts(id)` |
| `user_id` | uuid | NOT NULL, PK part, FK to `auth.users(id)`, UK in v1 |
| `membership_role` | text | NOT NULL; admin or member |
| `status` | text | NOT NULL, default active; active or deactivated |
| `role_id` | uuid | Nullable FK to `organization_roles(id)` |
| `effective_permissions` | text[] | NOT NULL, default empty array; trigger-maintained cache |
| `invited_by` | uuid | Nullable reference to inviter identity |
| `created_at`, `updated_at` | timestamptz | Membership timestamps |

Constraints:

- PK `(account_id, user_id)`.
- UK `(user_id)` enforces one membership per user in v1.
- Admin requires `role_id IS NULL`.
- Member requires `role_id IS NOT NULL`.
- A custom role must belong to the membership's organization; a global
  preset may also be assigned. A simple FK on `role_id` does not enforce
  this scope rule, so it needs separate database validation.
- Last-active-Admin protection needs transaction-safe enforcement, not
  just a UI check.

### 4.5 Permission Registry: `permissions`

| Column | Type | Constraint / purpose |
| --- | --- | --- |
| `key` | text | PK; example: contacts.delete |
| `module` | text | NOT NULL |
| `action` | text | NOT NULL |
| `name` | text | NOT NULL and non-empty after trimming |
| `description` | text | NOT NULL and non-empty after trimming |
| `delegable` | boolean | NOT NULL |
| `platform_only` | boolean | NOT NULL, default false |

Organization roles and member overrides must never confer platform-only
permissions. Permission keys reference this registry rather than an enum.

### 4.6 Roles: `organization_roles`

| Column | Type | Constraint / purpose |
| --- | --- | --- |
| `id` | uuid | PK |
| `account_id` | uuid | Nullable FK to `accounts(id)`; NULL means preset |
| `name` | text | NOT NULL |
| `description` | text | Role description |
| `created_by` | uuid | Nullable creator identity |
| `created_at`, `updated_at` | timestamptz | Role timestamps |

Indexes and rules:

- Unique index on `(account_id, lower(name))` for organization role names.
- Partial unique index on `lower(name)` WHERE `account_id IS NULL` for
  preset names.
- Preset definitions and their permission rows are immutable to normal
  application operations.
- Role deletion is refused while a membership or retained invitation
  references it.
- Initial presets: Support Agent, Sales Manager, Marketing Manager, Viewer.
- Migrated roles are organization-scoped copies of existing access sets,
  not replacements with potentially different preset permissions.

### 4.7 Role Permissions: `role_permissions`

| Column | Type | Constraint / purpose |
| --- | --- | --- |
| `role_id` | uuid | PK part, FK to `organization_roles(id)` |
| `permission_key` | text | PK part, FK to `permissions(key)` |

PK `(role_id, permission_key)` prevents duplicate assignments.
Changes recompute affected members' cached permissions in the same transaction.

### 4.8 Member Overrides: `member_permission_overrides`

| Column | Type | Constraint / purpose |
| --- | --- | --- |
| `account_id` | uuid | PK part |
| `user_id` | uuid | PK part |
| `permission_key` | text | PK part, FK to `permissions(key)` |
| `effect` | text | NOT NULL; grant or deny |

- PK `(account_id, user_id, permission_key)`.
- Composite FK `(account_id, user_id)` to `account_members`.
- A deny takes precedence over a role permission or grant.
- Effective permissions are recomputed immediately after changes.

### 4.9 Member Line Access: `member_line_grants`

| Column | Type | Constraint / purpose |
| --- | --- | --- |
| `account_id` | uuid | PK part |
| `user_id` | uuid | PK part |
| `whatsapp_config_id` | uuid | PK part |

- PK `(account_id, user_id, whatsapp_config_id)`.
- Composite FK `(account_id, user_id)` to `account_members`.
- Composite FK `(account_id, whatsapp_config_id)` to
  `whatsapp_config(account_id, id)`.
- These FKs prevent granting a line from a different organization.
- A line grant does not grant inbox permissions by itself.

### 4.10 Invitations: `account_invitations`

Keep the existing columns, including `token_hash`, `role`,
`created_by_user_id`, `expires_at`, `accepted_at`, and `accepted_by_user_id`.

Add:

| Column / constraint | Definition |
| --- | --- |
| `role_id` | Nullable uuid FK to `organization_roles(id)` |
| Composite unique key | `(account_id, id)` |

- Keep the legacy role field until lockdown.
- Validate that any selected custom role belongs to the invitation's
  organization; presets remain globally assignable.
- Define how an invitation represents Admin versus Member after the
  legacy role field is retired. `role_id` alone is not sufficient to
  distinguish all invitation lifecycle states.

### 4.11 Invitation Line Access: `invitation_line_grants`

| Column | Type | Constraint / purpose |
| --- | --- | --- |
| `account_id` | uuid | NOT NULL; organization boundary |
| `invitation_id` | uuid | PK part |
| `whatsapp_config_id` | uuid | PK part |

- PK `(invitation_id, whatsapp_config_id)`.
- Composite FK `(account_id, invitation_id)` to
  `account_invitations(account_id, id)`.
- Composite FK `(account_id, whatsapp_config_id)` to
  `whatsapp_config(account_id, id)`.
- Redemption applies these rows as member line grants atomically with
  membership creation and audit logging.

### 4.12 WhatsApp Lines: `whatsapp_config`

- Keep existing rows and columns.
- Add UK `(account_id, id)` for tenant-safe composite references.
- Admins access their organization's lines without explicit grant rows.
- Members receive no automatic access to newly added lines.

### 4.13 Conversations and Messages

```text
accounts.id
    |
    +-- conversations.account_id
            |
            +-- whatsapp_config_id --> whatsapp_config.id
            |
            +-- messages.conversation_id
                    |
                    +-- message_reactions.message_id
```

- Conversation authorization checks both the relevant inbox permission
  and line access.
- Message authorization resolves the conversation and checks its
  organization and line.
- Reaction authorization follows its message to the conversation.
- A NULL-line conversation is available only to an active Org Admin.
- A Member with line access but without `inbox.send` cannot send messages.
- Contacts and broadcasts remain organization-wide in v1, governed by
  their module permissions rather than member line grants.

### 4.14 API Keys: `api_keys`

No schema change is planned.

- Existing `account_id` identifies the owning organization.
- `created_by` remains audit-only; creator removal does not revoke the key.
- Existing scopes determine API capabilities.
- Creating and revoking keys requires `api_keys.manage`.
- Key authentication rejects suspended organizations.

### 4.15 Audit History: `audit_log`

| Column | Type | Constraint / purpose |
| --- | --- | --- |
| `id` | uuid | PK |
| `account_id` | uuid | Nullable FK to `accounts(id)` |
| `actor_id` | uuid | Nullable actor identity |
| `actor_kind` | text | member, platform_owner, or system |
| `action` | text | NOT NULL |
| `resource` | text | Resource or read-model identifier |
| `row_count` | integer | Nullable; returned-row count for audited reads |
| `details` | jsonb | NOT NULL, default empty object; sanitized metadata |
| `created_at` | timestamptz | NOT NULL, default current timestamp |

- Append-only; ordinary users cannot insert, update, or delete rows.
- Trusted SECURITY DEFINER operations write events.
- Platform read events identify the owner, organization scope, resource,
  RPC name, and returned-row count.
- Platform-wide events may have NULL `account_id`; their scope must be
  explicit in the event metadata.
- Never record passwords, invitation tokens, API keys, or WhatsApp tokens.
- Choose actor and organization deletion behavior to preserve audit history.

## 5. Authorization Helpers

| Helper | Responsibility |
| --- | --- |
| `is_platform_owner()` | Matches the authenticated identity to the singleton owner |
| `is_active_member(account_id)` | Requires active membership and active organization |
| `has_permission(account_id, key)` | Checks a registered non-platform permission for active Admins or the Member's effective set |
| `can_access_line(account_id, line_id)` | Requires active membership and organization; grants Admins own-organization lines including NULL, Members explicitly granted lines |
| Recompute trigger | Maintains effective permissions after relevant role, registry, override, or membership changes |

`is_platform_owner()` does not depend on organization status: the owner
must still be able to inspect and reactivate suspended organizations via RPCs.
Line-access checks must validate the supplied line's organization, even for Admins.

```text
Member effective permissions =
    (role permissions UNION grant overrides)
    MINUS deny overrides
    EXCLUDING platform-only permissions

Conversation/message access =
    active organization
    AND active membership
    AND required inbox permission
    AND allowed line
```

No organization membership is implied by being Platform Owner. Keep the
Platform Owner separate from ordinary organization memberships to preserve
the RPC-only tenant-access model.

## 6. Access Map

| Actor | Tenant reads | Tenant writes | WhatsApp line scope |
| --- | --- | --- | --- |
| Platform Owner | Audited RPCs only, including suspended organizations | None | RPC-authorized read scope only |
| Active Org Admin | Own active organization | Own organization, subject to operation rules | All own-organization lines and NULL-line rows |
| Active Member | Required permission in own active organization | Required permission and operation checks | Explicit grants for conversation/message access |
| Deactivated Member | None | None | None |
| Member of suspended organization | None | None | None |
| Trusted background process | Explicitly scoped privileged queries | Explicitly scoped privileged operations | Must validate account and line in code |

Direct writes to memberships, roles, grants, overrides, and owner assignment
remain RPC-controlled. Org Admin access does not bypass those governance rules.

## 7. Suggested Indexes

In addition to PK and unique indexes:

| Table | Index | Purpose |
| --- | --- | --- |
| `account_members` | `(role_id)` | Find memberships affected by role changes |
| `account_members` | `(account_id, membership_role, status)` | Active Admin lookup and member lists |
| `role_permissions` | `(permission_key, role_id)` | Find roles affected by registry changes |
| `member_permission_overrides` | `(permission_key)` | Recompute after permission metadata changes |
| `member_line_grants` | `(account_id, whatsapp_config_id)` | Line-based grant administration |
| `invitation_line_grants` | `(account_id, whatsapp_config_id)` | Line-based invitation administration |
| `audit_log` | `(account_id, created_at DESC)` | Organization audit history |
| `audit_log` | `(actor_id, created_at DESC)` | Actor activity history |

These are design recommendations, not applied indexes.

## 8. Migration Map

| Proposed migration | Responsibility |
| --- | --- |
| `060` | Platform Owner singleton and owner helper |
| `061` | Organization status, WhatsApp composite unique key, audit log |
| `062` | Registry, roles, role permissions, presets and immutability |
| `063` | Memberships, overrides, grants, invitation changes and member helpers |
| `064` | Gated, idempotent backfill preserving existing effective access except approved changes |
| `065` | Temporary compatibility shim for legacy membership checks |
| `066` | Audited management and platform-read RPCs |
| `067` to `072` | RLS rewrite by resource group |
| `073` | Lockdown and retirement of legacy fields after a soak period |

These numbers reflect the implementation plan; verify availability before
creating actual migration files.

Schema changes remain authored in `supabase/migrations/*.sql`. After applying
approved migrations to the intended development or staging database,
regenerate the Drizzle schema with `npm run db:pull`. Do not use Drizzle
push or migrate against production.

## 9. Details to Resolve Before Implementation

- Define ON DELETE behavior for every FK, preserving audit and invitation
  history and refusing role deletion while referenced.
- Enforce preset-or-same-organization role assignments for memberships
  and invitations.
- Specify the invitation's Admin/Member discriminator after legacy role
  removal.
- Make pending-user profiles possible without creating an organization.
- Protect effective-permission caches and all membership mutations from
  direct client writes.
- Make last-active-Admin checks safe under concurrent demotions or
  deactivations.
- Revalidate invitation grants on redemption if the role or inviter's
  authority changed after issuance.
- Verify that every conversation/message operation checks the action
  permission as well as the line grant.
- Keep live owner assignment, production data moves, and migration
  application behind the implementation plan's approval gates.
