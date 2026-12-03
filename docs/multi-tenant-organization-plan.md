# Multi-Tenant Organization Management for Architech WhatsApp CRM

Deploy the existing RBAC foundation to production, then add platform-owner workspace access (full operational control inside any org), email-based organization onboarding, and centralized WhatsApp line/credential management — completing the multi-tenant tech-provider platform without breaking existing CRM features.

## 1. Analysis: what already exists vs. what's missing

### Already built (in code, NOT yet in production DB)
The fork already contains ~80% of multi-tenant infrastructure in migrations 060–074 (commits 57c6893→a82bc4d):

| Requirement | Status today |
|---|---|
| Organization management | ✅ `platform_manage` RPC: create org, suspend/reactivate, appoint/deactivate admins — but requires knowing an existing user's UUID; no email onboarding |
| Independent organizations | ✅ `accounts` + RLS isolation on every tenant table (contacts, conversations, messages, broadcasts, templates, automations, flows, deals, api_keys) — migration chain rehearsed on staging only |
| Shared features | ✅ Single app/webhook/queues; webhook already routes inbound events to the correct account via `phone_number_id` lookup |
| Centralized API management | ❌ **Main gap**: orgs self-onboard lines (embedded signup/manual) in Settings; platform owner has read-only line metadata, no connect/manage/revoke capability |
| Role-based access | ✅ Full RBAC: owner/admin/member tiers, custom roles, permission registry, per-line grants, audited RPCs, append-only audit_log |
| Platform owner full control | ❌ By original design the platform owner is deliberately read-only-RPC for tenant data — must be extended to full operational control per user's decision |
| Scalability | ✅ New org = rows, no per-org provisioning |

### Production reality (from `rehearsal.log`)
- 3 accounts: **Architech Labs**, **Adarsh Pandey**, **Pratyaksh** (legacy self-signup artifacts)
- All 7–8 WhatsApp lines live inside the Architech Labs org; 8 users, all staff
- Production DB runs the **legacy pre-RBAC schema**; production app deployment is presumably a pre-RBAC build (deploying current main without migrating would break — order matters)

### Confirmed decisions (from user)
1. RBAC chain not yet in production → rollout is Phase 0
2. **Hybrid credentials**: org admins self-onboard via embedded signup; platform owner can connect + manage + revoke any line in any org
3. **Fresh-start isolation**: new orgs start empty; Architech Labs is just another tenant; **fold the two legacy personal orgs into Architech Labs**
4. **Full operational control**: platform owner can do anything inside any org (superuser), audited
5. Clients are self-serve; only the platform owner creates organizations

## 2. Mind map

```mermaid
mindmap
  root((Multi-Tenant<br/>WhatsApp CRM))
    Phase 0: Production RBAC Rollout
      Fix rehearsal script 073→074
      Staging re-rehearsal full chain
      Production backup
      Apply migrations 060-074 gated
      Fold personal orgs into Architech Labs
      Assign Platform Owner
      Deploy app build
      Drizzle schema re-pull
    Phase 1: Owner Workspace Access
      platform_org_session table
      has_permission owner branch
      can_access_line owner branch
      get_rbac_context synthesis
      Enter/Exit workspace RPCs + API
      Dashboard impersonation banner
      Console Enter-workspace button
      Audit entry/exit + writes
    Phase 2: Organization Onboarding
      Email-based bootstrap invitations
      membership_role owner extension
      redeem_invitation platform path
      Console create-org UX name+email
      Copy-link invite handoff
      /join + /waiting flow reuse
    Phase 3: Centralized Line Control
      Cross-org line oversight console
      Platform disconnect/revoke action
      Connect-on-behalf via workspace
      Hybrid: org self-serve preserved
      Token secrecy never exposed
    Phase 4: Hardening and Scale
      PGlite migration tests
      RLS positive/negative tests
      Tech-provider verification
      Meta solution_id research
      Docs + runbooks
```

## 3. Architecture design

### 3.1 Platform-owner workspace access (the core new mechanism)

**Key leverage point**: every tenant-table RLS policy is driven by the single SECURITY DEFINER function `has_permission(account_id, key)` (plus `can_access_line` for line scoping). Adding a platform-owner branch to these two functions grants full operational access everywhere without touching 20+ individual policies.

**Design — explicit workspace entry, database-backed (not cookie-based)** because the browser calls `supabase.rpc('get_rbac_context')` directly (no server in the path):

1. New table `platform_org_session(user_id PK, account_id, entered_at)` — at most one active workspace per platform owner; readable/writable only through SECURITY DEFINER RPCs.
2. `platform_enter_org(p_account)` RPC: validates `is_platform_owner()`, records/rotates the active org, audits entry (`actor_kind='platform_owner'`, action `platform.workspace_enter`). Works for active AND suspended orgs (owner must be able to inspect suspended tenants).
3. `platform_exit_org()` RPC: clears the row, audits exit.
4. `has_permission(target, key)` gains: `OR (is_platform_owner() AND key not platform_only AND target = active_org())`. Same shape for `can_access_line` (any line in active org).
   - **Security property**: without an explicit, audited workspace entry the platform owner has NO tenant data access — better blast-radius control than unconditional superuser, and every access period is bracketed by audit events.
5. `get_rbac_context` extended: when caller is platform owner with an active org session, synthesize a membership object — `membership_role: 'owner'`, `effective_permissions` = all non-platform permission keys, `account` = the active org — plus a new `impersonating: true` flag. All existing client/server permission checks (`hasSessionPermission`, `usePermission`, `requirePermission`, `PAGE_PERMISSIONS`) pass transparently because the session shape is unchanged.
6. Browser scoping: dashboard components already filter queries `.eq('account_id', accountId)` using the auth context → once the synthesized context returns the workspace org, inbox/contacts/pipelines/broadcasts all naturally operate inside it. RLS permits because of (4).
7. Dashboard shell: prominent persistent banner when `impersonating` — "Viewing ‹org› as Platform Owner" + Exit button (calls exit API, redirects to `/platform`). Routing: platform owner may now reach `/dashboard` when a workspace is active (today `/waiting`/shell redirects owners to `/platform` — adjust).
8. Platform console: "Enter workspace" button per organization row.

**Audit of owner actions inside tenant space**:
- Entry/exit events: audited by RPCs (complete coverage, guaranteed).
- Writes: new shared trigger function `rbac_private.audit_platform_write()` attached to low-volume config/CRM tables (whatsapp_config, contacts, conversations, broadcasts, message_templates, automations, flows, deals, pipelines) — inserts audit rows only when the writer is a platform owner in an active workspace; ordinary member writes skip at near-zero cost.
- High-volume `messages` table: no row trigger; instead application-layer audit in the send paths (`/api/whatsapp/send`, public API) when the session is impersonating — message content never logged, only metadata.
- Tradeoff documented: per-row read auditing of direct browser SELECTs is impossible by construction; the entry/exit bracketing + write auditing is the accountability boundary. This is a deliberate, accepted change from the original RPC-only-reads design, driven by the full-operational-control requirement.

### 3.2 Organization onboarding (email-based bootstrap)

Current gap: `create_organization` requires an existing pending user's UUID (poor UX), and `redeem_invitation` requires the inviter to be an active member of the org — impossible for platform-created invitations.

1. Migration extends `account_invitations`: `platform_created boolean NOT NULL DEFAULT false`; `rbac_prepare_invitation` allows `membership_role='owner'` **only** when `platform_created` (bootstrap invitations carry no role/permissions/lines — owner gets everything).
2. `platform_manage` new action `invite_organization` (payload: `name`, `email`): creates the org (status active, `owner_user_id` NULL-ish placeholder handling — see implementation note), inserts an email-bound bootstrap invitation (7-day expiry, SHA-256 token hash), audits, returns the one-time invite link. Owner position stays vacant until redemption; the unique-owner index makes this race-safe.
   - Implementation note: `accounts.owner_user_id` is NOT NULL today — either the migration relaxes it to nullable (preferred; owner is assigned at redemption) or keeps a sentinel. Decide during implementation; nullable is cleaner and the column is barely used post-RBAC.
3. `redeem_invitation` extended: when `platform_created` + owner bootstrap → skip inviter-authority and permission-snapshot checks, require verified-email match (existing), insert owner membership, set `accounts.owner_user_id = auth.uid()`, audit.
4. Client flow: platform owner copies link → sends to client → client signs up/logs in → `/join/[token]` → redeem → lands in their new org as Owner → self-serve onboarding (embedded signup) from there.
5. Platform console UI: replace UUID-based create form with name + email form; show the generated one-time link once; keep the UUID flow as fallback for pending users. Invitations list gains platform-created bootstrap invites with revoke action.
6. v1 uses copy-link handoff (consistent with existing member invitations). Optional follow-up: server-side email via Supabase `auth.admin.inviteUserByEmail` or Resend — flagged, not committed.

### 3.3 Centralized line & credential management (hybrid)

1. **Org self-serve preserved**: `whatsapp.manage` permission + embedded signup + manual entry stay exactly as-is for org owners/admins.
2. **Connect on behalf**: achieved *through* workspace access — platform owner enters the client org workspace and uses the standard Settings onboarding UI. No duplicate embedded-signup plumbing; the existing onboarding route's `requirePermission('whatsapp.manage')` passes via the synthesized session, and its cross-org phone-claim conflict check already works. Zero new credential-handling code paths.
3. **Cross-org oversight**: extend `platform_read` lines model with `status`, `verified_name`, `waba_id`, `source`, `connected_at` — **never tokens** (access_token/verify_token stay encrypted and unreadable through every platform path).
4. **Revoke/disconnect centrally**: new POST `/api/platform/lines/disconnect` — platform-owner-only, reuses existing `disconnectWhatsAppNumber(db, accountId, configId)` with a service-role client (handles in-use marking + default reassignment), writes audit row, rate-limited. Platform console lines tab gets per-line Disconnect with confirm.
5. Suspension remains the nuclear option (already exists): suspended org → members lose all access, API keys stop working (already enforced by `has_permission` account-status check).

### 3.4 Production rollout (Phase 0)

Ordering is critical — the current main-branch app code requires RBAC RPCs that production lacks:

1. Fix `scripts/apply-rbac-staging.mjs` (expects 72 files ending 073; repo now has 73 files ending 074).
2. Re-rehearse full chain 060–074 on staging with production data copy; verify membership/line-grant outcomes.
3. Production backup (follow `docs/admin-document-delivery/backup-and-recovery.md` practice; encrypted export + verified restore).
4. Write `scripts/fold-personal-orgs.mjs` — dry-run by default, `--confirm` to execute: reassign `account_id` on all tenant rows belonging to the 'Adarsh Pandey' and 'Pratyaksh' orgs into 'Architech Labs' (per rehearsal data: ~1 pipeline + stages, 1 deal, 3 flows + 15 nodes, few profile memberships); move the two users' memberships into Architech Labs as owner-approved roles; remove the vacated org rows; row-count verification before/after. Operator reviews the dry-run output first. (Adarsh/Pratyaksh keep their logins — they become members of Architech Labs per the approved role decisions in `docs/rbac-implementation-plan.md`.)
5. Apply migrations 060–074 to production with the documented gates (`app.rbac.backfill_approved`, `app.rbac.viewer_users`/`no_line_users` JSON, `app.rbac.lockdown_approved`) — exact operator inputs from the rbac implementation plan doc.
6. Run the fold script; verify org list = { Architech Labs } + member roster correct.
7. `SELECT assign_platform_owner('<uuid>')` — **operator decision required at deploy time** (recommend the user, Pratyaksh; confirm before execution).
8. Deploy the current app build to Cloudflare (`npm run deploy`); smoke-test login, inbox, send, webhook.
9. `npm run db:pull` to regenerate the stale Drizzle schema (missing all RBAC tables today); commit.

### 3.5 New migrations (075+)

| File | Contents |
|---|---|
| `075_platform_workspace.sql` | `platform_org_session` table, `platform_enter_org`/`platform_exit_org` RPCs, `has_permission`/`can_access_line` owner branches, `get_rbac_context` synthesis with `impersonating` flag, `accounts.owner_user_id` nullable, audit write trigger function + attachments |
| `076_org_bootstrap_invites.sql` | `platform_created` on invitations, owner-bootstrap invitation shape, `platform_manage` action `invite_organization`, `redeem_invitation` platform path |

Both follow the established conventions: SECURITY DEFINER + `search_path=''`, REVOKE/GRANT discipline, gate checks on populated DBs, PGlite chain tests updated.

## 4. Files to create/modify

**New migrations**: `supabase/migrations/075_*.sql`, `076_*.sql` (+PGlite chain-test coverage in `src/lib/auth/rbac-migration-chain.test.ts`, `rbac-production-sql.test.ts`)

**New API routes**:
- `src/app/api/platform/workspace/route.ts` — POST enter / DELETE exit workspace
- `src/app/api/platform/lines/disconnect/route.ts` — platform line revocation

**Modified**:
- `src/components/rbac/platform-console.tsx` — enter-workspace buttons, email-based org creation, invitation link display, lines tab with disconnect
- `src/app/(dashboard)/dashboard-shell.tsx` — impersonation banner + exit; owner routing rules
- `src/app/platform/page.tsx`, `src/app/waiting/page.tsx` — routing adjustments for active-workspace owners
- `src/hooks/use-auth.tsx` — surface `impersonating` + workspace state
- `src/lib/auth/permission-model.ts` — `RbacSession` type gains `impersonating`
- `src/lib/whatsapp/send-message.ts` or send routes — application-layer audit hook when impersonating
- `src/types/index.ts` — align stale legacy type comments
- `scripts/apply-rbac-staging.mjs` — 074 fix
- `scripts/fold-personal-orgs.mjs` — new operator script
- `docs/rbac-foundation.md` + new `docs/platform-operations.md` runbook
- `src/db/schema.ts` — regenerated via `npm run db:pull` after migrations

**Unchanged (deliberately)**: webhook pipeline, broadcast queue, automations/flows/AI engines, public API keys, embedded signup core, all CRM feature logic. Service-role workers unaffected (bypass RLS, already account-scoped).

## 5. Verification

- [ ] PGlite full-chain migration test extended through 075/076 passes (`src/lib/auth/rbac-migration-chain.test.ts`)
- [ ] New RLS tests: platform owner CANNOT read tenant rows before workspace entry; CAN read/write after entry; access ends after exit; member isolation unchanged; suspended org blocks members but not owner workspace
- [ ] Bootstrap invitation tests: redeem creates exactly one owner; second redemption fails; email mismatch fails; non-platform owner invitations still rejected
- [ ] API route tests: workspace enter/exit auth, line disconnect auth/audit
- [ ] `npm run test`, `lint`, `typecheck`, production build
- [ ] Staging end-to-end: create org with email → redeem in fresh browser → onboard embedded signup (dry-run) → platform owner enters workspace → sends read/write → exits
- [ ] Production rollout checklist executed with backup verification

## 6. Risks & considerations

- **Ordering risk**: deploying current main before migrating production breaks the app — migration first, deploy immediately after, in one maintenance window
- **Superuser blast radius**: mitigated by explicit workspace entry, audit bracketing, singleton platform owner, and the fact that RLS owner-branch requires the active-org row
- **Audit coverage tradeoff**: browser SELECTs by the owner inside an entered workspace are not row-audited (impossible by construction) — accepted, documented
- **`has_permission` performance**: the owner branch adds one small EXISTS per statement; function already STABLE + per-statement evaluated; measure in staging rehearsal
- **Fold-in data correctness**: dry-run + row counts + operator confirmation; personal orgs hold very little data per rehearsal evidence
- **`accounts.owner_user_id` nullable** change is additive-safe; verify nothing depends on NOT NULL (grep during implementation)
- **Drizzle schema drift** already exists today — fixed as part of Phase 0, not optional
- Platform owner assignment is a one-time production operator decision — must be confirmed before execution

## 7. Suggested execution order

Phase 0 (rollout) → Phase 1 (workspace access) → Phase 2 (onboarding) → Phase 3 (line control) → Phase 4 (hardening). Phases 1–3 can be developed in one branch and deployed together after Phase 0 lands, since they're additive migrations + UI.
