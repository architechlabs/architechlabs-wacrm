# Centralized CRM permission system: Platform Owner, Organizations, Org Admins and Members

Replace the fixed owner/admin/agent/viewer enum with a single Platform Owner (at most one), per-organization Org Admins, and Members whose access comes from a permission registry, custom roles, per-member overrides and per-WhatsApp-line grants. Enforce it in Supabase RLS and backend checks, and migrate without breaking existing users, organizations, invitations or WhatsApp integrations.

> **Status: v2. Decisions recorded, design approved, not implemented.** No code or database changes have been made. Phase 0 (live verification of the Architech Labs owner) and the open items in section 9 must be resolved before Phase 2 (database changes). Findings in section 1 come from a read-only repository audit. The live database could not be queried during this revision, so live counts from v1 are marked for re-check.
>
> **Superseded by `rbac-implementation-plan.md` where they differ.** The RBAC plan is authoritative. Notably, Platform Owner tenant reads are RPC-only with no RLS SELECT (this document's sections 2.1, 3.4 and 5.5 describe the older RLS-read design), and `has_permission` includes the Org Admin rule.

### Revision history

| Version | Change |
|---|---|
| v1 | Super Admin / Admin / User model, templates, roles stored on `profiles`. |
| v2 | Renamed to Platform Owner / Organization / Org Admin / Member / Custom Role. Platform Owner unassigned until decided. Platform Owner reads tenant data via RLS (no writes), audited. Per-WhatsApp-line access for conversations and messages. Organization-owned API keys. Migration backfill rewritten so existing permission sets are preserved exactly. |

---

## 1. Current state and problems

### Today's model

```mermaid
flowchart TD
    AU["auth.users"] -->|"1:1 trigger handle_new_user"| P["profiles<br/>account_id + account_role"]
    P -->|"N:1"| A["accounts<br/>(the Organization)"]
    A --- INV["account_invitations"]
    A --- WA["whatsapp_config<br/>many lines per account (047)"]
    A --- KEYS["api_keys<br/>scopes only"]
    P -. "role enum" .-> R{{"owner / admin / agent / viewer"}}
    R --> RLS["is_account_member(account_id, min_role)<br/>used by ~60 RLS policies"]
    R --> API["requireRole(min) in API routes"]
    R --> UI["useAuth / useCan predicates"]
    WA -. "whatsapp_config_id" .-> CONV["conversations, contacts, broadcasts"]
```

### Problems

| # | Problem | Evidence |
|---|---|---|
| 1 | **No Platform Owner.** Nothing sits above organization owners. Every signup becomes an `owner` of its own account (Adarsh, Pratyaksh). | `handle_new_user` in live DB; no platform-level identity anywhere in the repo |
| 2 | **Role is a single ordinal rank.** It cannot express "can send messages but not delete contacts". | `roleRank` in `roles.ts`, CASE in `is_account_member` |
| 3 | **Three permission copies drift.** The same rules live in SQL, `roles.ts` and component gates. | `017_account_sharing.sql`, `use-auth.tsx`, `use-can.ts` |
| 4 | **Open self-signup creates orphan tenants.** Adarsh and Pratyaksh cannot see the shared inbox. Pratyaksh's account holds 1 flow and 1 pipeline, so `redeem_invitation` refuses him (409). | v1 live-DB audit, `019_invitation_rpcs.sql` |
| 5 | **Role and membership are stored on `profiles`.** This forces one account per user and blocks any platform-level identity from acting across organizations. | `profiles.account_id`, unique index on `accounts.owner_user_id` |
| 6 | **Admin power is too broad.** Admins can invite, remove, change roles and edit WhatsApp numbers. All members see all 8 numbers. | v1 live-DB audit, `whatsapp_config` policies (re-check) |
| 7 | **No deactivate.** The only option is remove, and the removed user gets a fresh personal account. | `remove_account_member` |
| 8 | **No audit trail** for role, invite or permission changes. | No such table |
| 9 | **Legacy leftovers.** `profiles.role` is unused. `canDeleteAccount` is unused. | Repo grep |
| 10 | **Frontend gating is cosmetic.** `middleware.ts` only checks login. Real enforcement is RLS plus some `requireRole` calls. | `src/middleware.ts` |
| 11 | **WhatsApp lines are not access-scoped.** Migration 047 added many lines per account, but RLS on conversations, messages, contacts and broadcasts only checks account membership. The inbox line filter is an optional RPC argument. | `047_multi_whatsapp_numbers.sql`, `043_inbox_conversation_page_rpc.sql` |
| 12 | **API keys sit outside the role model.** Key management is gated by the admin ordinal rank, not a named permission. `created_by` is audit-only. Keys authenticate with the service-role client, which bypasses RLS. | `026_api_keys.sql`, `src/lib/api-keys/scopes.ts` |
| 13 | **Organizations have no lifecycle state.** `accounts` has no `status`, so an organization cannot be suspended. | `017_account_sharing.sql` |

---

## 2. Proposed architecture

### 2.1 Hierarchy

```mermaid
flowchart TB
    PO["PLATFORM OWNER<br/>one identity, may be unassigned"]

    subgraph O1["Organization: Architech Labs"]
        direction TB
        AD1["Org Admin"]
        M1["Members"]
        RL1["Custom roles and overrides"]
        AD1 --> M1
        M1 --- RL1
    end

    subgraph O2["Organization: Client B (future)"]
        direction TB
        AD2["Org Admin"]
        M2["Members"]
        AD2 --> M2
    end

    PO ==>|"reads all, suspends, appoints Org Admins"| AD1
    PO ==>|"reads all, suspends, appoints Org Admins"| AD2

    classDef platform fill:#7c2d12,stroke:#fb923c,color:#fff,stroke-width:2px
    classDef admin fill:#1e3a8a,stroke:#60a5fa,color:#fff
    classDef member fill:#14532d,stroke:#4ade80,color:#fff
    class PO platform
    class AD1,AD2 admin
    class M1,M2,RL1 member
```

**Rules**

- **Platform Owner.** At most one at any time, enforced by the schema. It may be unassigned. It is set only by a service-role-run, audited RPC, with no UI self-assignment path. Until assigned, the platform console is disabled and no one holds platform authority. The Platform Owner is not an organization member.
- **Platform Owner data access.** The Platform Owner can read tenant data in all organizations through RLS SELECT policies. It cannot write tenant data, and it cannot grant permissions or line access inside any organization. Every owner read is audited (section 5.5).
- **Org Admin.** Scoped to the organizations where they hold an active `admin` membership. No access to other organizations without a membership there.
- **Member.** Holds only the permissions from their custom role plus overrides, and only the WhatsApp lines they are granted.
- **Nobody promotes themselves.** Role, membership, override and grant changes go through audited RPCs. Direct writes to those tables are denied by RLS.

**Interim governance (until a Platform Owner is assigned)**

- Architech Labs keeps its organization owner flag on `aradhya.singh@architechlabs.in`, per product decision. This must be checked against `accounts.owner_user_id` in Phase 0 (section 7.2).
- roby keeps his existing Org Admin membership in Architech Labs. He is not the Platform Owner.
- Existing Org Admin rights stay as they are today. The admin-to-admin restriction (an Org Admin cannot change or demote another Org Admin) starts only once a Platform Owner exists (open item 5).
- Because no Platform Owner exists, no Org Admin appointments can be made through the new model. Org Admin membership changes follow today's rules.

### 2.2 Role summary

| Capability | Platform Owner | Org Admin | Member |
|---|---|---|---|
| How many | **At most 1 (DB-enforced), may be unassigned** | Many, per organization | Many, per organization |
| Cross-organization access | Reads all organizations via RLS, writes none | Own organizations only | Own organization only |
| Create, suspend, activate organizations | Yes | No | No |
| Appoint or change Org Admins | Yes, once assigned | No (see interim rules) | No |
| Invite, activate, deactivate Members | No | Yes | Only if granted `members.invite` / `members.deactivate` |
| Create and edit custom roles, set overrides | No | Yes, within own ceiling | Only if granted `members.permissions` |
| WhatsApp conversations and messages | Read via RLS, no writes | All lines, plus rows with no line | Only granted lines |
| Contacts, broadcasts, templates, WhatsApp numbers | Read via RLS, no writes | Yes | Per permission |
| Manage API keys | No | Yes | Only if granted `api_keys.manage` |
| Global settings, permission registry | **Yes (exclusive)** | No | No |
| Audit log | Platform-wide | Own organization | No |

---

## 3. Database design

### 3.1 ER diagram

```mermaid
erDiagram
    AUTH_USERS ||--|| PROFILES : "has"
    AUTH_USERS ||--o| PLATFORM_OWNER : "is (max 1 row)"
    ACCOUNTS ||--o{ ACCOUNT_MEMBERS : "has"
    AUTH_USERS ||--o{ ACCOUNT_MEMBERS : "belongs"
    ACCOUNTS ||--o{ ORGANIZATION_ROLES : "owns custom roles"
    ORGANIZATION_ROLES ||--o{ ROLE_PERMISSIONS : "contains"
    PERMISSIONS ||--o{ ROLE_PERMISSIONS : "in"
    ORGANIZATION_ROLES ||--o{ ACCOUNT_MEMBERS : "assigned to"
    ACCOUNT_MEMBERS ||--o{ MEMBER_PERMISSION_OVERRIDES : "has"
    PERMISSIONS ||--o{ MEMBER_PERMISSION_OVERRIDES : "grant or deny"
    ACCOUNT_MEMBERS ||--o{ MEMBER_LINE_GRANTS : "has"
    WHATSAPP_CONFIG ||--o{ MEMBER_LINE_GRANTS : "grants access to"
    ACCOUNTS ||--o{ WHATSAPP_CONFIG : "has lines"
    ACCOUNTS ||--o{ ACCOUNT_INVITATIONS : "issues"
    ACCOUNT_INVITATIONS ||--o{ INVITATION_LINE_GRANTS : "carries"
    ACCOUNTS ||--o{ API_KEYS : "owns"
    ACCOUNTS ||--o{ AUDIT_LOG : "scoped to"

    PLATFORM_OWNER {
        boolean singleton PK "CHECK singleton = true"
        uuid user_id UK
    }
    ACCOUNTS {
        uuid id PK
        text name
        text status "active | suspended"
        uuid owner_user_id "org owner flag (interim)"
    }
    ACCOUNT_MEMBERS {
        uuid account_id PK
        uuid user_id PK
        text role "admin | member"
        text status "active | deactivated"
        uuid role_id FK "null for admins"
        uuid invited_by
    }
    PERMISSIONS {
        text key PK "contacts.delete"
        text module
        text action
        text name
        text description
        boolean delegable
        boolean platform_only
    }
    ORGANIZATION_ROLES {
        uuid id PK
        uuid account_id "null = preset"
        text name
        text description
        uuid created_by
    }
    ROLE_PERMISSIONS {
        uuid role_id PK
        text permission_key PK
    }
    MEMBER_PERMISSION_OVERRIDES {
        uuid account_id PK
        uuid user_id PK
        text permission_key PK
        text effect "grant | deny"
    }
    MEMBER_LINE_GRANTS {
        uuid account_id PK
        uuid user_id PK
        uuid whatsapp_config_id PK
    }
    ACCOUNT_INVITATIONS {
        uuid id PK
        uuid account_id
        text token_hash
        uuid role_id
        timestamptz expires_at
    }
    INVITATION_LINE_GRANTS {
        uuid invitation_id PK
        uuid whatsapp_config_id PK
    }
    API_KEYS {
        uuid id PK
        uuid account_id
        uuid created_by "audit only"
        text_array scopes
    }
    AUDIT_LOG {
        uuid id PK
        uuid actor_id
        text actor_kind "member | platform_owner | system"
        text action
        jsonb details
    }
```

### 3.2 Tables

| Table | Status | Purpose |
|---|---|---|
| `accounts` | Kept. Adds `status` (`active`, `suspended`), default `active`. Shown as **Organization** in the UI. | Tenant root. |
| `profiles` | Kept. `account_id` / `account_role` stay in sync until Phase 6. | Name, email, avatar, active organization pointer. |
| `account_members` | **New.** Source of truth for membership. | One row per (organization, user). Role `admin` or `member`, status, `role_id` (members only), `invited_by`. |
| `platform_owner` | **New.** Singleton. Empty at migration. | The one Platform Owner, if assigned. |
| `permissions` | **New.** Registry. | Key, module, action, name, description, delegable, platform_only. |
| `organization_roles` | **New.** Replaces v1 "templates". | `account_id` NULL for presets (read-only). Custom roles belong to one organization. |
| `role_permissions` | **New.** | Permissions contained in a role. |
| `member_permission_overrides` | **New.** | Per-member grant or deny for one permission. |
| `member_line_grants` | **New.** | Per-member access to one WhatsApp line. |
| `account_invitations` | Kept. Adds `role_id`. Pending invitations keep working. | Invitation link and history. |
| `invitation_line_grants` | **New.** | Line grants an invitation will create on redemption. |
| `whatsapp_config` | Kept, unchanged. Gets a unique `(account_id, id)` so grant foreign keys can require the same organization. | WhatsApp lines (migration 047). |
| `conversations`, `messages` | Kept. Policies change to `can_access_line`. | Chats, filtered per line. |
| `contacts`, `broadcasts`, `message_templates`, settings tables | Kept. Policies use `can_read_org` / `has_permission`. Org-wide in v1 (section 4.4). | Shared CRM data. |
| `api_keys` | Kept. Management gated by `api_keys.manage`. `created_by` is audit only. | Organization-owned public API keys. |
| `audit_log` | **New.** Append-only, no update or delete policies. | Membership, role, grant, key and platform-owner activity. |

### 3.3 Schema decisions

- **Single Platform Owner.** `platform_owner(singleton boolean primary key default true check (singleton), user_id uuid unique not null references auth.users)`. The primary key and check make a second row impossible. Table is empty at migration. Assignment is by `assign_platform_owner(user_id)` and transfer by `transfer_platform_owner(new_user_id)`, both run by `service_role` and audited. No RLS write policy.
- **`account_members` is the source of truth.** `profiles` keeps name, email and avatar. Start with one membership per user, matching today's behaviour, then relax it. A membership change re-points `profiles.account_id` for the active organization until Phase 6.
- **Two membership roles.** `admin` (Org Admin) and `member`. Org Admin is a membership role, not a preset. Admins have full organization access, subject to the interim rules.
- **Suspension blocks access.** When `accounts.status = 'suspended'`, `has_permission`, `can_read_org` and `can_access_line` return false for its members. The Platform Owner can still read and reactivate.
- **Custom roles.** Organization-scoped. A role in use cannot be deleted until its members are reassigned. Presets are read-only and can be copied into a custom role.
- **Permission registry is data.** Each row must have a non-empty `name` and `description`, enforced by `NOT NULL` and a `CHECK` on the trimmed value, plus a test. Adding a module means inserting rows, with no enum migration.
- **Effective permissions.** `effective = role permissions + grant overrides - deny overrides`, capped by delegation rules (section 5.2). `account_members.effective_permissions text[]` is a cache, recomputed by trigger when the role, its permissions, overrides or membership change. RLS reads the database directly, so changes apply on the next query. JWT claims are not used, because they go stale.
- **Line grants.** `member_line_grants(account_id, user_id, whatsapp_config_id)` with composite foreign keys to `account_members` and to `whatsapp_config(account_id, id)`, so a grant cannot cross organizations.
- **`status = deactivated`** blocks all access immediately. Data and history are preserved. This replaces "remove and create a personal account".
- **`audit_log`** is append-only. Every row records actor, actor kind, organization, action, and before/after details.
- **Signup control.** Self-signup creates no organization and no membership. The user is pending with no access until invited (open item 6).
- **API keys.** Keys stay organization-owned. Removing or demoting `created_by` does not revoke them. Creating and revoking keys requires `api_keys.manage`. A key's capabilities remain its `scopes[]` only.

### 3.4 Core functions (SECURITY DEFINER, `search_path = public`)

```text
is_platform_owner()                              -> auth.uid() = platform_owner.user_id
has_permission(account_id, key)                  -> active member of account_id, account active,
                                                    key in effective_permissions
                                                    (never true for the Platform Owner by itself)
can_read_org(account_id, key)                    -> is_platform_owner()
                                                    OR has_permission(account_id, key)
can_access_line(account_id, whatsapp_config_id)  -> active Org Admin of account_id
                                                    OR active member with a grant for that line
                                                    (NULL line -> Org Admin only)
can_delegate(account_id, target_user, key)       -> see section 5.2
```

Policies call these as `(select ...)` so Postgres evaluates them once per statement, not once per row.

- **SELECT policies on tenant tables** use `can_read_org(account_id, '<module>.view')`. This is the only place the Platform Owner is admitted.
- **INSERT / UPDATE / DELETE policies** use `has_permission(...)` or `can_access_line(...)`. The Platform Owner never passes these.
- **Conversations and messages** use `can_access_line(account_id, whatsapp_config_id)` for SELECT and writes.

---

## 4. Permission model

### 4.1 Registry mapped to the real modules in this CRM

The spec lists examples such as Leads and Tasks. This app has no such modules, so the registry maps to what exists. New modules are added later as rows.

| Module | Actions | Backs these tables and routes |
|---|---|---|
| `dashboard` | view | dashboard queries |
| `inbox` | view, send, assign, manage | conversations, messages, `/api/whatsapp/send` |
| `contacts` | view, create, edit, delete, import, export | contacts, tags, notes |
| `deals` (pipelines) | view, create, edit, delete | pipelines, deals |
| `campaigns` (broadcasts) | view, create, edit, delete, send | broadcasts, `/api/whatsapp/broadcast` |
| `automations` | view, create, edit, delete | automations, flows |
| `templates` | view, create, edit, delete, submit | message_templates |
| `ai` | view, configure | ai_configs, knowledge |
| `whatsapp` | view, manage | WhatsApp numbers (org-wide). Conversation access is controlled separately by line grants (4.4). |
| `reports` | view, export | dashboard analytics |
| `settings` | view, manage | account settings, custom fields, organization audit log |
| `api_keys` | manage | API key creation and revocation. Key scopes are separate. |
| `members` | view, invite, edit, deactivate, permissions | account_members, invitations, custom roles, overrides |
| `platform` (platform_only) | organizations, org_admins, global_settings, registry, audit | Platform console only. Never held by org roles. |

Keys look like `contacts.delete`. Every row has a name and description:

```text
contacts.delete
  Name:        Delete Contacts
  Description: Allows the member to permanently delete contacts
               from the organization's CRM.
  Module:      Contacts
  Action:      Delete
```

Permissions flagged `platform_only` can never be held by an Org Admin or Member. Permissions flagged `delegable = false` can be held but never granted to another member by delegation.

### 4.2 Roles: presets and migrated roles

**Presets** (`organization_roles.account_id IS NULL`, read-only, can be copied into a custom role):

| Preset | Permissions |
|---|---|
| **Support Agent** | dashboard.view, inbox.view, inbox.send, inbox.assign, contacts.view, contacts.edit |
| **Sales Manager** | contacts.* and deals.*, inbox.view, inbox.send, campaigns.view |
| **Marketing Manager** | campaigns.*, templates.*, contacts.view, contacts.import, reports.view, reports.export |
| **Viewer** | `*.view` only |
| **Custom** | Empty, built checkbox by checkbox |

Presets apply to new roles only.

**Migrated roles** (existing data): each old template in use is copied verbatim into `organization_roles` as an organization-scoped role with the same permission set, named for example "Agent (migrated)", "Viewer (migrated)", "Sales (migrated)", "Marketing (migrated)" and "Support (migrated)".

Existing templates are **not** remapped onto presets. The sets differ. The old Agent template includes deal and template access that Support Agent does not, so a remap would silently remove access. An Org Admin can later edit or rename a migrated role as a deliberate change.

### 4.3 Role vs permission matrix (default)

| Permission area | Platform Owner | Org Admin | Member (Support Agent) | Member (Viewer) |
|---|---|---|---|---|
| Organizations: create, suspend, activate | **Yes** | No | No | No |
| Read tenant data (all organizations) | Yes, via RLS | Own organizations | Per permission | Per permission |
| Write tenant data | **No** | Yes | Per permission | No |
| WhatsApp conversations and messages | Read via RLS, no writes | All lines and rows with no line | Granted lines only | Granted lines, view only |
| Contacts, broadcasts, templates | Read via RLS, no writes | Yes | Per permission | View only |
| WhatsApp numbers manage | No | Yes | Only if granted `whatsapp.manage` | No |
| Members invite / deactivate | No | Yes | Only if granted | No |
| Custom roles and overrides | No | Yes, within own ceiling | Only if granted `members.permissions` | No |
| API keys | No | Yes | Only if granted `api_keys.manage` | No |
| Appoint or change Org Admins | Yes, once assigned | No | No | No |
| Global settings and permission registry | **Yes (exclusive)** | No | No | No |
| Audit log | Platform-wide | Own organization | No | No |

### 4.4 WhatsApp line access (new in v2)

Migration 047 gave each organization many WhatsApp lines. In v1, conversations and messages are restricted per line.

- A conversation and its messages are visible only to an active Org Admin, or to an active Member holding a grant for that conversation's `whatsapp_config_id`.
- Conversations with `whatsapp_config_id IS NULL` are visible to Org Admins only.
- Enforced by RLS through `can_access_line()`. The inbox RPCs `get_inbox_conversations_page`, `get_inbox_company_options` and `filter_contacts_by_tags` are `SECURITY INVOKER`, so they inherit this. Their `p_whatsapp_config_id` argument remains a UI filter and is no longer a security control.
- Backfill: every existing member is granted every existing line, so nobody loses access at cutover.
- New members start with no grants. Invitations can carry line grants through `invitation_line_grants`.
- A line added after cutover is visible only to Org Admins until granted (proposed, open item 9).
- Service-role paths (WhatsApp webhook, broadcast queue worker, automations, flows, AI) bypass RLS. They must keep scoping by account and line in code. The webhook and worker logic itself is not changed.
- Realtime subscriptions on `conversations` and `messages` must be verified to respect RLS in Phase 2.

**Known gap.** A line-restricted member can see a contact (name, phone, tags) whose chat is on a line they cannot access, but cannot see that chat or its messages. Contacts with no line are also org-wide. This differs from the rule above for unassigned rows (open item 8).

---

## 5. Authorization and security strategy

### 5.1 Enforcement layers

```mermaid
flowchart LR
    UI["Frontend<br/>hide/disable UI only<br/>usePermission('contacts.edit')"] --> API["API routes<br/>requirePermission('contacts.edit')<br/>401 / 403"]
    API --> RLS["Supabase RLS<br/>has_permission / can_read_org / can_access_line<br/>FINAL AUTHORITY"]
    RLS --> DATA[(Data)]
    UI -. never trusted .-> RLS
    SVC["Service-role paths<br/>webhooks, workers, cron<br/>explicit account and line scope in code"] --> DATA
```

- **RLS is the final authority.** Every tenant policy calls one of the helpers in section 3.4. For example, `contacts_update` requires `has_permission(account_id, 'contacts.edit')`.
- **Backend** uses `requirePermission(key)` in `src/lib/auth/permissions.ts`, replacing `requireRole(min)`. It returns 401 for no session, 403 for a missing permission, and 403 with a clear message for deactivated or suspended organizations.
- **Frontend** uses `usePermission(key)` and `<Can permission="...">`, replacing `useCan` and the `canX` predicates. These only shape the UI. A 403 from the server triggers a refetch of effective permissions.
- **Immediate effect.** The next RLS query reads current data. The UI refreshes effective permissions through a Realtime subscription on the user's `account_members` row, with a refetch on 403 as a backstop.

### 5.2 Delegation rules (what an Org Admin or authorized Member may grant)

```mermaid
flowchart TD
    S(["Actor sets permission P or line L on target T"]) --> A{"Actor is Platform Owner?"}
    A -->|yes| X1(["Deny: no membership, no grants"])
    A -->|no| B{"Actor is active Org Admin of the same org,<br/>or Member with members.permissions?"}
    B -->|no| X2(["Deny 403"])
    B -->|yes| C{"Target allowed under interim governance (section 2.1)?"}
    C -->|no| X2
    C -->|yes| D{"P is platform_only or delegable = false?"}
    D -->|yes| X2
    D -->|no| E{"Actor holds P (or line L) itself?"}
    E -->|no| X2
    E -->|yes| OK(["Allow and write audit_log"])
```

- **Ceiling.** The actor's own effective permissions and line access. You cannot grant what you do not hold.
- **Platform Owner.** Grants nothing inside an organization. Appointing Org Admins is a separate audited RPC, not delegation.
- **Self-edit is blocked.** Nobody edits their own role, overrides, line grants or status.
- **Org Admin changes.** Governed by the interim rules in section 2.1 until open item 5 is decided.
- **Writes go through RPCs.** `set_member_role`, `set_member_override`, `set_member_line_grants`, `set_member_status`, `invite_member`, `save_custom_role`, `assign_platform_owner`, `transfer_platform_owner`. Direct writes are denied by RLS. Each RPC validates these rules and writes `audit_log`.

### 5.3 Invitation flow

```mermaid
sequenceDiagram
    participant AD as Org Admin / Member with members.invite
    participant API as /api/account/invitations
    participant DB as Supabase (RPCs + RLS)
    participant NU as New user
    AD->>API: POST role_id, line grants
    API->>DB: invite_member() checks members.invite and ceiling for permissions AND lines
    DB-->>API: token (hash stored only)
    API-->>AD: one-time invite URL
    AD-->>NU: shares link
    NU->>DB: sign in/up, redeem_invitation(token_hash)
    DB->>DB: create account_members(active, role_id), role copy, line grants
    DB->>DB: write audit_log
    DB-->>NU: access immediately
```

- Redeeming adds a membership. It does not move a profile or delete an old account. This removes the Pratyaksh-style 409 blocker.
- Existing pending invitations are mapped in Phase 2: `admin` to Org Admin, `agent` to the migrated Agent role, `viewer` to the migrated Viewer role, each with line grants for all existing lines. Accepted invitations stay as history.

### 5.4 Per-request permission check

```mermaid
sequenceDiagram
    participant B as Browser
    participant M as middleware.ts (login only)
    participant R as API route
    participant P as Postgres + RLS
    B->>M: request + session cookie
    M->>R: authenticated
    R->>R: requirePermission('contacts.create')
    R->>P: query as the user (JWT)
    P->>P: RLS: has_permission(account_id, 'contacts.create')
    alt allowed
        P-->>R: rows
        R-->>B: 200
    else denied
        P-->>R: 0 rows / policy error
        R-->>B: 403
    end
```

### 5.5 Platform Owner access and audit

- **Reads.** The Platform Owner has SELECT on tenant tables through `can_read_org`, so the console can show all organizations.
- **Writes.** The Platform Owner has no INSERT, UPDATE or DELETE on tenant data. Tests assert this for every tenant table.
- **Audit (decided: log all owner reads).** Each owner read is recorded in `audit_log` with actor, organization, table, route or RPC name, and timestamp. Row-level logging of every row is too costly, so the proposed design records one audit row per statement, per organization, per table. Row counts are not recorded. The audit write is done by a function in the SELECT policy, cached once per statement. **Caveat:** a side-effecting function in a read policy is unusual. Phase 2 must confirm with `EXPLAIN` that it runs once per statement. If it does not, the fallback is to deny direct owner table reads and serve owner reads only through audited RPCs (open item 4).
- **Console.** The platform console reads through audited API routes and RPCs, not direct table access from the browser.

### 5.6 Other hardening

- Revoke `UPDATE` on `account_members` and on `profiles.account_*` from `authenticated`.
- `platform_owner` is readable only by the Platform Owner and by `is_platform_owner()`.
- Each organization keeps at least one active Org Admin. Enforced in the RPC and by a constraint trigger, so no path can deactivate or demote the last one.
- Rate limit all permission RPC routes with the existing `RATE_LIMITS.adminAction`.
- **API keys.** The app layer enforces scope and takes `account_id` from the key row. Keys are not line-scoped in v1. A key survives removal of its creator, and an Org Admin or `api_keys.manage` holder can revoke it.
- **Service-role inventory.** Phase 2 lists every service-role path (webhooks, workers, cron, flows, automations, AI, document delivery, Razorpay webhook) and confirms each scopes by account and line explicitly. These paths bypass RLS, so this is a required gate.
- **Tests:** SQL tests per policy and per table, plus Vitest for `requirePermission`, delegation, the Platform Owner uniqueness rule and the registry description rule.

---

## 6. Permission management UI (GitHub / Cloudflare style)

### 6.1 Navigation

**Platform console** (Platform Owner only, route group `/platform`):
- Organizations (create, suspend, activate)
- Org Admins (appoint and change, once assigned)
- Members (all organizations, read)
- Global Permissions (registry, read and edit)
- Global Settings
- Audit Logs

**Organization settings** (Org Admin, and Members with the matching permission):
- Overview
- Members
- Roles and Permissions
- Invitations
- Integrations (WhatsApp lines and API keys)
- Settings
- Audit Logs

```mermaid
flowchart LR
    SET["Organization settings"] --> MEM["Members"]
    MEM --> LIST["Member table<br/>name, email, role, status,<br/>last active, invitation status, actions"]
    LIST --> DRAWER["Member drawer"]
    DRAWER --> T1["Overview"]
    DRAWER --> T2["Access: permissions and line access"]
    DRAWER --> T3["Effective permissions"]
    DRAWER --> T4["Activity"]
    SET --> ROLES["Roles and Permissions<br/>custom role editor"]
    PC["Platform console<br/>Platform Owner only"] --> ORGS["Organizations"]
    PC --> ADMS["Org Admins"]
    PC --> REG["Global Permissions"]
    PC --> GS["Global Settings"]
    PC --> AUD["Audit Logs"]
```

Platform routes live under `/api/platform/*` and the `/platform` pages, not under any organization path, so they cannot be confused with Org Admin routes.

### 6.2 Access tab wireframe

```text
+----------------------------------------------------------------------+
| Priya Sharma                                  Status: [Active v]     |
| Role: Support Agent   (change = reset to role)                       |
+----------------------------------------------------------------------+
| Search permissions...                              [Reset to role]   |
|                                                                      |
| [-] Contacts                                  (module toggle: tri)   |
|     [x] View  [x] Create  [x] Edit  [ ] Delete  [ ] Import           |
| [x] Inbox                                                            |
|     [x] View  [x] Send  [x] Assign  [ ] Manage                       |
| [ ] Campaigns      [x] View (inherited)  [ ] Create ...              |
| [ ] WhatsApp numbers  [lock] Org Admin only (not delegable)          |
|                                                                      |
| WhatsApp lines                                                       |
|     [x] +91 98xxx  (Sales)     [ ] +91 77xxx  (Support)              |
|                                                                      |
| Legend: [x] granted  [ ] off  (inherited) from role                  |
|         * customized  [lock] cannot delegate                         |
+----------------------------------------------------------------------+
| Pending changes: +contacts.import  -inbox.assign                     |
|                                    [Cancel]  [Save changes]          |
+----------------------------------------------------------------------+
```

### 6.3 Behaviours

- Module toggle selects or clears all actions in the module. A tri-state indicator shows partial selection.
- Each checkbox shows its source: role-inherited, or customized (override).
- Checkboxes for permissions the actor cannot delegate are disabled with a lock and a tooltip. The server enforces the same rule.
- Search filters by permission name and description.
- Preview of effective permissions before saving, including line access.
- A diff summary appears before saving. Changes apply on save.
- **Effective permissions tab:** a read-only table of every permission, with a source column (Role / Granted / Denied) and a "why denied" reason.
- Custom role editor uses the same grid. Presets are read-only, with "Copy as custom role".
- The UI is built from the registry (`GET /api/permissions`), so new modules appear automatically.

### 6.4 Endpoints

| Endpoint | Purpose | Requires |
|---|---|---|
| `GET /api/permissions` | Registry | login |
| `GET /api/account/me/permissions` | Caller's effective permissions and lines | login |
| `GET/PUT /api/account/members/[id]/permissions` | Read or save role, overrides | `members.permissions` + ceiling |
| `PUT /api/account/members/[id]/lines` | Save line grants | `members.permissions` + line ceiling |
| `PATCH /api/account/members/[id]/status` | Activate or deactivate | `members.deactivate` |
| `GET/POST/PATCH/DELETE /api/account/roles` | Custom roles | `members.permissions` |
| `/api/account/invitations` | Invite with role and line grants | `members.invite` |
| `/api/account/api-keys` | Create and revoke keys | `api_keys.manage` |
| `/api/platform/organizations`, `/api/platform/org-admins`, `/api/platform/audit` | Platform console | `is_platform_owner()` |
| `POST /api/platform/platform-owner/transfer` | Transfer Platform Owner | Platform Owner, confirmed, audited |

Existing `/api/account/members*` and `/api/account/transfer-ownership` are kept during transition and then retired.

---

## 7. Migration plan (preserves users, organizations, invitations and integrations)

### 7.1 Phases

```mermaid
flowchart LR
    P0["Phase 0<br/>Backup, live owner check,<br/>baseline access snapshot"] --> P1["Phase 1<br/>Additive schema, registry,<br/>presets"]
    P1 --> P2["Phase 2<br/>Backfill memberships, roles,<br/>line grants, service-role inventory"]
    P2 --> P3["Phase 3<br/>Shim: is_account_member reads<br/>the new membership model"]
    P3 --> P4["Phase 4<br/>New API and UI behind flag"]
    P4 --> P5["Phase 5<br/>RLS rewrite table by table,<br/>line policies"]
    P5 --> P6["Phase 6<br/>Lock down, drop legacy columns"]
```

### 7.2 Phase 0 gate (required before any write)

1. Take a Supabase backup or PITR marker.
2. **Verify the Architech Labs owner against the live database.** Read-only:
   ```sql
   select a.name, u.email
   from public.accounts a
   join auth.users u on u.id = a.owner_user_id;
   ```
   If the owner is not `aradhya.singh@architechlabs.in`, stop. The backfill table below changes.
3. Re-check v1 live counts: logins, organizations, admins, agents, viewers, and pending invitations.
4. Snapshot the baseline effective access for each user: which tables and operations each user can read and write today. Store it outside the repo. Phase 2 must produce an identical diff, or intentional differences only.

### 7.3 Phases in detail

**Phase 1: Additive only (no behaviour change)**
- Create `platform_owner` (empty), `account_members`, `permissions`, `organization_roles`, `role_permissions`, `member_permission_overrides`, `member_line_grants`, `invitation_line_grants`, `audit_log`, and the helper functions.
- Add `status` to `accounts`, `role_id` to `account_invitations`, and the unique `(account_id, id)` on `whatsapp_config`.
- Seed the registry (with names and descriptions) and the presets.

**Phase 2: Backfill (idempotent)**

| Existing | Becomes | Notes |
|---|---|---|
| `aradhya.singh@architechlabs.in` (owner flag) | Org Admin, keeps the organization owner flag | Verify in Phase 0. If "Aradhya" in the admin row below is the same person, they get one membership, not two. |
| roby | Org Admin of Architech Labs (kept) | Not Platform Owner. |
| Nityy, Amit, Aradhya, Archit, satya (admins) | Org Admin | No loss of access. |
| Existing agent | Member, role "Agent (migrated)" with the exact old Agent permission set, grants on all existing lines | Not remapped to Support Agent (section 4.2). |
| Existing viewer | Member, role "Viewer (migrated)" with the exact old Viewer permission set, grants on all existing lines | |
| Adarsh, Pratyaksh | Members of Architech Labs, role to be confirmed (open item 3) | Their old personal accounts are kept, with no data deleted. See risks. |

- Pending invitations are mapped as described in section 5.3. Accepted invitations stay as history.
- Verify counts: memberships equal profiles, each organization has at least one active Org Admin, and every existing line has a grant for every existing member.
- Produce the before and after effective-access diff for all users. It must be empty, apart from intentional changes that are recorded.

**Phase 3: Compatibility shim**
- Re-implement `is_account_member(account_id, min_role)` on top of `account_members` and the new roles. Existing ~60 policies keep working with no change in exposed data.
- Keep `profiles.account_id` / `account_role` in sync by trigger, so existing code works unchanged.
- WhatsApp integrations (`whatsapp_config`, webhooks, workers, the multi-number inbox RPCs from migration 047) are untouched. They keep using `account_id`.

**Phase 4: New code behind a feature flag**
- Add `requirePermission`, `usePermission`, line helpers and the new endpoints and UI. Keep `requireRole` and `useCan` as wrappers that map to permissions, so nothing breaks mid-way.

**Phase 5: RLS rewrite**
- Convert policies to `has_permission`, `can_read_org` and `can_access_line`, one table at a time (contacts, then deals, then campaigns, then conversations and messages with line rules, and so on). Each table has its own migration and tests. The shim stays until the last table moves.

**Phase 6: Lock down**
- Replace `handle_new_user` so self-signup creates no organization.
- Revoke direct writes. Retire the old member and transfer endpoints. Drop `profiles.account_role`, `profiles.role`, and the one-account-per-owner unique index, once nothing reads them.
- Decide whether the organization owner flag survives (section 9).

### 7.4 Migration risks

- **Joining a second organization.** Switching `profiles.account_id` to Architech Labs for Adarsh and Pratyaksh leaves their old personal accounts without an active link. Their 1 flow and 1 pipeline become unreachable unless moved, and moving them needs approval (open item 3).
- **Policy rewrites** are the largest regression risk. Each table is rewritten in its own migration with a before and after access test.
- **Helper cost.** `can_read_org` and `can_access_line` run in every tenant policy. Benchmark on `conversations`, `messages` and `contacts` before Phase 5.
- **Service-role code** bypasses RLS. An inventory and explicit scoping are a Phase 2 gate.
- **Lines added after cutover** are invisible to Members until granted (open item 9). This is a visible behaviour change and must be communicated.
- **Realtime** must be verified to respect the new policies before Phase 5 ships.

### 7.5 Rollback

- Phases 1 to 3 are additive. Rollback means dropping the new objects and restoring the old `is_account_member`.
- Phase 5 migrations are per table and reversible.
- Phase 6 is the only one-way step. It runs only after a soak period.

---

## 8. Verification plan

- **Unit tests:** delegation matrix, role and override resolution, line ceiling, `requirePermission`, registry description rule, Platform Owner uniqueness.
- **SQL tests** per table and per role:
  - Line RLS on conversations and messages: granted line visible, ungranted line hidden, NULL line visible only to Org Admin.
  - Platform Owner: SELECT allowed on every tenant table; INSERT, UPDATE and DELETE denied on every tenant table.
  - Suspended organization: all member access false; Platform Owner can still read and reactivate.
  - Second `platform_owner` row fails.
  - Self-promotion and self-grant attempts fail through RPCs and direct updates.
  - Last active Org Admin cannot be deactivated or demoted.
- **Cross-organization isolation:** a member of organization A cannot read or write organization B's contacts, conversations, messages, broadcasts, automations, WhatsApp configuration, API keys, settings or members.
- **Custom roles:** create, edit, copy preset, delete blocked while in use.
- **Permission grants and denials:** immediate effect on the next query.
- **Owner read audit rows** are written, and the per-statement behaviour is confirmed with `EXPLAIN`.
- **API keys:** survive creator removal; scope enforcement holds; `api_keys.manage` gate works.
- **WhatsApp:** webhook and worker inserts unaffected; multi-number inbox filters still work for granted members; sends from granted lines succeed.
- **Realtime** respects RLS for conversations and messages.
- **Backfill:** effective-access diff for each of the 8 existing users is empty, apart from recorded intentional changes.
- **Repo commands** after implementation: `npm run lint`, `npm run test`, `npm run build`.
- **Manual QA:** invite with role and line grants; toggle one checkbox and confirm the effect on the next request; deactivate and confirm immediate lockout.

---

## 9. Decisions and open items

### 9.1 Decisions recorded

| Topic | Decision |
|---|---|
| Platform Owner | At most one. **Unassigned** until decided. Console disabled until assignment. |
| Platform Owner data access | RLS SELECT on all organizations. No tenant writes. Every owner read audited. |
| Naming | Platform Owner, Organization, Org Admin, Member, Custom Role. The DB table `accounts` stays as the Organization. |
| Organization lifecycle | Suspend and activate only. No delete in v1. |
| Architech Labs owner flag | `aradhya.singh@architechlabs.in`, per product decision. Verify in Phase 0. |
| roby | Keeps his Org Admin membership in Architech Labs. Not Platform Owner. |
| Adarsh, Pratyaksh | Join Architech Labs as Members. Role to be confirmed. |
| WhatsApp access | Per-line grants in v1, for conversations and messages only. |
| Rows with no line | Conversations: Org Admins only. Contacts: org-wide (known gap, open item 8). |
| API keys | Organization-owned. Creator removal does not revoke. Management requires `api_keys.manage`. |
| Existing permission sets | Preserved exactly as migrated roles. No remap onto presets. |
| Interim governance | Existing Org Admin rights unchanged until a Platform Owner exists. |

### 9.2 Open items (answer before Phase 2)

1. **Live owner verification (gating).** Run the query in section 7.2. Until it returns the expected owner, Phase 2 does not start.
2. **Platform Owner assignment.** Who, and when. The console stays disabled until then.
3. **Adarsh and Pratyaksh roles.** Their role in Architech Labs. Explicit approval for moving Pratyaksh's 1 flow and 1 pipeline, and for switching their active organization to Architech Labs.
4. **Owner audit granularity.** The per-statement design in section 5.5, or full row-level logging at higher cost.
5. **Admin-to-admin restriction timing.** Apply it only once a Platform Owner exists, or sooner.
6. **Self-signup default.** Pending (no access until invited), as recommended. Confirm.
7. **Owner write access.** Default none. Confirm.
8. **Contacts visibility gap.** Accept as documented (contacts org-wide, including no-line contacts visible to members with `contacts.view`), or make contacts line-scoped later.
9. **Lines added after cutover.** Visible only to Org Admins until granted (proposed), or visible to all members with `inbox.view`.

### 9.3 Not yet decided (no Phase 2 dependency)

- Whether the organization owner flag (`accounts.owner_user_id`) survives into the final model after Phase 6, or is replaced by Org Admin status.
- Whether Org Admins can see the Platform Owner's read entries for their own organization.

---

## 10. Files and areas to be touched (after approval)

- **New migrations** (`supabase/migrations/060+`): schema, registry seed with names and descriptions, presets, migrated roles, backfill, owner SELECT clauses, line helpers and policies, API key gating, lock-down.
- **Existing migrations to read before writing new ones:** `017_account_sharing.sql` (helpers, policies), `018_account_member_rpcs.sql` and `019_invitation_rpcs.sql` (RPCs to replace), `026_api_keys.sql` (key policies), `034_fix_profiles_update_rls.sql` (profile guards), `043_inbox_conversation_page_rpc.sql` and `047_multi_whatsapp_numbers.sql` (line-aware RPCs and columns).
- **Backend:**
  - `src/lib/auth/account.ts`: `getCurrentAccount` reads `profiles.account_role`. Move it to `account_members`.
  - `src/lib/auth/roles.ts`: kept as wrappers during transition.
  - New `src/lib/auth/permissions.ts` (registry types, `requirePermission`, delegation helpers) and line helpers.
  - New routes under `src/app/api/account/*` and `src/app/api/platform/*`.
  - Routes that call `requireRole` (members, invitations, API keys, WhatsApp config, templates, flows, automations, AI, quick replies, broadcasts).
- **API keys:** `src/lib/api-keys/*`, `src/app/api/account/api-keys/*`, `src/app/api/v1/*`.
- **Service-role paths** (inventory and explicit scoping, no logic change intended):
  - `src/app/api/whatsapp/webhook/route.ts`
  - `src/lib/whatsapp/broadcast-queue-worker.ts`
  - `src/lib/automations/admin-client.ts`, `src/lib/flows/admin-client.ts`, `src/lib/ai/admin-client.ts`
  - `src/app/api/razorpay/webhook/route.ts`
- **Frontend:** `src/hooks/use-auth.tsx`, `src/hooks/use-can.ts` (replaced by `usePermission`), `src/components/auth/require-role.tsx`, `src/components/settings/members-tab.tsx`, `invite-member-dialog.tsx`, `role-meta.ts`, and new pages for the platform console, custom role editor, member drawer with line access, and effective permissions viewer.
- **Docs:** this document, and a link from `README.md`.
- **Untouched:** WhatsApp webhook behaviour, workers, `whatsapp_config` data, Cloudflare `wrangler.jsonc`.
