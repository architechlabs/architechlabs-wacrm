# Platform Operations Runbook

Operational guide for the multi-tenant organization management system added by
migrations `075_platform_workspace.sql` and `076_org_bootstrap_invites.sql`,
plus the partner WABA onboarding flow from `087_partner_waba_onboarding.sql`.
Read `docs/multi-tenant-organization-plan.md` for the full design rationale.

## Concepts

| Concept | Meaning |
| --- | --- |
| Platform Owner | Super-admin (Architech Labs staff identity), stored in `platform_owner` (migration 107 allows more than one owner; each row is a user_id). Not a member of any organization. |
| Workspace | An audited, database-backed session (`platform_org_session`) that temporarily grants the Platform Owner full operational access inside one organization. |
| Impersonation context | While a workspace is active, `get_rbac_context` synthesizes a full-permission owner-like membership for the target account. The response carries `impersonating: true`. |
| Bootstrap invitation | An email-bound invitation (`platform_created = true`) that creates the organization and its first Owner membership when redeemed. |

## Platform Owner accounts

Since migration 107 (`107_multi_platform_owner.sql`) `platform_owner` holds
one row per owner (primary key `user_id`) instead of a single singleton row.
Management is service_role-only and audited:

| Function | Effect |
| --- | --- |
| `assign_platform_owner(user_id)` | Add an owner (idempotent). Audited as `platform.owner_assigned`. |
| `transfer_platform_owner(user_id)` | Make this user the **sole** owner (replaces any others). Callable by a Platform Owner or service_role. Audited as `platform.owner_transferred`. |
| `remove_platform_owner(user_id)` | Remove one owner; refuses to remove the last remaining owner. Audited as `platform.owner_removed`. |

The owner list is enforced per `user_id` by `is_platform_owner()`, so multiple
owners work everywhere (console, workspace entry, audit trail). Owners are
excluded from the Pending users list and hold no organization membership.

## Workspace access

### Entering

Platform console (`/platform`) → Organizations → **Enter workspace**, or:

```
POST /api/platform/workspace { "account_id": "<uuid>" }
```

Effects, all enforced in the database:

- Exactly one workspace per owner at a time (partial unique index on
  `platform_org_session`).
- Entry is recorded in `audit_log` (`platform.workspace_enter`) and the session
  row itself keeps `entered_at` / `entered_by`.
- While active, `has_permission` / `can_access_line` return true for the owner
  inside the target account only. All other accounts and all other users are
  unaffected.
- The owner can enter a **suspended** organization — inspection and remediation
  are the point. Real members remain blocked from suspended orgs.
- The dashboard shows a persistent amber banner ("Viewing X as Platform Owner")
  with an **Exit workspace** action.

### Exiting

Dashboard banner → **Exit workspace**, or:

```
DELETE /api/platform/workspace
```

Exit is audited (`platform.workspace_exit`), the session row is closed, and
tenant access ends immediately — verified by the PGlite suite: the owner cannot
even SELECT tenant rows after exit.

### Managing organization permissions

Inside an active workspace the Platform Owner can manage the organization's
permissions from Settings → User Permissions and Settings → Members, at the
same tier as the organization Owner:

- per-user permission overrides (grant / deny) and WhatsApp line grants
- role changes (`role`), role editing (`save_role`, `delete_role`), ownership
  transfer (`transfer_ownership`)
- member rename / deactivate / remove, and member invitations (`invite`,
  `revoke_invitation`) — invitations created by the Platform Owner are
  redeemable by the invitee

These go through `rbac_manage` (migration 109 adds the Platform Owner branch
in `rbac_private.can_delegate` and Owner-tier handling in `rbac_manage`) and
the audit row records `actor_kind = 'platform_owner'`. `platform_only` and
`platform_controlled` permissions (`calls.delete_recordings`) are still
rejected by `can_delegate` — those stay on their dedicated platform paths
(`platform_manage('set_platform_permission')` in the same matrix). Without an
active workspace `has_permission` denies every `rbac_manage` call for the
Platform Owner.

### What is audited

- Workspace entry and exit (who, when, which org).
- Every INSERT/UPDATE/DELETE the owner makes inside the workspace on audited
  tables (`contacts`, `conversations`, `broadcasts`, `deals`, `pipelines`,
  `automations`, `flows`, `whatsapp_config`, plus the RBAC tables), via the
  `audit_workspace_write` trigger with `actor_kind = 'platform_owner'`.
- Message sends are covered transitively: every send updates the parent
  conversation row (`last_message_text` preview), which fires the workspace
  write trigger. A deliberate v1 trade-off — per-message rows would multiply
  audit volume by orders of magnitude for the same operational evidence.

## Onboarding a client organization

1. Platform console → Organizations → fill **Organization name** and
   **Client owner email** → **Create & invite owner**.
2. The console shows a one-time `/join/<token>` link. Copy and send it to the
   client through a trusted channel. The link:
   - is shown exactly once (only the SHA-256 hash reaches the database);
   - expires in 7 days;
   - is bound to the invitee's email — another signed-in user cannot redeem it.
3. The invitee opens the link, signs up or signs in with that email, and
   confirms. Redemption (`redeem_invitation`) atomically:
   - creates the organization (name immutable snapshot from the invitation),
   - creates the invitee's Owner membership,
   - marks the invitation used. Replay is impossible.
4. The new organization starts empty: no lines, no contacts, no templates.
   The client owner/admin onboards their own WhatsApp lines via Embedded
   Signup in Settings, or you connect lines for them inside their workspace.

Operational notes:

- Invitations are visible in the console's **Invitations** read model
  (status, expiry, email — never the token).
- Expired or wrong invitations cannot be re-sent; revoke is implicit (unused
  invitations are inert) — simply create a fresh one.
- The legacy "create with an existing pending user UUID" path
  (`create_organization`) still exists behind the details toggle for recovery
  scenarios.

## Assigning a signed-up user to an existing organization

Signing up at `/signup` only creates a profile row — no organization or
membership. Such users land on `/waiting` ("Waiting for your organization")
and show up in the console's **Pending users** read model.

To allot a pending user to an organization that already exists:

1. Platform console → **Pending users**.
2. On the user's row, pick the **organization** and the **access** level:
   - **Organization Admin** — full admin of the organization;
   - **User (no permissions)** — a regular member on the organization's
     baseline `User` role (zero permissions until the org's admin grants
     more in Settings → Organization Access).
3. Click **Assign** and confirm.

What happens under the hood (`platform_manage('assign_member')`, migration
106):

- inserts the `account_members` row; the membership triggers compute
  `effective_permissions` and sync `profiles.account_id`;
- emits an audited `platform.assign_member` event (the audit trail resolves
  the user as the target);
- the user disappears from **Pending users** and appears in the
  organization's **Members** list.

The user picks up the new organization on their next sign-in (or by clicking
**Check membership** on `/waiting`). Notes:

- A user can belong to only one organization (`account_members.user_id` is
  unique): assigning someone who already belongs to another organization is
  rejected (`User belongs to another organization`), as is re-assigning a
  current member.
- Line grants are not set here — an organization admin grants WhatsApp lines
  in Settings → Organization Access.
- Users who signed up but have not verified their email can be assigned, but
  can only sign in after verifying.
- The Members tab's **Appoint an organization Admin** card remains for
  upgrading an existing member to Admin.

## Centralized line control

- **Connect on behalf**: enter the client's workspace, then use the normal
  Settings → WhatsApp onboarding (Embedded Signup or manual). Everything is
  scoped to their account automatically because the impersonation context is a
  full-permission session in that account.
- **Disconnect/revoke**: Platform console → Lines → **Disconnect** — works
  without entering the workspace (abuse-response path). Uses the same
  semantics as member-facing disconnect: unused lines are deleted; in-use
  lines are marked `disconnected` and the default line is reassigned. The
  action is audited through `platform_log_line_disconnect`.
- Encrypted access tokens are never exposed to the platform console — line
  listings show metadata only.

## WABA onboarding and number auto-provisioning

Two mechanisms keep `whatsapp_config` in sync with what Meta actually has,
so operators never copy `phone_number_id` / WABA IDs by hand:

### Webhook-driven sync (all connected WABAs)

Once a WABA is subscribed to the app, Meta delivers events for **every**
number on it. `src/lib/whatsapp/waba-number-sync.ts` reconciles the WABA's
number list (`GET /{waba}/phone_numbers`) against `whatsapp_config`:

- **Triggers**: `account_update` webhook events (`PHONE_NUMBER_ADDED`,
  defensive parsing), the first messaging/coexistence event for an
  unrecognized `phone_number_id` on a known WABA (`entry.id`), and the
  manual **Sync numbers from Meta** button in Settings → WhatsApp
  (`POST /api/whatsapp/numbers/sync`).
- **Token model**: one WABA-scoped token covers all its numbers — the new
  row copies the sibling row's encrypted token ciphertext verbatim.
- **New rows** get `source = 'auto'`, the account/user of the donor row,
  and go through the same `/register` + SMB-sync path as Embedded Signup
  (PIN optional — 2FA-protected numbers land `disconnected` with
  `last_registration_error` for the existing PIN UI to finish).
- **Idempotent**: per-WABA 5-minute cooldown on webhook-driven attempts;
  unique constraints make concurrent syncs safe.
- **Removals**: `PHONE_NUMBER_REMOVED` / `PARTNER_REMOVED` mark rows
  `disconnected` (never delete — conversations hold FK references).

One-time Meta-side step: subscribe the **`account_update`** webhook field
in the App Dashboard (same place as the message/template fields). Until
then, provisioning still works via the messaging-path rescue — the field
only makes it immediate and adds removal events.

### Partner-initiated WABA onboarding (brand-new client WABAs)

For a client WABA that doesn't exist in the CRM yet, webhooks alone can't
bootstrap it (no token or account to map to). The partner flow:

1. **Platform console → WABA onboarding → Record request**: target org,
   the client's Business Portfolio ID, optional WABA name/contact email.
   Row lands as `awaiting_meta_acceptance`.
2. **Manual Meta step** (no API exists): in Meta Business Suite, request
   the WABA for the client's business portfolio.
3. Client accepts → Meta fires `account_update` `PARTNER_ADDED` /
   `PARTNER_APP_INSTALLED` with `waba_info.{waba_id, owner_business_id}`.
   The webhook stamps the request, subscribes the WABA to the app, and
   provisions every number into the target org using
   **`META_SYSTEM_USER_TOKEN`** — a system-user token on the partner
   business portfolio with `whatsapp_business_management` +
   `whatsapp_business_messaging`. Rows get `source = 'partner_onboarding'`.
4. If the client adds numbers later, the same auto-sync picks them up.

Console actions on each request row:

- **Assign & provision** — for `unassigned` WABAs Meta reported that no
  console request claimed (matched later by Business Portfolio ID).
- **Provision now / Re-sync numbers** — runs the sync immediately instead
  of waiting for the next Meta event (`POST
  /api/platform/waba-onboarding/provision`).
- **Cancel** — pending requests only.

If `META_SYSTEM_USER_TOKEN` is unset, partner requests still record and
track, but provisioning returns a clear error until the secret is deployed
(`npm run setup:production` — worker deploys use `--keep-vars`, so secrets
never auto-update). Embedded Signup onboarding is unaffected.

`waba_onboarding_requests` is platform-console state only: RLS enabled with
no member policies; all access via the `platform_manage` / `platform_read`
RPCs or the service role.

## Suspension lifecycle

- Suspend/reactivate from the console's Organizations tab, audited through
  `platform_manage`.
- A suspended organization's members lose all access immediately (RLS hard
  block), including realtime.
- The Platform Owner can still enter the workspace of a suspended org to
  inspect or remediate; the impersonation context deliberately overrides the
  suspension gate for the owner only.

## Audit trail

The Platform Console's **Governance → Audit trail** tab is a plain-language
activity feed backed by `platform_audit_read` (migration 094).

- **Human-readable rows.** `src/lib/platform/audit-presentation.ts` turns every
  action code into a sentence with the actor's name, organization, resolved
  target (user, invitation, role, WhatsApp line, WABA request), and a
  before/after "What changed" list. Raw action codes, UUIDs and `details` JSON
  stay behind a collapsible **Technical details** section.
- **Filters.** Search (names, emails, organizations, targets, permission names,
  line labels and action synonyms), category chips with counts (All activity,
  People & access, Organizations, WhatsApp, Workspace activity, Platform
  settings, Page views), person, date range, and the existing organization
  scope.
- **Page views are hidden from All activity.** Routine `platform.read` rows are
  still written to `audit_log` and appear under the **Page views** category.
- **Workspace sessions are grouped.** Consecutive
  `platform.workspace_enter` / `platform.workspace_write` /
  `platform.workspace_exit` rows for the same actor and organization (within
  30 minutes) collapse into a session card with expandable child events.
- **Richer future details.** Migration 094 also extends `platform_manage`'s
  audit details for status changes, global settings (including previous value),
  the permission registry, organization creation/invitation, and WABA requests.
  Historical rows without those keys fall back to generic wording.
- **Read model.** `GET /api/platform/audit` is Platform Owner only and calls
  `platform_audit_read` (SECURITY DEFINER, owner-gated). Enrichment only exposes
  metadata already visible to the Platform Owner; line access/verify tokens are
  never selected. Each audit read is itself logged as `platform.read` with
  `resource = 'audit'`.
- **Deployment order:** apply migration `094_platform_audit_activity.sql` before
  deploying the console change; the Audit trail tab calls the new RPC.

## Deployment and rollout ordering

1. These migrations are additive. Apply `075` then `076` after the `060–074`
   chain, in order, with the rest of the migration chain. `086` (WABA source
   values) and `087` (partner onboarding table + RPC extensions) are equally
   additive and safe to apply in chain order. Nothing in 075/076/086/087
   touches legacy paths — pre-existing behavior is unchanged until the owner
   enters a workspace or a WABA event arrives.
2. `scripts/apply-rbac-staging.mjs` now expects 86 migrations ending at `087`.
   Update the guard again when migrations are added.
3. After applying to the hosted database, regenerate Drizzle schema:
   `npm run db:pull` (see `docs/drizzle.md`). Never `drizzle-kit push`.
4. Production rollout of the whole chain follows the rehearsed procedure in
   `docs/rbac-implementation-plan.md`: backup, gated apply, fold legacy orgs
   with `scripts/fold-personal-orgs.mjs` (dry-run first), assign the platform
   owner, deploy.

## Verification

- `src/lib/auth/platform-workspace-sql.test.ts` — PGlite behavioral suite,
  20 tests covering: blocked before entry, reads after entry, impersonating
  context shape, full permissions, write auditing, `has_permission` owner
  branch, member isolation, blocked after exit, bootstrap invitation
  redemption, member invitation regression, and the migration-094
  `platform_audit_read` enrichment/filters/pagination/read-logging plus richer
  `platform_manage` audit details.
- `src/lib/auth/rbac-migration-chain.test.ts` — full-chain replay including
  075/076/090/094.
- `src/lib/platform/audit-presentation.test.ts` — plain-language copy,
  permission/line/role diffs, workspace grouping, search synonyms and date
  ranges.
- `src/app/api/platform/audit/route.test.ts` — route validation, owner gating,
  category/search mapping and error mapping.
- `src/components/rbac/platform-audit-trail.test.tsx` — static-render checks
  that cards show readable copy and keep raw identifiers behind Technical
  details, plus grouped workspace session rendering.

## Failure modes and recovery

| Symptom | Cause | Recovery |
| --- | --- | --- |
| Owner stuck inside dashboard with no exit | Banner hidden by a layout regression | `DELETE /api/platform/workspace` via curl, or close the session row in SQL |
| Workspace entry fails with "already active" | Previous exit crashed before closing | `DELETE /api/platform/workspace` first (idempotent), then re-enter |
| Invite link lost | Token is single-view by design | Create a new invitation; the old one is inert |
| Redeem fails "already a member" | Invitee already belongs to another org | They must leave/be removed first — one membership per user is invariant |
| Audit rows missing for an owner write | Table not in the audit trigger set | Check `075` trigger list; extend deliberately, not casually |
