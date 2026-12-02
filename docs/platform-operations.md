# Platform Operations Runbook

Operational guide for the multi-tenant organization management system added by
migrations `075_platform_workspace.sql` and `076_org_bootstrap_invites.sql`.
Read `docs/multi-tenant-organization-plan.md` for the full design rationale.

## Concepts

| Concept | Meaning |
| --- | --- |
| Platform Owner | Singleton super-admin (Architech Labs staff identity), stored in `platform_owner`. Not a member of any organization. |
| Workspace | An audited, database-backed session (`platform_org_session`) that temporarily grants the Platform Owner full operational access inside one organization. |
| Impersonation context | While a workspace is active, `get_rbac_context` synthesizes a full-permission owner-like membership for the target account. The response carries `impersonating: true`. |
| Bootstrap invitation | An email-bound invitation (`platform_created = true`) that creates the organization and its first Owner membership when redeemed. |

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

## Suspension lifecycle

- Suspend/reactivate from the console's Organizations tab, audited through
  `platform_manage`.
- A suspended organization's members lose all access immediately (RLS hard
  block), including realtime.
- The Platform Owner can still enter the workspace of a suspended org to
  inspect or remediate; the impersonation context deliberately overrides the
  suspension gate for the owner only.

## Deployment and rollout ordering

1. These migrations are additive. Apply `075` then `076` after the `060–074`
   chain, in order, with the rest of the migration chain. Nothing in 075/076
   touches legacy paths — pre-existing behavior is unchanged until the owner
   enters a workspace.
2. `scripts/apply-rbac-staging.mjs` now expects 75 migrations ending at `076`.
   Update the guard again when migrations are added.
3. After applying to the hosted database, regenerate Drizzle schema:
   `npm run db:pull` (see `docs/drizzle.md`). Never `drizzle-kit push`.
4. Production rollout of the whole chain follows the rehearsed procedure in
   `docs/rbac-implementation-plan.md`: backup, gated apply, fold legacy orgs
   with `scripts/fold-personal-orgs.mjs` (dry-run first), assign the platform
   owner, deploy.

## Verification

- `src/lib/auth/platform-workspace-sql.test.ts` — PGlite behavioral suite,
  11 tests covering: blocked before entry, reads after entry, impersonating
  context shape, full permissions, write auditing, `has_permission` owner
  branch, member isolation, blocked after exit, bootstrap invitation
  redemption, member invitation regression.
- `src/lib/auth/rbac-migration-chain.test.ts` — full-chain replay including
  075/076.

## Failure modes and recovery

| Symptom | Cause | Recovery |
| --- | --- | --- |
| Owner stuck inside dashboard with no exit | Banner hidden by a layout regression | `DELETE /api/platform/workspace` via curl, or close the session row in SQL |
| Workspace entry fails with "already active" | Previous exit crashed before closing | `DELETE /api/platform/workspace` first (idempotent), then re-enter |
| Invite link lost | Token is single-view by design | Create a new invitation; the old one is inert |
| Redeem fails "already a member" | Invitee already belongs to another org | They must leave/be removed first — one membership per user is invariant |
| Audit rows missing for an owner write | Table not in the audit trigger set | Check `075` trigger list; extend deliberately, not casually |
