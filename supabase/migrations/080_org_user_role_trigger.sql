-- Auto-provision the zero-permission User role for new organizations.
--
-- Migration 078 backfilled the role for organizations that existed at that
-- moment, but organization creation itself never provisioned it — every
-- org created since still lacks the baseline role and cannot use
-- invitations. This trigger closes the gap permanently; the backfill
-- below catches orgs created in the meantime (e.g. orgs created through
-- the signup path after 078 was applied). Zero permissions is simply the
-- absence of role_permissions rows.

CREATE OR REPLACE FUNCTION rbac_private.provision_user_role()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.organization_roles (account_id, name, description)
  VALUES (NEW.id, 'User', 'Baseline member role with no permissions; grants are assigned deliberately by an administrator.')
  ON CONFLICT DO NOTHING;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION rbac_private.provision_user_role() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS provision_user_role ON public.accounts;
CREATE TRIGGER provision_user_role
  AFTER INSERT ON public.accounts
  FOR EACH ROW EXECUTE FUNCTION rbac_private.provision_user_role();

INSERT INTO public.organization_roles (account_id, name, description)
SELECT a.id, 'User', 'Baseline member role with no permissions; grants are assigned deliberately by an administrator.'
FROM public.accounts a
WHERE NOT EXISTS (
  SELECT 1 FROM public.organization_roles r
  WHERE r.account_id = a.id AND lower(r.name) = 'user'
);
