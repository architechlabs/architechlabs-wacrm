-- Additive RBAC storage and helpers. No backfill, legacy-policy rewrite,
-- profile synchronization, owner assignment, or end-user RPC cutover.
CREATE TABLE IF NOT EXISTS public.account_members (
  account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE RESTRICT,
  membership_role text NOT NULL CHECK (membership_role IN ('owner', 'admin', 'member')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'deactivated')),
  role_id uuid REFERENCES public.organization_roles(id) ON DELETE RESTRICT,
  effective_permissions text[] NOT NULL DEFAULT '{}',
  invited_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, user_id),
  CHECK (
    (membership_role IN ('owner', 'admin') AND role_id IS NULL)
    OR (membership_role = 'member' AND role_id IS NOT NULL)
  )
);
CREATE INDEX IF NOT EXISTS account_members_role_idx ON public.account_members (role_id);
CREATE INDEX IF NOT EXISTS account_members_admin_idx
  ON public.account_members (account_id, membership_role, status);
-- Exactly one Owner (Super Admin) per organization.
CREATE UNIQUE INDEX IF NOT EXISTS account_members_one_owner
  ON public.account_members (account_id) WHERE membership_role = 'owner';

CREATE TABLE IF NOT EXISTS public.member_permission_overrides (
  account_id uuid NOT NULL,
  user_id uuid NOT NULL,
  permission_key text NOT NULL REFERENCES public.permissions(key) ON DELETE RESTRICT,
  effect text NOT NULL CHECK (effect IN ('grant', 'deny')),
  PRIMARY KEY (account_id, user_id, permission_key),
  FOREIGN KEY (account_id, user_id) REFERENCES public.account_members(account_id, user_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS member_overrides_permission_idx
  ON public.member_permission_overrides (permission_key);

CREATE TABLE IF NOT EXISTS public.member_line_grants (
  account_id uuid NOT NULL,
  user_id uuid NOT NULL,
  whatsapp_config_id uuid NOT NULL,
  PRIMARY KEY (account_id, user_id, whatsapp_config_id),
  FOREIGN KEY (account_id, user_id) REFERENCES public.account_members(account_id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (account_id, whatsapp_config_id) REFERENCES public.whatsapp_config(account_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS member_line_grants_line_idx
  ON public.member_line_grants (account_id, whatsapp_config_id);

ALTER TABLE public.account_invitations
  ADD COLUMN IF NOT EXISTS role_id uuid REFERENCES public.organization_roles(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS membership_role text;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.account_invitations'::regclass AND conname = 'account_invitations_account_id_id_key'
  ) THEN
    ALTER TABLE public.account_invitations ADD CONSTRAINT account_invitations_account_id_id_key
      UNIQUE (account_id, id);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.account_invitations'::regclass AND conname = 'account_invitations_membership_shape'
  ) THEN
    -- Legacy rows may have neither new field until the gated backfill.
    ALTER TABLE public.account_invitations ADD CONSTRAINT account_invitations_membership_shape
      CHECK (
        (membership_role IS NULL AND role_id IS NULL)
        OR (membership_role IS NOT NULL AND (
          (membership_role = 'admin' AND role_id IS NULL)
          OR membership_role = 'member'
        ))
      );
  END IF;
END;
$$;

CREATE TABLE IF NOT EXISTS public.invitation_line_grants (
  account_id uuid NOT NULL,
  invitation_id uuid NOT NULL,
  whatsapp_config_id uuid NOT NULL,
  PRIMARY KEY (invitation_id, whatsapp_config_id),
  FOREIGN KEY (account_id, invitation_id) REFERENCES public.account_invitations(account_id, id) ON DELETE CASCADE,
  FOREIGN KEY (account_id, whatsapp_config_id) REFERENCES public.whatsapp_config(account_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS invitation_line_grants_line_idx
  ON public.invitation_line_grants (account_id, whatsapp_config_id);

CREATE OR REPLACE FUNCTION public.rbac_prepare_membership()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.account_id <> OLD.account_id OR NEW.user_id <> OLD.user_id) THEN
    RAISE EXCEPTION 'Membership identity cannot change; use an audited membership move'
      USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'INSERT' OR NEW.membership_role IS DISTINCT FROM OLD.membership_role
    OR NEW.status IS DISTINCT FROM OLD.status OR NEW.role_id IS DISTINCT FROM OLD.role_id
  THEN
    -- Serialize membership changes per organization. A real tuple update also
    -- makes stale REPEATABLE READ writers fail rather than lose the last Admin.
    UPDATE public.accounts SET updated_at = updated_at WHERE id = NEW.account_id;
    PERFORM pg_advisory_xact_lock(hashtextextended('rbac-user:' || NEW.user_id::text, 0));
  END IF;

  -- Dual role is allowed: the same account may be Platform Owner and hold an
  -- organization membership. Platform-level reads stay audited either way.
  IF NEW.role_id IS NOT NULL THEN
    PERFORM 1 FROM public.organization_roles
      WHERE id = NEW.role_id AND (account_id IS NULL OR account_id = NEW.account_id)
      FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Role must be a preset or belong to the same organization' USING ERRCODE = '23514';
    END IF;
  END IF;

  -- Never trust a caller-supplied cache, including a privileged backend caller.
  NEW.effective_permissions := ARRAY(
    SELECT p.key FROM public.permissions p
    WHERE NOT p.platform_only AND NEW.status = 'active'
      AND (
        NEW.membership_role IN ('owner', 'admin')
        OR (
          (
            EXISTS (SELECT 1 FROM public.role_permissions rp WHERE rp.role_id = NEW.role_id AND rp.permission_key = p.key)
            OR EXISTS (
              SELECT 1 FROM public.member_permission_overrides o
              WHERE o.account_id = NEW.account_id AND o.user_id = NEW.user_id
                AND o.permission_key = p.key AND o.effect = 'grant'
            )
          )
          AND NOT EXISTS (
            SELECT 1 FROM public.member_permission_overrides o
            WHERE o.account_id = NEW.account_id AND o.user_id = NEW.user_id
              AND o.permission_key = p.key AND o.effect = 'deny'
          )
        )
      )
    ORDER BY p.key
  );
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.rbac_lock_membership_delete()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  UPDATE public.accounts SET updated_at = updated_at WHERE id = OLD.account_id;
  RETURN OLD;
END;
$$;

CREATE OR REPLACE FUNCTION public.rbac_require_active_admin()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  target_account uuid;
  removed_admin boolean := false;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.membership_role = OLD.membership_role AND NEW.status = OLD.status THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'DELETE' THEN target_account := OLD.account_id;
  ELSE target_account := NEW.account_id;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    removed_admin := OLD.membership_role IN ('owner', 'admin') AND OLD.status = 'active';
  END IF;
  IF (removed_admin OR EXISTS (SELECT 1 FROM public.account_members WHERE account_id = target_account))
    AND NOT EXISTS (
      SELECT 1 FROM public.account_members
      WHERE account_id = target_account AND membership_role IN ('owner', 'admin') AND status = 'active'
    )
  THEN
    RAISE EXCEPTION 'Organization must retain at least one active Admin' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.rbac_guard_owner_membership()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  -- Dual role is allowed (the same account may be Platform Owner and an
  -- organization Owner/Admin/Member). The lock is retained so concurrent
  -- membership and ownership changes still serialize per user.
  PERFORM pg_advisory_xact_lock(hashtextextended('rbac-user:' || NEW.user_id::text, 0));
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.rbac_prepare_invitation()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  -- Derive the new discriminator while existing callers still write legacy role.
  NEW.membership_role := CASE WHEN NEW.role = 'admin' THEN 'admin' ELSE 'member' END;
  IF NEW.role_id IS NOT NULL AND (
    NEW.membership_role <> 'member' OR NOT EXISTS (
      SELECT 1 FROM public.organization_roles
      WHERE id = NEW.role_id AND (account_id IS NULL OR account_id = NEW.account_id)
    )
  ) THEN
    RAISE EXCEPTION 'Invitation role must be a member role in the same organization or a preset'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.rbac_guard_override()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.permissions WHERE key = NEW.permission_key AND platform_only
  ) THEN
    RAISE EXCEPTION 'Members cannot hold platform permissions' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.rbac_refresh_role_members()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    UPDATE public.account_members SET effective_permissions = '{}' WHERE role_id = OLD.role_id;
  END IF;
  IF TG_OP <> 'DELETE' THEN
    UPDATE public.account_members SET effective_permissions = '{}' WHERE role_id = NEW.role_id;
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.rbac_refresh_override_member()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    UPDATE public.account_members SET effective_permissions = '{}'
      WHERE account_id = OLD.account_id AND user_id = OLD.user_id;
  END IF;
  IF TG_OP <> 'DELETE' THEN
    UPDATE public.account_members SET effective_permissions = '{}'
      WHERE account_id = NEW.account_id AND user_id = NEW.user_id;
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.rbac_guard_registry_change()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NEW.key IS DISTINCT FROM OLD.key THEN
    RAISE EXCEPTION 'Permission keys are immutable' USING ERRCODE = '23514';
  END IF;
  IF NEW.platform_only AND (
    EXISTS (SELECT 1 FROM public.role_permissions WHERE permission_key = NEW.key)
    OR EXISTS (SELECT 1 FROM public.member_permission_overrides WHERE permission_key = NEW.key)
  ) THEN
    RAISE EXCEPTION 'Remove organization assignments before making a permission platform-only'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.rbac_refresh_registry_members()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  UPDATE public.account_members SET effective_permissions = '{}';
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS rbac_membership_prepare ON public.account_members;
CREATE TRIGGER rbac_membership_prepare BEFORE INSERT OR UPDATE ON public.account_members
  FOR EACH ROW EXECUTE FUNCTION public.rbac_prepare_membership();
DROP TRIGGER IF EXISTS rbac_membership_delete_lock ON public.account_members;
CREATE TRIGGER rbac_membership_delete_lock BEFORE DELETE ON public.account_members
  FOR EACH ROW EXECUTE FUNCTION public.rbac_lock_membership_delete();
DROP TRIGGER IF EXISTS rbac_membership_last_admin ON public.account_members;
CREATE CONSTRAINT TRIGGER rbac_membership_last_admin
  AFTER INSERT OR UPDATE OR DELETE ON public.account_members
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public.rbac_require_active_admin();
DROP TRIGGER IF EXISTS rbac_owner_membership_guard ON public.platform_owner;
CREATE TRIGGER rbac_owner_membership_guard BEFORE INSERT OR UPDATE ON public.platform_owner
  FOR EACH ROW EXECUTE FUNCTION public.rbac_guard_owner_membership();
DROP TRIGGER IF EXISTS rbac_invitation_prepare ON public.account_invitations;
CREATE TRIGGER rbac_invitation_prepare BEFORE INSERT OR UPDATE ON public.account_invitations
  FOR EACH ROW EXECUTE FUNCTION public.rbac_prepare_invitation();
DROP TRIGGER IF EXISTS rbac_override_guard ON public.member_permission_overrides;
CREATE TRIGGER rbac_override_guard BEFORE INSERT OR UPDATE ON public.member_permission_overrides
  FOR EACH ROW EXECUTE FUNCTION public.rbac_guard_override();
DROP TRIGGER IF EXISTS rbac_role_members_refresh ON public.role_permissions;
CREATE TRIGGER rbac_role_members_refresh AFTER INSERT OR UPDATE OR DELETE ON public.role_permissions
  FOR EACH ROW EXECUTE FUNCTION public.rbac_refresh_role_members();
DROP TRIGGER IF EXISTS rbac_override_member_refresh ON public.member_permission_overrides;
CREATE TRIGGER rbac_override_member_refresh AFTER INSERT OR UPDATE OR DELETE ON public.member_permission_overrides
  FOR EACH ROW EXECUTE FUNCTION public.rbac_refresh_override_member();
DROP TRIGGER IF EXISTS rbac_registry_guard ON public.permissions;
CREATE TRIGGER rbac_registry_guard BEFORE UPDATE ON public.permissions
  FOR EACH ROW EXECUTE FUNCTION public.rbac_guard_registry_change();
DROP TRIGGER IF EXISTS rbac_registry_members_refresh ON public.permissions;
CREATE TRIGGER rbac_registry_members_refresh AFTER INSERT OR UPDATE OR DELETE ON public.permissions
  FOR EACH STATEMENT EXECUTE FUNCTION public.rbac_refresh_registry_members();

CREATE OR REPLACE FUNCTION public.is_active_member(target_account_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.account_members m JOIN public.accounts a ON a.id = m.account_id
    WHERE m.account_id = target_account_id AND m.user_id = (SELECT auth.uid())
      AND m.status = 'active' AND a.status = 'active'
  );
$$;

CREATE OR REPLACE FUNCTION public.has_permission(target_account_id uuid, permission_key text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.account_members m
    JOIN public.accounts a ON a.id = m.account_id
    JOIN public.permissions p ON p.key = permission_key AND NOT p.platform_only
    WHERE m.account_id = target_account_id AND m.user_id = (SELECT auth.uid())
      AND m.status = 'active' AND a.status = 'active'
      AND (m.membership_role IN ('owner', 'admin') OR p.key = ANY(m.effective_permissions))
  );
$$;

CREATE OR REPLACE FUNCTION public.can_access_line(target_account_id uuid, line_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.account_members m JOIN public.accounts a ON a.id = m.account_id
    WHERE m.account_id = target_account_id AND m.user_id = (SELECT auth.uid())
      AND m.status = 'active' AND a.status = 'active'
      AND (
        (line_id IS NULL AND m.membership_role IN ('owner', 'admin'))
        OR (
          EXISTS (SELECT 1 FROM public.whatsapp_config w WHERE w.id = line_id AND w.account_id = target_account_id)
          AND (
            m.membership_role IN ('owner', 'admin')
            OR EXISTS (
              SELECT 1 FROM public.member_line_grants g
              WHERE g.account_id = target_account_id AND g.user_id = m.user_id AND g.whatsapp_config_id = line_id
            )
          )
        )
      )
  );
$$;

-- Trigger functions are not public RPCs. Pin ownership and revoke direct
-- execution, including Supabase's default grants on newly created functions.
DO $$
DECLARE
  fn regprocedure;
BEGIN
  FOR fn IN
    SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname IN (
      'rbac_prepare_membership', 'rbac_lock_membership_delete', 'rbac_require_active_admin',
      'rbac_guard_owner_membership', 'rbac_prepare_invitation', 'rbac_guard_override',
      'rbac_refresh_role_members', 'rbac_refresh_override_member',
      'rbac_guard_registry_change', 'rbac_refresh_registry_members',
      'is_active_member', 'has_permission', 'can_access_line'
    )
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres', fn);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', fn);
  END LOOP;
END;
$$;
GRANT EXECUTE ON FUNCTION public.is_active_member(uuid),
  public.has_permission(uuid, text), public.can_access_line(uuid, uuid)
  TO authenticated, service_role;

ALTER TABLE public.account_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.member_permission_overrides ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.member_line_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.invitation_line_grants ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.account_members, public.member_permission_overrides,
  public.member_line_grants, public.invitation_line_grants
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.account_members, public.member_permission_overrides,
  public.member_line_grants, public.invitation_line_grants TO authenticated, service_role;

DROP POLICY IF EXISTS rbac_members_read ON public.account_members;
CREATE POLICY rbac_members_read ON public.account_members FOR SELECT TO authenticated
  USING (
    (user_id = (SELECT auth.uid()) AND public.is_active_member(account_id))
    OR public.has_permission(account_id, 'members.view')
  );
DROP POLICY IF EXISTS rbac_overrides_read ON public.member_permission_overrides;
CREATE POLICY rbac_overrides_read ON public.member_permission_overrides FOR SELECT TO authenticated
  USING (
    (user_id = (SELECT auth.uid()) AND public.is_active_member(account_id))
    OR public.has_permission(account_id, 'members.view')
  );
DROP POLICY IF EXISTS rbac_line_grants_read ON public.member_line_grants;
CREATE POLICY rbac_line_grants_read ON public.member_line_grants FOR SELECT TO authenticated
  USING (
    (user_id = (SELECT auth.uid()) AND public.is_active_member(account_id))
    OR public.has_permission(account_id, 'members.view')
  );
DROP POLICY IF EXISTS rbac_invitation_grants_read ON public.invitation_line_grants;
CREATE POLICY rbac_invitation_grants_read ON public.invitation_line_grants FOR SELECT TO authenticated
  USING (public.has_permission(account_id, 'members.view'));
DROP POLICY IF EXISTS rbac_roles_read ON public.organization_roles;
CREATE POLICY rbac_roles_read ON public.organization_roles FOR SELECT TO authenticated
  USING (account_id IS NULL OR public.has_permission(account_id, 'members.view') OR EXISTS (
    SELECT 1 FROM public.account_members m WHERE m.user_id = (SELECT auth.uid())
      AND m.role_id = organization_roles.id AND public.is_active_member(m.account_id)
  ));
DROP POLICY IF EXISTS rbac_role_permissions_read ON public.role_permissions;
CREATE POLICY rbac_role_permissions_read ON public.role_permissions FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.organization_roles r WHERE r.id = role_id));
