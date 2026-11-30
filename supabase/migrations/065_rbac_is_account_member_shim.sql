CREATE OR REPLACE FUNCTION public.is_account_member(
  target_account_id uuid, min_role public.account_role_enum DEFAULT 'viewer'
) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.account_members m JOIN public.accounts a ON a.id = m.account_id
    WHERE m.user_id = (SELECT auth.uid()) AND m.account_id = target_account_id
      AND m.status = 'active' AND a.status = 'active'
      AND CASE min_role
        WHEN 'owner' THEN m.membership_role = 'admin' AND a.owner_user_id = m.user_id
        WHEN 'admin' THEN m.membership_role = 'admin'
        WHEN 'agent' THEN m.membership_role = 'admin' OR EXISTS (
          SELECT 1 FROM public.permissions p WHERE p.key = ANY(m.effective_permissions)
            AND p.action <> 'view' AND NOT p.platform_only
        )
        ELSE true
      END
  );
$$;
ALTER FUNCTION public.is_account_member(uuid, public.account_role_enum) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.is_account_member(uuid, public.account_role_enum) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_account_member(uuid, public.account_role_enum) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.rbac_sync_legacy_profile()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  UPDATE public.profiles SET account_id = NEW.account_id,
    account_role = CASE
      WHEN NEW.membership_role = 'admin' AND EXISTS (
        SELECT 1 FROM public.accounts a WHERE a.id = NEW.account_id AND a.owner_user_id = NEW.user_id
      ) THEN 'owner'::public.account_role_enum
      WHEN NEW.membership_role = 'admin' THEN 'admin'::public.account_role_enum
      WHEN EXISTS (
        SELECT 1 FROM public.permissions p WHERE p.key = ANY(NEW.effective_permissions) AND p.action <> 'view'
      ) THEN 'agent'::public.account_role_enum ELSE 'viewer'::public.account_role_enum END
  WHERE user_id = NEW.user_id;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.rbac_sync_legacy_profile() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS rbac_profile_compatibility ON public.account_members;
CREATE TRIGGER rbac_profile_compatibility AFTER INSERT OR UPDATE ON public.account_members
  FOR EACH ROW EXECUTE FUNCTION public.rbac_sync_legacy_profile();
