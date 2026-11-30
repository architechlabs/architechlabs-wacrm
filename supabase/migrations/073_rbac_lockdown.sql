-- One-way signup/legacy-field cutover. Populated databases must explicitly
-- acknowledge a production backup, staging rehearsal and the soak period.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.profiles)
    AND current_setting('app.rbac.lockdown_approved', true) IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'RBAC lockdown requires the approved soak period and backup (app.rbac.lockdown_approved)';
  END IF;
END;
$$;
DROP TRIGGER IF EXISTS rbac_profile_compatibility ON public.account_members;
DROP FUNCTION IF EXISTS public.rbac_sync_legacy_profile();
DROP TRIGGER IF EXISTS enforce_profile_privilege_columns ON public.profiles;
ALTER TABLE public.profiles ALTER COLUMN account_id DROP NOT NULL;
ALTER TABLE public.profiles ALTER COLUMN account_role DROP NOT NULL;
DROP INDEX IF EXISTS public.idx_accounts_one_per_owner;
ALTER TABLE public.account_invitations ADD COLUMN IF NOT EXISTS legacy_role text;
UPDATE public.account_invitations SET legacy_role = role::text WHERE legacy_role IS NULL;
CREATE OR REPLACE FUNCTION public.rbac_prepare_invitation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NEW.membership_role IS NULL OR NEW.membership_role NOT IN ('admin', 'member')
    OR (NEW.membership_role = 'admin' AND NEW.role_id IS NOT NULL)
    OR (NEW.membership_role = 'member' AND (
      NEW.role_id IS NULL OR NOT EXISTS (
        SELECT 1 FROM public.organization_roles WHERE id = NEW.role_id AND (account_id IS NULL OR account_id = NEW.account_id)
      )
    )) THEN RAISE EXCEPTION 'Invalid invitation role' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END;
$$;
ALTER TABLE public.account_invitations DROP COLUMN role;

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.profiles(user_id, full_name, email)
  VALUES (NEW.id, COALESCE(NEW.raw_user_meta_data->>'full_name', ''), COALESCE(NEW.email, ''))
  ON CONFLICT (user_id) DO NOTHING;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.rbac_guard_profile_identity()
RETURNS trigger LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF current_user NOT IN ('postgres', 'service_role') AND (
    NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.account_id IS DISTINCT FROM OLD.account_id
  ) THEN RAISE EXCEPTION 'Profile identity cannot change directly' USING ERRCODE = '42501'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER rbac_profile_identity BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.rbac_guard_profile_identity();
REVOKE ALL ON FUNCTION public.rbac_guard_profile_identity() FROM PUBLIC, anon, authenticated, service_role;
-- Drop legacy RPCs before their referenced profile columns.
DROP FUNCTION IF EXISTS public.set_member_role(uuid, public.account_role_enum);
DROP FUNCTION IF EXISTS public.remove_account_member(uuid);
DROP FUNCTION IF EXISTS public.transfer_account_ownership(uuid);
DROP FUNCTION IF EXISTS public.enforce_profile_privilege_columns();
ALTER TABLE public.profiles DROP COLUMN IF EXISTS account_role, DROP COLUMN IF EXISTS role;
SELECT rbac_private.install('lockdown', 'profiles',
  'user_id = auth.uid() OR public.is_active_member(account_id)', 'false', 'user_id = auth.uid()', 'false');
-- Keep the active-organization pointer synchronized for legacy domain UI.
CREATE OR REPLACE FUNCTION public.rbac_sync_profile_account()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  UPDATE public.profiles SET account_id = NEW.account_id WHERE user_id = NEW.user_id;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.rbac_sync_profile_account() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER rbac_profile_account AFTER INSERT OR UPDATE ON public.account_members
  FOR EACH ROW EXECUTE FUNCTION public.rbac_sync_profile_account();
