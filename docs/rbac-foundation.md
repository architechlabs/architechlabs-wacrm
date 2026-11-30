# RBAC Foundation: Additive Schema

This branch implements the schema foundation, not the complete RBAC cutover.
No migration has been applied to the hosted Supabase project, and no production
owner, membership, line grant, or customer data has been changed.

## Implemented

| Migration                        | Objects                                                                                                                 |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `060_rbac_platform_owner.sql`    | Empty singleton owner table and identity helper                                                                         |
| `061_rbac_org_status_audit.sql`  | Organization status, guarded status changes, line composite key, append-only audit log                                  |
| `062_rbac_registry_roles.sql`    | Permission registry, four presets, custom roles, role permissions, immutability guards                                  |
| `063_rbac_membership_grants.sql` | Memberships, overrides, line grants, invitation additions, helpers, cache triggers and read policies on new RBAC tables |

`src/lib/auth/permission-registry.ts` defines the typed registry and preset
permission sets. The SQL seed is a migration snapshot, with exact parity tested
against the TypeScript registry. Platform keys are non-delegable and excluded
from organization roles and overrides. Initial organization permissions are
delegable; changing that metadata is a separate controlled registry decision.

Existing `requireRole`, profile membership, signup, account/invitation RPCs,
tenant RLS policies, UI, and API-key authentication stay unchanged. In
particular, adding `accounts.status` does **not** yet suspend legacy access:
the new helpers honor status, but the old authorization paths are not switched
to them in this phase.

## Database Safety Rules

- No direct client writes to the new RBAC tables, including permission caches.
  Internal trigger functions are not executable RPCs for client roles.
- Security-definer helpers use schema-qualified names with an empty
  `search_path`, and explicitly restricted execute privileges.
- A member's custom role must be in the same organization, or be a global
  preset. Admins have no role reference; Members must have one.
- Composite foreign keys prohibit cross-organization line grants for members
  and invitations.
- The database computes effective permissions rather than accepting a
  caller-supplied cache. Changes to roles, permissions, overrides and membership
  refresh it in the same transaction. Deny overrides take precedence.
- Line access and action permission are separate checks. A line grant alone
  never implies `inbox.send`.
- The new helpers confer no organization membership on the Platform Owner.
  Owner assignment rejects an existing organization membership, and membership
  creation rejects the assigned owner.
- The owner table stays empty. RPC-only tenant reads become an end-to-end
  guarantee only after the gated legacy-policy and membership cutover.
- Membership mutations serialize on the organization row, and a deferred
  constraint checks for an active Admin. An Admin handover can occur atomically;
  losing the final active Admin cannot commit. Concurrent PostgreSQL-session
  verification remains a staging requirement.
- Existing account-update permissions do not permit editing the new
  platform-only organization status column.

## Deletion and Retention

| Relationship                                            | Behavior                                 |
| ------------------------------------------------------- | ---------------------------------------- |
| Organization to memberships, custom roles, audit events | RESTRICT; no organization deletion in v1 |
| Auth user to membership or current Platform Owner       | RESTRICT; deactivate or transfer first   |
| Role to memberships or invitations                      | RESTRICT while referenced                |
| Registry key to role permissions or overrides           | RESTRICT while referenced                |
| Membership to overrides and line grants                 | CASCADE; derived access data             |
| Line or invitation to its grant rows                    | CASCADE; derived access data             |
| Role to its permission rows                             | CASCADE, subject to preset immutability  |
| Creator/inviter identity references                     | SET NULL                                 |
| Audit actor identity                                    | Immutable UUID, deliberately no auth FK  |

Audit rows cannot be updated, deleted, or truncated through normal table
operations. Their actor identifier survives auth-user deletion. No authenticated
audit-read policy is introduced yet; later audited RPCs and organization audit
authorization must provide the approved access model.

## Compatibility Details

- `account_invitations.membership_role` is additive and nullable for old rows.
  New or updated invitations derive Admin/Member from the still-required
  legacy `role`.
- Existing pending invitations are not backfilled here. Legacy Member invites
  may still have no `role_id` until the approved migration maps them to their
  exact migrated roles.
- Before dropping invitation `role`, update invitation RPCs to use the new
  discriminator and enforce the final Member-role requirements.
- Pending signup requires making `profiles.account_id` nullable and replacing
  profile initialization. Those changes belong to the later signup cutover.

## Verification

The PGlite SQL tests load the actual migrations against minimal existing-table
fixtures, including permissive Supabase-style default privileges. They check:

- Registry/preset parity and replay safety.
- No legacy profile, invitation, membership-helper or policy changes.
- Singleton owner, membership shape and organization isolation.
- Preset immutability and refusal to delete an assigned role.
- Cache recomputation, deny precedence and rejection of cache forgery.
- Line grants versus action permissions, including NULL and foreign lines.
- Legacy invitation compatibility and tenant-safe invitation grants.
- Last-Admin rejection and atomic Admin handover.
- Deactivation, suspension and new-table RLS.
- Denied direct writes and restricted helper execution.
- Audit immutability and actor-history retention.

```sh
npx vitest run src/lib/auth/rbac-schema-sql.test.ts
npm run typecheck
npm run lint
```

CI's existing migration job replays the complete chain on a disposable
Supabase database. Its schema verifier now checks the new tables, RLS and denied
client writes. Local fixture tests do not replace that full replay or real
Supabase JWT, Realtime, concurrency and baseline-access testing.

## Deliberately Deferred

The original local plan and schema map are unchanged. Its next gates still
require a backup, production-owner verification, a per-user access baseline,
staging rehearsal, and explicit approval of any dependent-row moves.

`supabase/ci/inspect-rbac-preflight.sql` is a read-only owner/count report for
Gate A. It has not been executed against production and is not a complete
authorization baseline.

Do not apply backfill or cutover migrations until those gates pass. Migrations
`064` onward, management/read RPCs, API/UI conversion, tenant policy rewrites,
and legacy-field removal are not implemented in this foundation.

The generated Drizzle schema still describes the previously introspected
database. Do not pull production merely to generate these new types: it has
not received these tables. Regenerate from the intended local/staging database
after applying and verifying the additive migrations there.
