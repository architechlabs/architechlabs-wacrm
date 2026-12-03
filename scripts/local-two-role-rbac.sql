-- LOCAL DEVELOPMENT ONLY. Do not run against production.
-- Converts the current organization containing test.admin@architechlabs.in
-- to the simplified two-tier RBAC model: one Admin plus User members.
-- Internally the existing owner/member tiers are reused; the UI labels them Admin/User.
BEGIN;
DO $$
DECLARE
  admin_user uuid;
  org uuid;
BEGIN
  SELECT id INTO admin_user FROM auth.users WHERE lower(email) = 'test.admin@architechlabs.in';
  IF admin_user IS NULL THEN
    RAISE EXCEPTION 'Local user test.admin@architechlabs.in does not exist';
  END IF;
  SELECT account_id INTO org FROM public.account_members WHERE user_id = admin_user;
  IF org IS NULL THEN
    RAISE EXCEPTION 'test.admin@architechlabs.in is not a member of an organization';
  END IF;

  -- Create or reuse a zero-permission organization role named User. The existing
  -- schema requires members to reference a role; unlike the preset Viewer role,
  -- this one intentionally grants nothing.
  INSERT INTO public.organization_roles(account_id, name, description, created_by)
  SELECT org, 'User', 'Zero-permission local User baseline', admin_user
  WHERE NOT EXISTS (
    SELECT 1 FROM public.organization_roles WHERE account_id = org AND name = 'User'
  );

  -- Demote everyone else to the simplified User tier.
  UPDATE public.account_members
  SET membership_role = 'member', role_id = (SELECT id FROM public.organization_roles WHERE account_id = org AND name = 'User' LIMIT 1)
  WHERE account_id = org AND user_id <> admin_user;

  -- Promote the initial Admin. The existing owner tier is the single full-access tier.
  UPDATE public.account_members
  SET membership_role = 'owner', role_id = NULL, status = 'active'
  WHERE account_id = org AND user_id = admin_user;

  UPDATE public.accounts SET owner_user_id = admin_user WHERE id = org;

  UPDATE public.account_members am
  SET role_id = (SELECT id FROM public.organization_roles WHERE account_id = org AND name = 'User' LIMIT 1)
  WHERE am.account_id = org AND am.membership_role = 'member';

  DELETE FROM public.role_permissions rp
  USING public.organization_roles r
  WHERE rp.role_id = r.id AND r.account_id = org AND r.name = 'User';

  -- Start the local simplified model from a clean per-user permission canvas.
  DELETE FROM public.member_permission_overrides WHERE account_id = org;
END $$;
COMMIT;
