# Multi-organization RBAC: Platform Owner, Organizations, Org Admins, Members

Implement a single Platform Owner over multiple organizations, with Org Admins, custom roles, permission overrides and per-WhatsApp-line grants, enforced in Supabase RLS and API routes, migrated from today's owner/admin/agent/viewer enum with no unintended access change.

> **Source of truth.** Where this plan and `user-permissions-architecture.md` differ, this plan wins. Platform Owner tenant reads are RPC-only (section 1). `has_permission` follows section 2.2, including the Org Admin rule. The audit log records `row_count` (section 4, Phase 4).

## 0. Scope

Replace the ordinal `owner/admin/agent/viewer` role model with:
- one Platform Owner (at most one, may be unassigned),
- organizations (the existing `accounts` table),
- Org Admins and Members per organization,
- custom roles built from a permission registry,
- per-member permission overrides,
- per-WhatsApp-line access for conversations and messages.

Existing users, organizations, invitations, contacts, conversations, deals, campaigns, automations, WhatsApp configurations and API keys must keep working. Existing effective access must not change unless listed as an intentional change.

Out of scope for this plan: multi-organization membership for one user, per-line access for contacts and broadcasts, and org delete.

### 0.1 Roadmap at a glance

```mermaid
flowchart LR
    P0["Phase 0<br/>Gates and baseline"] --> G0{"Gate A passed<br/>and baseline recorded?"}
    G0 -->|no| S0(["Stop: resolve owner data first"])
    G0 -->|yes| P1["Phase 1<br/>Additive schema<br/>migrations 060 to 063"]
    P1 --> P2["Phase 2<br/>Backfill<br/>migration 064"]
    P2 --> G2{"Gates passed, rehearsal matches,<br/>baseline diff empty?"}
    G2 -->|no| S2(["Stop: fix on staging and re-run"])
    G2 -->|yes| P3["Phase 3<br/>Compatibility shim<br/>migration 065"]
    P3 --> P4["Phase 4<br/>RPCs and API<br/>migration 066"]
    P4 --> P5["Phase 5<br/>RLS rewrite per table<br/>migrations 067 to 072"]
    P5 --> P6["Phase 6<br/>Lockdown<br/>migration 073, one-way"]
```

## 1. Confirmed decisions

| Topic | Decision |
|---|---|
| Platform Owner | At most one. Unassigned by migration. **Local development: aradhya**, assigned by script in the local stack only. Production owner decided separately (gate C). |
| Platform Owner reads | **RPC-only.** No direct RLS SELECT on tenant tables. Each audited RPC writes one `audit_log` row per call (owner id, organization, resource, row count, RPC name). |
| Platform Owner writes | No tenant-data writes. Platform-level writes through audited RPCs only: create, suspend and activate organizations; appoint Org Admins; registry; global settings; Platform Owner transfer. |
| Organization | Existing `accounts` table, shown as Organization in the UI. Adds `status` (`active`, `suspended`). No org delete in v1. |
| Membership | One membership per user in v1 (matches today's one-account-per-user). |
| roby | Keeps Org Admin membership in Architech Labs. Not Platform Owner. |
| Architech Labs owner flag | `aradhya.singh@architechlabs.in`. Verified against production in gate A. |
| Adarsh, Pratyaksh | Members of Architech Labs, preset **Viewer**, **no line grants** until scope is defined. |
| Pratyaksh's flow and pipeline | Move into Architech Labs. Requires row-level confirmation (gate B). |
| Existing agents and viewers | Migrated to custom roles that copy their **exact** current permission sets (not remapped to presets). Granted every existing line. |
| Org Admins | Full organization access. Admin-to-admin restriction applies **only after a Platform Owner exists**. |
| Self-signup | Pending. No organization created. Waiting-for-invitation page. |
| WhatsApp lines | Per-line grants for conversations and messages. Contacts, broadcasts, templates, settings and number management stay org-wide. |
| Rows with no line | Conversations: Org Admins only. Contacts: org-wide (documented gap). |
| Lines added after cutover | Visible to Org Admins only until granted. |
| Contacts visibility | Org-wide in v1, documented gap. |
| API keys | Organization-owned. Creator removal does not revoke. Create and revoke require `api_keys.manage`. Keys stop working when their organization is suspended. |

## 2. Target design

### 2.1 Entities (new unless noted)

- `platform_owner` (singleton, empty at migration).
- `accounts` (existing): add `status`.
- `account_members`: `(account_id, user_id)` primary key, `unique(user_id)` for v1, `membership_role` (`admin` or `member`), `status` (`active`, `deactivated`), `role_id` (members only), `effective_permissions text[]` (cache), `invited_by`, timestamps. CHECK: `membership_role = 'admin'` requires `role_id IS NULL`, and `membership_role = 'member'` requires `role_id IS NOT NULL`.
- `permissions` (registry): key, module, action, name, description (non-empty check), delegable, platform_only.
- `organization_roles`: `account_id` null for presets, name, description, created_by, timestamps. Unique `(account_id, lower(name))`, plus a partial unique index on `lower(name)` where `account_id IS NULL`. Without it, duplicate preset names are allowed, because NULLs are distinct in a plain unique index.
- `role_permissions`: `(role_id, permission_key)`. Preset rows are immutable (trigger).
- `member_permission_overrides`: `(account_id, user_id, permission_key)`, `effect` in (`grant`, `deny`).
- `member_line_grants`: `(account_id, user_id, whatsapp_config_id)`. Composite foreign keys so a grant cannot cross organizations.
- `invitation_line_grants`: `account_id`, `invitation_id`, `whatsapp_config_id`, primary key `(invitation_id, whatsapp_config_id)`. Composite foreign keys to `account_invitations(account_id, id)` and `whatsapp_config(account_id, id)`, so an invitation cannot grant a line from another organization. Applied at redemption.
- `account_invitations` (existing): add `role_id` and `UNIQUE (account_id, id)`. Legacy `role` column kept until Phase 6.
- `whatsapp_config` (existing): add `unique(account_id, id)` so composite foreign keys can reference it. Data unchanged.
- `api_keys` (existing): policies switch to `api_keys.manage`. Schema unchanged.
- `audit_log`: append-only. Insert only through SECURITY DEFINER functions. Columns: `id`, `account_id` (nullable, NULL for platform-level events), `actor_id`, `actor_kind` (`member`, `platform_owner`, `system`), `action`, `resource`, `row_count` (nullable, set by platform reads), `details` (jsonb, never secrets or tokens), `created_at`.

### 2.2 Helper functions (SECURITY DEFINER, `search_path = public`)

```text
is_platform_owner()                            auth.uid() = platform_owner.user_id
is_active_member(account_id)                   active membership AND account.status = 'active'
has_permission(account_id, key)                active admin -> any non-platform_only key
                                               active member -> key in effective_permissions
                                               never true for the Platform Owner alone
can_access_line(account_id, whatsapp_config_id) active admin -> any line, including NULL
                                               active member -> grant row exists (NULL -> false)
```

`effective_permissions` is recomputed by trigger when the role, its permissions, overrides or membership change. Changes apply in the same transaction, so the next query sees them.

Policies use `(select helper(...))` so each helper is evaluated once per statement.

### 2.3 Enforcement layers

1. **RLS** is the final authority. Every tenant policy calls a helper above.
2. **API routes** use `requirePermission(key)` and `requireLine(id)`. They return 401 without a session, 403 without the permission, and 403 with a clear message for suspended or deactivated organizations.
3. **Service-role code** (webhooks, workers, cron, flows, automations, AI, document delivery, Razorpay webhook) bypasses RLS. Each path scopes by account and line explicitly. Inventory is a Phase 2 gate.
4. **UI** (`usePermission`, `RequirePermission`) only shapes the interface. It is never the security boundary.

### 2.4 Effective permissions

`effective = role permissions + grant overrides - deny overrides`. Org Admins hold every non-`platform_only` permission. A delegated grant is allowed only if the actor holds that permission and the permission is `delegable`.

### 2.5 Flowcharts: authorization and permissions

**Every request is checked in this order.** The first failing check stops the request.

```mermaid
flowchart TD
    REQ["Request from a user"] --> SESSION{"Valid session?"}
    SESSION -->|no| R401(["401 Unauthorized"])
    SESSION -->|yes| KIND{"Platform console route?"}
    KIND -->|yes| ISPO{"is_platform_owner()?"}
    ISPO -->|no| R404(["403 or 404"])
    ISPO -->|yes| PRPC["Audited platform RPC<br/>writes one audit_log row"]
    KIND -->|no| MEM{"Active membership in<br/>the requested organization?"}
    MEM -->|no| R403M(["403 Not a member"])
    MEM -->|yes| ORG{"Organization status is active?"}
    ORG -->|no| R403S(["403 Organization suspended"])
    ORG -->|yes| PERM{"Permission held?<br/>Admin: any non-platform key<br/>Member: key in effective_permissions"}
    PERM -->|no| R403K(["403 Missing permission"])
    PERM -->|yes| LINE{"Conversation or message data?"}
    LINE -->|no| RLS["RLS re-checks has_permission()"]
    LINE -->|yes| LINEOK{"can_access_line()?"}
    LINEOK -->|no| RLSL(["Zero rows, or write denied"])
    LINEOK -->|yes| RLS
    RLS --> ALLOW(["Data returned or write allowed"])
```

**How effective permissions are built.** The cached set is what `has_permission()` reads.

```mermaid
flowchart LR
    ROLE["Role permissions<br/>preset or custom"] --> ADD["Add grant overrides"]
    ADD --> SUB["Remove deny overrides"]
    SUB --> EFF["effective_permissions<br/>cached on account_members"]
    EFF --> CHECK["has_permission() reads this set"]
    CHG["Role, role permissions,<br/>overrides or membership change"] --> TRG["Trigger recalculates<br/>in the same transaction"]
    TRG --> EFF
```

**Who may grant what (delegation).** Applies to overrides, line grants and role changes.

```mermaid
flowchart TD
    S(["Actor sets permission P<br/>or line L for target T"]) --> PO{"Actor is Platform Owner?"}
    PO -->|yes| X1(["Deny: no grants inside organizations"])
    PO -->|no| WHO{"Actor is active Org Admin,<br/>or a Member with members.permissions?"}
    WHO -->|no| X2(["Deny 403"])
    WHO -->|yes| SELF{"Same organization, and T is not the actor?"}
    SELF -->|no| X2
    SELF -->|yes| ADMIN{"Target is an Org Admin,<br/>and a Platform Owner exists?"}
    ADMIN -->|yes| X2
    ADMIN -->|no| DEL{"P is delegable and not platform_only?"}
    DEL -->|no| X2
    DEL -->|yes| HOLD{"Actor holds P, or line L,<br/>itself?"}
    HOLD -->|no| X2
    HOLD -->|yes| OK(["Allow and write audit_log"])
```

**Who can see a conversation or message.** Contacts stay organization-wide in v1 (documented gap).

```mermaid
flowchart TD
    ROW["Conversation or message row"] --> NULLLINE{"whatsapp_config_id is NULL?"}
    NULLLINE -->|yes| ADM1{"Active Org Admin?"}
    ADM1 -->|yes| V1(["Visible"])
    ADM1 -->|no| H1(["Hidden"])
    NULLLINE -->|no| ADM2{"Active Org Admin?"}
    ADM2 -->|yes| V2(["Visible"])
    ADM2 -->|no| GRANT{"Member has a grant<br/>for this line?"}
    GRANT -->|yes| V3(["Visible"])
    GRANT -->|no| H2(["Hidden"])
```

## 3. Current code this touches

| Area | Files | Change |
|---|---|---|
| Server auth | `src/lib/auth/account.ts`, `roles.ts`, `invitations.ts` | `getCurrentAccount` reads `account_members`, not `profiles.account_role`. Add `requirePermission`, `requireLine`, `requirePlatformOwner`, `canDelegatePermission`. Keep `requireRole` as a wrapper. |
| Server auth tests | `account.test.ts`, `roles.test.ts`, `invitations.test.ts` | Extend. Wrapper behaviour must not change. |
| Client auth | `src/hooks/use-auth.tsx` (profile fetch and `accountRole` derivation, around lines 200–310 and 430–445) | Load membership, permission set, line grants and `isPlatformOwner`. |
| Client gates | `src/hooks/use-can.ts`, `src/components/auth/require-role.tsx` | Add `usePermission`, `RequirePermission`. Old APIs wrap them. |
| API routes using `requireRole` / `getCurrentAccount` | 38 route files under `src/app/api` (see Phase 4 list) | Move to `requirePermission` or `requireLine`. |
| Members and invitations | `src/app/api/account/members/*`, `invitations/*`, `transfer-ownership/route.ts`, `account/route.ts` | Rewrite on the new RPCs. Old routes kept until Phase 6. |
| Settings UI | `src/components/settings/members-tab.tsx`, `invite-member-dialog.tsx`, `role-meta.ts` | Member table, role editor, drawer, invitations. |
| Onboarding (lines) | `src/app/api/whatsapp/onboarding/route.ts` | Uses `requireRole('admin')` and a service-role client to claim phone numbers. Add line grants for new lines (Org Admin only until granted). Logic otherwise unchanged. |
| Inbound and workers | `src/app/api/whatsapp/webhook/route.ts`, `src/lib/whatsapp/broadcast-queue-worker.ts` | Service-role. Behaviour unchanged. Add explicit scope assertions. |
| API keys | `src/lib/api-keys/*`, `src/app/api/account/api-keys/*`, `src/app/api/v1/*` | Add suspended-org check on key auth. `api_keys.manage` gate on management. |
| Middleware | `src/middleware.ts` (protected path list) | Add `/platform`. Authorization happens in the page and API, not middleware. |
| Migrations | `017`, `018`, `019`, `026`, `034`, `043`, `047`, `058` | Read before writing new migrations. `034` guards `profiles.account_role` writes. `043` and `047` define the line-aware inbox RPCs. |

Next.js 16 is in use. Per `AGENTS.md`, read the relevant guide in `node_modules/next/dist/docs/` before writing route handlers, layouts or pages.

## 4. Phases

### Phase 0: Gates and baseline (no writes to production)

1. **Backup.** Take a Supabase backup or PITR marker for production.
2. **Gate A: owner check.** Run the section 7.2 query against production. Also run the three null-line counts (contacts, conversations, broadcasts).
3. **Staging rehearsal project.** Create a staging Supabase project, or use the local stack with a restored production dump. Every migration in this plan runs there first.
4. **Baseline access matrix.** For each of the 8 existing users, impersonate with `set local role authenticated` and `request.jwt.claims` set to their user id. Record visible row counts per tenant table and whether each write succeeds, rolled back with a savepoint. Store the output outside the repo.
5. **Phase 0 exit.** Owner check matches expectation, and the baseline matrix is recorded.

### Phase 1: Additive schema (no behaviour change)

Migrations:
- `060_rbac_platform_owner.sql`: `platform_owner` table, `is_platform_owner()`. Empty table. No policy for `authenticated`.
- `061_rbac_org_status_audit.sql`: `accounts.status`, `whatsapp_config unique(account_id, id)`, `audit_log` with append-only policies.
- `062_rbac_registry_roles.sql`: `permissions` (seeded from the TypeScript registry), presets, `organization_roles`, `role_permissions`, immutability trigger on presets.
- `063_rbac_membership_grants.sql`: `account_members`, `member_permission_overrides`, `member_line_grants`, `invitation_line_grants`, `account_invitations.role_id`. No backfill yet.

Gate: Phase 1 exits when all four files apply cleanly to staging from an empty chain (`supabase db reset` locally), and existing tests pass.

Gate C (production owner) is not needed here.

### Phase 2: Backfill

Migration `064_rbac_backfill.sql` (idempotent):

| Existing | Becomes |
|---|---|
| owner flag holder (gate A: expected `aradhya`) | Admin membership in Architech Labs, owner flag kept on `accounts.owner_user_id` |
| roby | Admin membership in Architech Labs |
| Nityy, Amit, Aradhya, Archit, satya (admins) | Admin membership. Confirm whether "Aradhya" is the same person as the owner flag holder, so only one membership is created. |
| Existing agent | Member, custom role "Agent (migrated)" with the exact old Agent permission set, grants on all existing lines |
| Existing viewer | Member, custom role "Viewer (migrated)" with the exact old Viewer permission set, grants on all existing lines |
| Adarsh, Pratyaksh | Member, preset Viewer, no line grants (decision) |
| Pending invitations | `admin` -> Admin. `agent` -> "Agent (migrated)" with all lines. `viewer` -> "Viewer (migrated)" with all lines. Accepted invitations stay as history. |

Pratyaksh's flow and pipeline are moved only after gate B: a row list (flow nodes, runs, pipeline stages, deals, contacts and any other row with his old `account_id`) confirmed row by row. Old personal accounts are kept, never deleted.

**Backfill mapping.** Each existing user lands in exactly one state, then the checks run.

```mermaid
flowchart TD
    EX["Existing user or pending invitation"] --> ROLE{"Current role?"}
    ROLE -->|owner flag holder| A1["Admin membership<br/>owner flag kept"]
    ROLE -->|admin, including roby| A2["Admin membership"]
    ROLE -->|agent| A3["Member, Agent migrated role<br/>exact old permissions, all lines"]
    ROLE -->|viewer| A4["Member, Viewer migrated role<br/>exact old permissions, all lines"]
    ROLE -->|Adarsh or Pratyaksh| A5["Member, preset Viewer<br/>no line grants"]
    A1 --> CHK
    A2 --> CHK
    A3 --> CHK
    A4 --> CHK
    A5 --> CHK
    CHK{"Checks pass?<br/>counts, Admin per org,<br/>baseline diff empty"} -->|no| FIX(["Stop, investigate, roll back 064"])
    CHK -->|yes| NEXT(["Continue to Phase 3"])
```

Phase 2 checks:
- Membership count equals profile count.
- Each organization has at least one active Admin.
- Every existing line has a grant for every existing member who was backfilled.
- Repeat the Phase 0 baseline matrix. The diff must be empty, except recorded intentional changes.

Gate to start Phase 2: gate A passed, gate B confirmed for the Pratyaksh move, Phase 0 baseline recorded, and rehearsal on staging matches.

### Phase 3: Compatibility shim

Migration `065_rbac_is_account_member_shim.sql` redefines `is_account_member(account_id, min_role)` so existing policies keep working unchanged:

| `min_role` | Passes when |
|---|---|
| `owner` | Active Admin AND `accounts.owner_user_id = auth.uid()` |
| `admin` | Active Admin |
| `agent` | Active Admin, OR active member holding at least one non-view permission |
| `viewer` | Any active member |

All return false when the organization is suspended.

The `agent` mapping is approximate. A member with a single non-view permission (for example `inbox.assign`) passes it. This is temporary, and Phase 5 removes it table by table.

`profiles.account_id` and `profiles.account_role` stay in sync by trigger until Phase 6. Application code still works unchanged.

**What `is_account_member` returns after the shim.**

```mermaid
flowchart TD
    CALL["is_account_member(account_id, min_role)"] --> SUS{"Organization suspended?"}
    SUS -->|yes| RES_FALSE(["false"])
    SUS -->|no| MIN{"min_role?"}
    MIN -->|owner| CHK_OWNER{"Active Admin, and owner flag<br/>equals auth.uid()?"}
    MIN -->|admin| CHK_ADMIN{"Active Admin?"}
    MIN -->|agent| CHK_AGENT{"Active Admin, or member with<br/>a non-view permission?"}
    MIN -->|viewer| CHK_VIEWER{"Any active membership?"}
    CHK_OWNER -->|yes| RES_TRUE(["true"])
    CHK_OWNER -->|no| RES_FALSE
    CHK_ADMIN -->|yes| RES_TRUE
    CHK_ADMIN -->|no| RES_FALSE
    CHK_AGENT -->|yes| RES_TRUE
    CHK_AGENT -->|no| RES_FALSE
    CHK_VIEWER -->|yes| RES_TRUE
    CHK_VIEWER -->|no| RES_FALSE
```

Gate: Phase 3 exits when the Phase 2 baseline diff is still empty.

### Phase 4: Backend authorization and API

1. **RPC migration** `066_rbac_rpcs.sql`. All writes go through SECURITY DEFINER RPCs that validate the rules in section 5 and write `audit_log`:
   - `invite_member(account_id, email, role_id, line_grants, expires)`
   - `set_member_role(account_id, user_id, role_id)`
   - `set_member_overrides(account_id, user_id, overrides)`
   - `set_member_line_grants(account_id, user_id, line_ids)`
   - `set_member_status(account_id, user_id, status)`
   - `save_custom_role(...)`, `delete_custom_role(...)` (refused while in use)
   - `set_org_status(account_id, status)` (Platform Owner)
   - `assign_platform_owner(user_id)` (service role only)
   - `transfer_platform_owner(new_user_id)` (current Platform Owner or service role)
   - Platform read RPCs for the console: organizations, Org Admins, members across organizations, roles, lines, audit (each writes one audit row per call)
   - Last-admin guard: refuse any change that leaves an organization with no active Admin
2. **TypeScript**:
   - `src/lib/auth/permissions.ts`: registry types, `requirePermission`, `requireLine`, `requirePlatformOwner`, `canDelegatePermission`.
   - `src/lib/auth/account.ts`: `getCurrentAccount` reads `account_members`. `requireRole` maps to permissions through a fixed table so existing callers do not change behaviour.
   - Route migration: move the 38 `requireRole` / `getCurrentAccount` route files to `requirePermission` or `requireLine`, one domain at a time. Do not change behaviour per route without a test.
3. **API keys**: key auth rejects keys whose organization is suspended. Management gated by `api_keys.manage`.
4. **Platform routes** `/api/platform/*` guarded by `requirePlatformOwner`.
5. **Service-role inventory**: confirm every path in `src/lib/flows/admin-client.ts`, `src/lib/automations/admin-client.ts`, `src/lib/ai/admin-client.ts`, `src/lib/document-delivery/*`, `src/app/api/razorpay/webhook/route.ts`, `src/app/api/whatsapp/webhook/route.ts`, and `src/lib/whatsapp/broadcast-queue-worker.ts` scopes by account and line. Add assertions and tests where it is implicit.

**Platform Owner reads (audited).** Owners never read tenant tables directly.

```mermaid
flowchart LR
    CON["Console page or action"] --> ROUTE["/api/platform/* route<br/>requirePlatformOwner"]
    ROUTE --> ISPO{"is_platform_owner()?"}
    ISPO -->|no| DENY1(["403 or 404"])
    ISPO -->|yes| RPC["Platform read RPC<br/>SECURITY DEFINER"]
    RPC --> AUD["Insert one audit_log row<br/>owner id, org, resource, row count, RPC name"]
    AUD --> RET(["Return read model"])
    DIRECT["Direct SELECT on a tenant table<br/>as Platform Owner"] --> NOPOL(["Denied: no owner SELECT policy"])
```

**Invitation and redemption.** Invitees can only receive grants the inviter could delegate.

```mermaid
flowchart TD
    INV["Org Admin, or member with members.invite,<br/>creates invitation with role and line grants"] --> CAN{"Inviter can delegate this role<br/>and every line?"}
    CAN -->|no| R1(["Refused 403"])
    CAN -->|yes| TOK["Store token hash, status pending"]
    TOK --> LINK["Share one-time link"]
    LINK --> SIGN["Invitee signs up or signs in"]
    SIGN --> VALID{"Not expired and not yet redeemed?"}
    VALID -->|no| R2(["Refused: invitation invalid"])
    VALID -->|yes| RED["redeem_invitation(): create membership,<br/>copy role, apply line grants"]
    RED --> AUDIT["Write audit_log row"]
    AUDIT --> DONE(["Access active on next request"])
```

Gate: unit and SQL tests in section 6 pass before Phase 5.

### Phase 5: RLS rewrite, table by table

Each step is its own migration with its own tests, applied to staging first. Each step also includes a reversible down script.

| Migration | Tables | Policy change |
|---|---|---|
| `067_rls_settings.sql` | `tags`, `custom_fields`, `pipelines`, `pipeline_stages`, `message_templates`, `ai_*` settings | `has_permission` per module and action |
| `068_rls_contacts.sql` | `contacts`, `contact_tags`, `contact_custom_values`, `contact_notes` | `contacts.*` permissions. Org-wide (documented gap). |
| `069_rls_deals_campaigns.sql` | `deals`, `broadcasts`, `broadcast_recipients` | `deals.*`, `campaigns.*` |
| `070_rls_automations.sql` | `automations`, `automation_*`, `flows`, `flow_*` | `automations.*` |
| `071_rls_conversations_line.sql` | `conversations`, `messages`, `message_reactions` | `can_access_line` for all operations. NULL line: Org Admin only. Inbox RPCs from `043` and `047` keep their parameters, now enforced by RLS. |
| `072_rls_api_keys_members.sql` | `api_keys`, `account_members`, `account_invitations`, `invitation_line_grants` | `api_keys.manage`, `members.*` |
| `073_rbac_lockdown.sql` | Remove the shim. Drop `is_account_member` usage. | Phase 6 |

**Process for each table group.** Repeat until the baseline diff contains only intentional changes.

```mermaid
flowchart LR
    PICK["Pick next table group"] --> WRITE["Write migration<br/>and down script"]
    WRITE --> STG["Apply on staging"]
    STG --> TEST["SQL tests per persona<br/>plus cross-organization matrix"]
    TEST --> DIFF{"Baseline diff<br/>intentional only?"}
    DIFF -->|no| FIX["Fix policy"]
    FIX --> TEST
    DIFF -->|yes| NEXT(["Next table group"])
```

Realtime: verify that subscriptions on `conversations` and `messages` respect RLS. Verify in staging before Phase 5 ships.

Performance: benchmark `can_access_line` and `has_permission` on `conversations`, `messages` and `contacts` against the production row counts from gate A before Phase 5 ships.

### Phase 6: Lock down

Migration `073_rbac_lockdown.sql`:
- Replace `handle_new_user`: self-signup creates no organization and no membership. Pending state.
- Waiting-for-invitation page. `getCurrentAccount` returns a distinct pending state instead of "Profile is not linked".
- Email and Google sign-in both go through profile initialization (`src/lib/auth/profile-initialization.ts`, `google-sign-in.ts`). Both change.
- Revoke direct writes to `account_members`, `member_*` and `organization_roles` from `authenticated`.
- Retire `/api/account/members*` and `/api/account/transfer-ownership` in favour of the new RPCs.
- Drop `profiles.account_role`, `profiles.role` and the `idx_accounts_one_per_owner` unique index, after a soak period.

**New user path after Phase 6.**

```mermaid
flowchart TD
    SU["New signup, email or Google sign-in"] --> PROF["Profile created<br/>no organization, no membership"]
    PROF --> PEND["Waiting-for-invitation page"]
    PEND --> HAS{"Invitation redeemed?"}
    HAS -->|no| PEND
    HAS -->|yes| MEM["Membership with role and line grants"]
    MEM --> APP(["Dashboard"])
```

Phase 6 is the only one-way step. It runs after a soak period on production.

### UI (Phase 4 and 5 deliverables)

- **Platform console** (`/platform`, Platform Owner only): organizations, create, suspend and activate, Org Admins, members across organizations (read), global permission registry, global settings, audit log. Non-owners get a 404 page.
- **Organization settings**: Overview, Members, Roles and Permissions, Invitations, Integrations (WhatsApp lines and API keys), Settings, Audit Logs.
- **Member drawer**: role, status, permissions editor with module toggles, line access, effective-permissions viewer, activity.
- **Custom role editor**: name, description, grid with descriptions, search, module toggles, inherited and customised indicators, non-delegable locks, preview of effective permissions. Presets read-only, with "Copy as custom role".
- **Organization switcher**: built but shown only when a user has more than one membership. Dormant in v1 (see open decision).
- **Feature flag**: the new UI sits behind `profiles.beta_features` containing `rbac_v2`, enabled for Org Admins first. Backend changes are not flagged, since RLS must be correct regardless.

## 5. Security controls (checklist)

- [ ] No direct client writes to `account_members`, overrides, line grants, roles, `platform_owner`, `audit_log`.
- [ ] Platform Owner has no RLS SELECT or write on tenant tables.
- [ ] Platform Owner cannot grant permissions or lines inside an organization.
- [ ] Nobody edits their own role, overrides, grants or status.
- [ ] Org Admins cannot grant permissions they do not hold, or permissions flagged `delegable = false` or `platform_only`.
- [ ] Admin-to-admin restriction enforced once a Platform Owner exists.
- [ ] Last active Admin cannot be deactivated or demoted.
- [ ] Suspended organization: all member access false, API keys rejected, Platform Owner can still read and reactivate.
- [ ] Rate limit on permission RPC routes using the existing `RATE_LIMITS.adminAction`.
- [ ] Composite foreign keys prevent cross-organization grants.
- [ ] Registry: every permission has a non-empty name and description (`CHECK` plus test).
- [ ] Service-role paths scope by account and line explicitly.
- [ ] No secret or token in audit `details`.

## 6. Verification

### Automated
- **Vitest unit tests**: `permissions.ts` (effective permissions, delegation matrix, registry description rule), `requirePermission`, `requireLine`, shim mapping, wrapper behaviour of `requireRole` and `useCan`.
- **SQL tests with PGlite**, following the existing pattern in `src/lib/whatsapp/*-sql.test.ts`: load migrations from `supabase/migrations`, stub `auth.uid()` from `request.jwt.claim.sub`, create roles `anon`, `authenticated`, `service_role`. Cover:
  - helper results for each persona,
  - each tenant table: SELECT, INSERT, UPDATE, DELETE allowed or denied per persona,
  - second `platform_owner` row fails,
  - self-grant, self-promotion and direct-write attempts fail,
  - line policy: granted line visible, ungranted line hidden, NULL line visible only to Org Admin,
  - suspended organization blocks access,
  - last-Admin guard.
- **Local Supabase stack** (`supabase start`, `supabase db reset`): full migration chain from scratch, real JWTs through supabase-js, realtime check.
- **Cross-organization isolation matrix**: two organizations, each with an Admin and members. Verify every tenant table, including contacts, conversations, messages, broadcasts, automations, flows, WhatsApp configuration, API keys, settings and members, returns zero rows across organizations.
- **Existing suites**: `npm run test`, `npm run typecheck`, `npm run lint`, and `npm run build`. The build runs because it is explicitly requested. It is slow on this machine, so run it once per phase gate, not on every change.

### Manual (staging)
- Invite with role and line grants; accept; confirm access on the next request.
- Toggle one permission; confirm the change on the next request.
- Deactivate a member; confirm immediate lockout.
- Suspend an organization; confirm member and API key access stops.
- Inbound webhook on a granted line; send from a granted line; send from an ungranted line is refused.
- Broadcast queue run for an organization's line.
- Platform console: create organization, suspend, appoint Org Admin.

### Baseline diff
- Phase 0 matrix repeated after Phase 2 and Phase 5. Differences must be recorded and intentional.

## 7. Rollback

- Phases 1 to 3: additive. Roll back by dropping the new objects and restoring the previous `is_account_member`.
- Phase 5: each table migration has a down script, tested on staging.
- Phase 6: one-way. Only after a soak period. Production backup before running.
- Backups: before `060` on production, and before `073` on production.

**Rollback decision.**

```mermaid
flowchart TD
    ISSUE["Problem found after a migration"] --> WHICH{"Which phase?"}
    WHICH -->|Phases 1 to 3| ADD["Drop new objects,<br/>restore previous is_account_member"]
    WHICH -->|Phase 5| DOWN["Run that table group's down script"]
    WHICH -->|Phase 6| STOP(["Stop: one-way step,<br/>restore from the pre-073 backup if needed"])
    ADD --> VERIFY["Re-run baseline diff"]
    DOWN --> VERIFY
```

## 8. Execution order and owners

| Step | Who |
|---|---|
| Gate A: production owner check and null-line counts | User runs |
| Staging project or local stack with production dump | User provides, agent sets up |
| Gate B: Pratyaksh dependent-row list | Agent produces, user confirms |
| Gate C: production Platform Owner | User decides |
| Phases 1 to 6 | Agent, after plan approval, with each gate reported to user |

## 9. Open decisions (new)

1. **Organization switcher**: ship dormant (single membership), or defer until multi-org membership is decided?
2. **Platform Owner CRM view**: does the Platform Owner need a read-only "view as organization" CRM UI? Under RPC-only reads this means one audited RPC per read model, which is scoped work. Or are console read models enough?
3. **Migrated role names**: keep "Agent (migrated)" and "Viewer (migrated)", or rename?
4. **Owner flag after Phase 6**: keep `accounts.owner_user_id` as the org owner flag, or replace it with Admin status only?
5. **Org Admin visibility of Platform Owner reads**: should the organization's audit log show the Platform Owner's reads of its data?
6. **Feature flag**: `profiles.beta_features` containing `rbac_v2` for UI, or a server-side env flag?

## 10. Risks

- **Policy rewrites** are the largest regression risk. Each table has its own migration and baseline diff.
- **Shim approximation** (Phase 3) can briefly grant `agent`-level writes to a member with a single non-view permission. Limited to the window before Phase 5, and tested.
- **Helper cost** on hot tables. Benchmark before Phase 5.
- **Service-role code** bypasses RLS. Inventory and explicit scoping are required.
- **Pratyaksh move** is a data change on production. Requires gate B and a backup.
- **Pending signup** changes the first-run experience for new users in Phase 6.
- **Lines added after cutover** are invisible to Members until granted. Communicate to Members before Phase 2.
