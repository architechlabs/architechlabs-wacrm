-- Zero-permission "User" role backfill.
--
-- The members UI assigns new invitees an org-scoped role literally named
-- 'User' (account_id NOT NULL) so invitations start with zero permissions
-- until an admin grants access deliberately. Grandfathered organizations
-- never received that role: migration 062 only seeded shared presets
-- (account_id IS NULL) and 064 only created the migrated snapshots, so
-- invitations are unavailable in exactly the organizations that existed
-- before RBAC. This inserts the missing role for every organization that
-- lacks one; zero permissions is simply the absence of role_permissions
-- rows. Idempotent and safe to re-run.

INSERT INTO public.organization_roles (account_id, name, description)
SELECT a.id, 'User', 'Baseline member role with no permissions; grants are assigned deliberately by an administrator.'
FROM public.accounts a
WHERE NOT EXISTS (
  SELECT 1 FROM public.organization_roles r
  WHERE r.account_id = a.id AND lower(r.name) = 'user'
);
