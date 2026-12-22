-- ============================================================
-- 099_call_recording_delete
--
-- Platform-controlled call-recording deletion:
--   * new `platform_controlled` permission flag — not inherited by
--     organization Owners/Admins, only granted per user by the
--     Platform Owner through the workspace permission matrix
--   * `platform_permission_grants` — explicit per-user grants
--   * `calls.delete_recordings` permission
--   * `platform_manage('set_platform_permission')` grant/revoke action
--   * `delete_call_recording` RPC — clears recording/export metadata
--     and appends an audit row (audio + Drive copy are removed by the
--     authenticated DELETE route before this RPC runs)
--
-- Idempotent — safe to re-run.
-- ============================================================

-- ------------------------------------------------------------
-- 1. Platform-controlled permission flag
-- ------------------------------------------------------------
ALTER TABLE public.permissions
  ADD COLUMN IF NOT EXISTS platform_controlled boolean NOT NULL DEFAULT false;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.permissions'::regclass
      AND conname = 'permissions_platform_controlled_shape'
  ) THEN
    ALTER TABLE public.permissions
      ADD CONSTRAINT permissions_platform_controlled_shape
      CHECK (NOT platform_controlled OR (NOT platform_only AND NOT delegable));
  END IF;
END;
$$;

-- ------------------------------------------------------------
-- 2. Explicit per-user platform grants
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.platform_permission_grants (
  account_id uuid NOT NULL,
  user_id uuid NOT NULL,
  permission_key text NOT NULL REFERENCES public.permissions(key) ON DELETE RESTRICT,
  granted_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  granted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, user_id, permission_key),
  FOREIGN KEY (account_id, user_id)
    REFERENCES public.account_members(account_id, user_id) ON DELETE CASCADE
);

ALTER TABLE public.platform_permission_grants ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.platform_permission_grants FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.platform_permission_grants TO service_role;

-- ------------------------------------------------------------
-- 3. Seed the platform-controlled permission
-- ------------------------------------------------------------
INSERT INTO public.permissions
  (key, module, action, name, description, delegable, platform_only, platform_controlled)
VALUES
  ('calls.delete_recordings', 'calls', 'delete_recordings', 'Delete Call Recordings',
   'Delete recorded WhatsApp voice calls and their Google Drive copies. Only the Platform Owner can grant this permission.',
   false, false, true)
ON CONFLICT (key) DO UPDATE SET
  name = EXCLUDED.name,
  description = EXCLUDED.description,
  delegable = EXCLUDED.delegable,
  platform_only = EXCLUDED.platform_only,
  platform_controlled = EXCLUDED.platform_controlled;

-- Platform-controlled rows are only visible to the Platform Owner.
DROP POLICY IF EXISTS rbac_registry_read ON public.permissions;
CREATE POLICY rbac_registry_read ON public.permissions FOR SELECT TO authenticated
  USING (
    NOT platform_only
    AND (NOT platform_controlled OR public.is_platform_owner())
  );

-- ------------------------------------------------------------
-- 4. Membership cache: platform-controlled keys require a grant row
-- ------------------------------------------------------------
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
    UPDATE public.accounts SET updated_at = updated_at WHERE id = NEW.account_id;
    PERFORM pg_advisory_xact_lock(hashtextextended('rbac-user:' || NEW.user_id::text, 0));
  END IF;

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
        CASE
          WHEN p.platform_controlled THEN EXISTS (
            SELECT 1 FROM public.platform_permission_grants g
            WHERE g.account_id = NEW.account_id AND g.user_id = NEW.user_id
              AND g.permission_key = p.key
          )
          WHEN NEW.membership_role IN ('owner', 'admin') THEN true
          ELSE (
            EXISTS (SELECT 1 FROM public.role_permissions rp WHERE rp.role_id = NEW.role_id AND rp.permission_key = p.key)
            OR EXISTS (
              SELECT 1 FROM public.member_permission_overrides o
              WHERE o.account_id = NEW.account_id AND o.user_id = NEW.user_id
                AND o.permission_key = p.key AND o.effect = 'grant'
            )
          ) AND NOT EXISTS (
            SELECT 1 FROM public.member_permission_overrides o
            WHERE o.account_id = NEW.account_id AND o.user_id = NEW.user_id
              AND o.permission_key = p.key AND o.effect = 'deny'
          )
        END
      )
    ORDER BY p.key
  );
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.rbac_refresh_platform_grant_member()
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

DROP TRIGGER IF EXISTS rbac_platform_grant_member_refresh ON public.platform_permission_grants;
CREATE TRIGGER rbac_platform_grant_member_refresh
  AFTER INSERT OR UPDATE OR DELETE ON public.platform_permission_grants
  FOR EACH ROW EXECUTE FUNCTION public.rbac_refresh_platform_grant_member();

-- ------------------------------------------------------------
-- 5. Guards: roles and overrides cannot carry platform-controlled keys
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rbac_guard_override()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.permissions
    WHERE key = NEW.permission_key AND platform_only
  ) THEN
    RAISE EXCEPTION 'Members cannot hold platform permissions' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.permissions
    WHERE key = NEW.permission_key AND platform_controlled
  ) THEN
    RAISE EXCEPTION 'Platform-controlled permissions cannot be overridden' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.rbac_guard_role_permission()
RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF TG_OP <> 'INSERT' AND EXISTS (
    SELECT 1 FROM public.organization_roles WHERE id = OLD.role_id AND account_id IS NULL
  ) THEN
    RAISE EXCEPTION 'Preset permissions are immutable' USING ERRCODE = '42501';
  END IF;
  IF TG_OP <> 'DELETE' THEN
    IF EXISTS (
      SELECT 1 FROM public.organization_roles WHERE id = NEW.role_id AND account_id IS NULL
    ) THEN
      RAISE EXCEPTION 'Preset permissions are immutable' USING ERRCODE = '42501';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.permissions WHERE key = NEW.permission_key AND platform_only
    ) THEN
      RAISE EXCEPTION 'Organization roles cannot hold platform permissions' USING ERRCODE = '23514';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.permissions WHERE key = NEW.permission_key AND platform_controlled
    ) THEN
      RAISE EXCEPTION 'Organization roles cannot hold platform-controlled permissions' USING ERRCODE = '23514';
    END IF;
    UPDATE public.organization_roles SET updated_at = updated_at WHERE id = NEW.role_id;
    RETURN NEW;
  END IF;
  UPDATE public.organization_roles SET updated_at = updated_at WHERE id = OLD.role_id;
  RETURN OLD;
END;
$$;

-- ------------------------------------------------------------
-- 6. Permission helper: owner/admin blanket excludes platform-controlled
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.has_permission(target_account_id uuid, permission_key text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT (
    rbac_private.platform_active_org() IS NULL
    AND EXISTS (
      SELECT 1 FROM public.account_members m
      JOIN public.accounts a ON a.id = m.account_id
      JOIN public.permissions p ON p.key = permission_key AND NOT p.platform_only
      WHERE m.account_id = target_account_id AND m.user_id = (SELECT auth.uid())
        AND m.status = 'active' AND a.status = 'active'
        AND (
          (m.membership_role IN ('owner', 'admin') AND NOT p.platform_controlled)
          OR p.key = ANY(m.effective_permissions)
        )
    )
  )
  OR (
    public.is_platform_owner()
    AND target_account_id IS NOT NULL
    AND target_account_id = rbac_private.platform_active_org()
    AND EXISTS (
      SELECT 1 FROM public.permissions p WHERE p.key = permission_key AND NOT p.platform_only
    )
  );
$$;

-- ------------------------------------------------------------
-- 7. Org read model: expose platform grants to the Platform Owner only
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rbac_org_read(p_resource text, p_limit integer DEFAULT 100, p_offset integer DEFAULT 0)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  account uuid;
  result jsonb;
BEGIN
  IF public.is_platform_owner() THEN
    account := rbac_private.platform_active_org();
  END IF;
  IF account IS NULL THEN
    SELECT account_id INTO account FROM public.account_members WHERE user_id = auth.uid();
  END IF;
  IF p_limit NOT BETWEEN 1 AND 200 OR p_offset NOT BETWEEN 0 AND 100000 THEN
    RAISE EXCEPTION 'Invalid pagination' USING ERRCODE = '22023';
  END IF;
  IF NOT public.has_permission(account, CASE WHEN p_resource = 'audit' THEN 'settings.view'
    WHEN p_resource = 'lines' THEN 'whatsapp.view' ELSE 'members.view' END)
    AND NOT (p_resource = 'lines' AND (public.has_permission(account, 'members.permissions') OR public.has_permission(account, 'members.invite'))) THEN
    RAISE EXCEPTION 'Permission denied' USING ERRCODE = '42501';
  END IF;
  CASE p_resource
    WHEN 'members' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x)), '[]') INTO result FROM (
        SELECT m.*, p.full_name, p.email, p.avatar_url,
          (SELECT COALESCE(jsonb_agg(g.whatsapp_config_id), '[]') FROM public.member_line_grants g
            WHERE g.account_id = account AND g.user_id = m.user_id) AS line_ids,
          (SELECT COALESCE(jsonb_agg(jsonb_build_object('permission_key', o.permission_key, 'effect', o.effect)), '[]')
            FROM public.member_permission_overrides o WHERE o.account_id = account AND o.user_id = m.user_id) AS overrides,
          CASE WHEN public.is_platform_owner() THEN COALESCE((
            SELECT jsonb_agg(g.permission_key ORDER BY g.permission_key)
            FROM public.platform_permission_grants g
            WHERE g.account_id = account AND g.user_id = m.user_id
          ), '[]'::jsonb) ELSE '[]'::jsonb END AS platform_grants
        FROM public.account_members m LEFT JOIN public.profiles p ON p.user_id = m.user_id
        WHERE m.account_id = account ORDER BY m.created_at, m.user_id LIMIT p_limit OFFSET p_offset
      ) x;
    WHEN 'roles' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x)), '[]') INTO result FROM (
        SELECT r.*, ARRAY(SELECT permission_key FROM public.role_permissions WHERE role_id = r.id ORDER BY permission_key) AS permissions
        FROM public.organization_roles r WHERE r.account_id = account OR r.account_id IS NULL
        ORDER BY r.account_id NULLS FIRST, r.name, r.id LIMIT p_limit OFFSET p_offset
      ) x;
    WHEN 'invitations' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x)), '[]') INTO result FROM (
        SELECT id, email, membership_role, role_id, expires_at, created_at, accepted_at, revoked_at
        FROM public.account_invitations WHERE account_id = account
        ORDER BY created_at DESC, id LIMIT p_limit OFFSET p_offset
      ) x;
    WHEN 'lines' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x)), '[]') INTO result FROM (
        SELECT id, phone_number_id, to_jsonb(w)->>'display_phone_number' AS display_phone_number
        FROM public.whatsapp_config w WHERE account_id = account
          AND (
            public.has_permission(account, 'members.permissions')
            OR public.has_permission(account, 'members.invite')
            OR public.has_permission(account, 'whatsapp.manage')
            OR public.can_access_line(account, w.id)
          )
        ORDER BY id LIMIT p_limit OFFSET p_offset
      ) x;
    WHEN 'audit' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x)), '[]') INTO result FROM (
        SELECT * FROM public.audit_log WHERE account_id = account ORDER BY created_at DESC, id LIMIT p_limit OFFSET p_offset
      ) x;
    ELSE RAISE EXCEPTION 'Unknown resource' USING ERRCODE = '22023';
  END CASE;
  RETURN result;
END;
$$;

-- ------------------------------------------------------------
-- 8. Platform manage: per-user platform-controlled permission grants
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.platform_manage(
  p_action text, p_account uuid DEFAULT NULL, p_target uuid DEFAULT NULL, p_payload jsonb DEFAULT '{}'
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  account uuid := p_account;
  invitation_id uuid;
  request_id uuid;
  target_account uuid;
  previous_setting text;
  user_role uuid;
BEGIN
  IF NOT public.is_platform_owner() THEN RAISE EXCEPTION 'Platform Owner required' USING ERRCODE = '42501'; END IF;
  IF jsonb_typeof(p_payload) <> 'object' OR octet_length(p_payload::text) > 8192 THEN
    RAISE EXCEPTION 'Invalid payload' USING ERRCODE = '22023';
  END IF;
  CASE p_action
    WHEN 'create_organization' THEN
      IF length(btrim(COALESCE(p_payload->>'name', ''))) NOT BETWEEN 1 AND 80 THEN
        RAISE EXCEPTION 'Invalid organization name' USING ERRCODE = '22023';
      END IF;
      IF p_target IS NULL
        OR NOT EXISTS (SELECT 1 FROM auth.users WHERE id = p_target)
        OR EXISTS (SELECT 1 FROM public.account_members WHERE user_id = p_target) THEN
        RAISE EXCEPTION 'Invalid initial owner' USING ERRCODE = '22023';
      END IF;
      INSERT INTO public.accounts(name, owner_user_id) VALUES (btrim(p_payload->>'name'), p_target) RETURNING id INTO account;
      INSERT INTO public.account_members(account_id, user_id, membership_role) VALUES (account, p_target, 'owner');
    WHEN 'invite_organization' THEN
      IF length(btrim(COALESCE(p_payload->>'name', ''))) NOT BETWEEN 1 AND 80 THEN
        RAISE EXCEPTION 'Invalid organization name' USING ERRCODE = '22023';
      END IF;
      IF COALESCE(p_payload->>'email', '') !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN
        RAISE EXCEPTION 'Invalid invitation email' USING ERRCODE = '22023';
      END IF;
      IF COALESCE(p_payload->>'token_hash', '') !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'Invalid invitation token' USING ERRCODE = '22023';
      END IF;
      INSERT INTO public.accounts(name, owner_user_id) VALUES (btrim(p_payload->>'name'), NULL) RETURNING id INTO account;
      INSERT INTO public.account_invitations(
        id, account_id, token_hash, membership_role, email, expires_at, created_by_user_id, permission_snapshot, platform_created
      ) VALUES (
        gen_random_uuid(), account, p_payload->>'token_hash', 'owner', lower(btrim(p_payload->>'email')),
        now() + interval '7 days', auth.uid(), '{}', true
      ) RETURNING id INTO invitation_id;
    WHEN 'revoke_invitation' THEN
      UPDATE public.account_invitations SET revoked_at = now()
      WHERE id = p_target AND accepted_at IS NULL AND revoked_at IS NULL;
      IF NOT FOUND THEN RAISE EXCEPTION 'Pending invitation not found' USING ERRCODE = '22023'; END IF;
      SELECT account_id INTO account FROM public.account_invitations WHERE id = p_target;
    WHEN 'status' THEN
      IF COALESCE(p_payload->>'status', '') NOT IN ('active', 'suspended') THEN
        RAISE EXCEPTION 'Invalid organization status' USING ERRCODE = '22023';
      END IF;
      UPDATE public.accounts SET status = p_payload->>'status' WHERE id = account;
      IF NOT FOUND THEN RAISE EXCEPTION 'Organization not found' USING ERRCODE = '22023'; END IF;
    WHEN 'appoint_admin' THEN
      PERFORM 1 FROM public.accounts WHERE id = account FOR UPDATE;
      INSERT INTO public.account_members(account_id, user_id, membership_role) VALUES (account, p_target, 'admin')
      ON CONFLICT (user_id) DO UPDATE SET membership_role = 'admin', role_id = NULL, status = 'active'
        WHERE account_members.account_id = account;
      IF NOT FOUND THEN RAISE EXCEPTION 'User belongs to another organization' USING ERRCODE = '23505'; END IF;
    WHEN 'admin_status' THEN
      IF COALESCE(p_payload->>'status', '') NOT IN ('active', 'member') THEN
        RAISE EXCEPTION 'Invalid member status' USING ERRCODE = '22023';
      END IF;
      PERFORM 1 FROM public.accounts WHERE id = account FOR UPDATE;
      IF p_payload->>'status' = 'active' THEN
        UPDATE public.account_members SET status = 'active'
        WHERE account_id = account AND user_id = p_target AND membership_role = 'admin';
        IF NOT FOUND THEN RAISE EXCEPTION 'Org Admin not found' USING ERRCODE = '22023'; END IF;
      ELSE
        SELECT id INTO user_role FROM public.organization_roles
        WHERE account_id = account AND lower(name) = 'user'
        ORDER BY created_at LIMIT 1;
        IF user_role IS NULL THEN
          INSERT INTO public.organization_roles(account_id, name, description)
          VALUES (account, 'User', 'Baseline member role with no permissions; grants are assigned deliberately by an administrator.')
          RETURNING id INTO user_role;
        END IF;
        UPDATE public.account_members
        SET membership_role = 'member', role_id = user_role, status = 'active'
        WHERE account_id = account AND user_id = p_target AND membership_role = 'admin';
        IF NOT FOUND THEN RAISE EXCEPTION 'Org Admin not found' USING ERRCODE = '22023'; END IF;
      END IF;
      SET CONSTRAINTS public.rbac_membership_last_admin IMMEDIATE;
      SET CONSTRAINTS public.rbac_membership_last_admin DEFERRED;
    WHEN 'registry' THEN
      INSERT INTO public.permissions(key, module, action, name, description, delegable, platform_only)
      VALUES (p_payload->>'key', p_payload->>'module', p_payload->>'action', p_payload->>'name',
        p_payload->>'description', (p_payload->>'delegable')::boolean, (p_payload->>'platform_only')::boolean)
      ON CONFLICT (key) DO UPDATE SET name = excluded.name, description = excluded.description,
        delegable = excluded.delegable, platform_only = excluded.platform_only;
    WHEN 'settings' THEN
      SELECT value INTO previous_setting FROM public.platform_settings WHERE key = p_payload->>'key';
      INSERT INTO public.platform_settings(key, value) VALUES (p_payload->>'key', p_payload->>'value')
      ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = now();
    WHEN 'request_waba_onboarding' THEN
      IF account IS NULL OR NOT EXISTS (SELECT 1 FROM public.accounts WHERE id = account) THEN
        RAISE EXCEPTION 'Organization not found' USING ERRCODE = '22023';
      END IF;
      IF COALESCE(p_payload->>'client_business_id', '') !~ '^[0-9]+$' THEN
        RAISE EXCEPTION 'Invalid client business id' USING ERRCODE = '22023';
      END IF;
      INSERT INTO public.waba_onboarding_requests(
        account_id, client_business_id, waba_name, contact_email, status, created_by
      ) VALUES (
        account,
        p_payload->>'client_business_id',
        NULLIF(btrim(COALESCE(p_payload->>'waba_name', '')), ''),
        NULLIF(lower(btrim(COALESCE(p_payload->>'contact_email', ''))), ''),
        'awaiting_meta_acceptance',
        auth.uid()
      ) RETURNING id INTO request_id;
    WHEN 'assign_waba_onboarding' THEN
      target_account := NULLIF(p_payload->>'account_id', '')::uuid;
      IF target_account IS NULL OR NOT EXISTS (SELECT 1 FROM public.accounts WHERE id = target_account) THEN
        RAISE EXCEPTION 'Organization not found' USING ERRCODE = '22023';
      END IF;
      UPDATE public.waba_onboarding_requests
      SET account_id = target_account, status = 'awaiting_number', updated_at = now()
      WHERE id = p_target AND status = 'unassigned';
      IF NOT FOUND THEN RAISE EXCEPTION 'Unassigned WABA request not found' USING ERRCODE = '22023'; END IF;
      account := target_account;
      request_id := p_target;
    WHEN 'cancel_waba_onboarding' THEN
      UPDATE public.waba_onboarding_requests
      SET status = 'cancelled', updated_at = now()
      WHERE id = p_target
        AND status IN ('awaiting_meta_acceptance', 'awaiting_number', 'unassigned');
      IF NOT FOUND THEN RAISE EXCEPTION 'Pending WABA request not found' USING ERRCODE = '22023'; END IF;
      SELECT account_id INTO account FROM public.waba_onboarding_requests WHERE id = p_target;
      request_id := p_target;
    WHEN 'set_platform_permission' THEN
      IF account IS NULL OR NOT EXISTS (SELECT 1 FROM public.accounts WHERE id = account) THEN
        RAISE EXCEPTION 'Organization not found' USING ERRCODE = '22023';
      END IF;
      IF rbac_private.platform_active_org() IS DISTINCT FROM account THEN
        RAISE EXCEPTION 'Enter the organization workspace first' USING ERRCODE = '42501';
      END IF;
      IF COALESCE(p_payload->>'permission_key', '') = ''
        OR NOT EXISTS (
          SELECT 1 FROM public.permissions
          WHERE key = p_payload->>'permission_key' AND platform_controlled
        ) THEN
        RAISE EXCEPTION 'Permission is not platform-controlled' USING ERRCODE = '22023';
      END IF;
      IF jsonb_typeof(p_payload->'granted') IS DISTINCT FROM 'boolean' THEN
        RAISE EXCEPTION 'granted must be a boolean' USING ERRCODE = '22023';
      END IF;
      IF p_target IS NULL OR NOT EXISTS (
        SELECT 1 FROM public.account_members
        WHERE account_id = account AND user_id = p_target
      ) THEN
        RAISE EXCEPTION 'Target member not found' USING ERRCODE = '22023';
      END IF;
      IF (p_payload->>'granted')::boolean THEN
        INSERT INTO public.platform_permission_grants
          (account_id, user_id, permission_key, granted_by)
        VALUES (account, p_target, p_payload->>'permission_key', auth.uid())
        ON CONFLICT (account_id, user_id, permission_key) DO UPDATE SET
          granted_by = EXCLUDED.granted_by,
          granted_at = now();
      ELSE
        DELETE FROM public.platform_permission_grants
        WHERE account_id = account
          AND user_id = p_target
          AND permission_key = p_payload->>'permission_key';
      END IF;
    ELSE RAISE EXCEPTION 'Unknown platform action' USING ERRCODE = '22023';
  END CASE;
  INSERT INTO public.audit_log(account_id, actor_id, actor_kind, action, resource, details)
  VALUES (account, auth.uid(), 'platform_owner', 'platform.' || p_action, 'platform',
    jsonb_build_object('target_id', COALESCE(invitation_id, p_target))
      || CASE WHEN request_id IS NOT NULL
          THEN jsonb_build_object('request_id', request_id) ELSE '{}'::jsonb END
      || CASE p_action
           WHEN 'create_organization' THEN jsonb_build_object('name', btrim(p_payload->>'name'))
           WHEN 'invite_organization' THEN jsonb_build_object(
             'name', btrim(p_payload->>'name'),
             'email', lower(btrim(p_payload->>'email')))
           WHEN 'status' THEN jsonb_build_object('status', p_payload->>'status')
           WHEN 'admin_status' THEN jsonb_build_object('status', p_payload->>'status')
           WHEN 'registry' THEN jsonb_build_object('key', p_payload->>'key', 'name', p_payload->>'name')
           WHEN 'settings' THEN jsonb_build_object(
             'key', p_payload->>'key',
             'value', p_payload->>'value',
             'previous_value', previous_setting)
           WHEN 'request_waba_onboarding' THEN jsonb_build_object(
             'client_business_id', p_payload->>'client_business_id',
             'waba_name', NULLIF(btrim(COALESCE(p_payload->>'waba_name', '')), ''),
             'contact_email', NULLIF(lower(btrim(COALESCE(p_payload->>'contact_email', ''))), ''))
           WHEN 'set_platform_permission' THEN jsonb_build_object(
             'permission_key', p_payload->>'permission_key',
             'granted', (p_payload->>'granted')::boolean)
           ELSE '{}'::jsonb
         END);
  RETURN jsonb_build_object('account_id', account, 'invitation_id', invitation_id, 'request_id', request_id);
END;
$$;

-- ------------------------------------------------------------
-- 9. Platform audit read: classify platform permission grants
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.platform_audit_read(
  p_account uuid DEFAULT NULL,
  p_limit integer DEFAULT 100,
  p_offset integer DEFAULT 0,
  p_search text DEFAULT NULL,
  p_actions text[] DEFAULT NULL,
  p_search_actions text[] DEFAULT NULL,
  p_actor_id uuid DEFAULT NULL,
  p_actor_kind text DEFAULT NULL,
  p_include_reads boolean DEFAULT false,
  p_from timestamptz DEFAULT NULL,
  p_to timestamptz DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  result jsonb;
  term text := NULLIF(btrim(COALESCE(p_search, '')), '');
BEGIN
  IF NOT public.is_platform_owner() THEN
    RAISE EXCEPTION 'Platform Owner required' USING ERRCODE = '42501';
  END IF;
  IF p_limit NOT BETWEEN 1 AND 200 OR p_offset NOT BETWEEN 0 AND 100000 THEN
    RAISE EXCEPTION 'Invalid pagination' USING ERRCODE = '22023';
  END IF;
  IF p_actor_kind IS NOT NULL AND p_actor_kind NOT IN ('member', 'platform_owner', 'system') THEN
    RAISE EXCEPTION 'Invalid actor kind' USING ERRCODE = '22023';
  END IF;
  IF length(COALESCE(p_search, '')) > 200 THEN
    RAISE EXCEPTION 'Search term too long' USING ERRCODE = '22023';
  END IF;
  IF COALESCE(array_length(p_actions, 1), 0) > 100
    OR COALESCE(array_length(p_search_actions, 1), 0) > 100 THEN
    RAISE EXCEPTION 'Invalid action filter' USING ERRCODE = '22023';
  END IF;

  WITH raw AS (
    SELECT
      a.id, a.account_id, a.actor_id, a.actor_kind, a.action, a.resource,
      a.row_count, a.details, a.created_at,
      COALESCE(
        NULLIF(btrim(p.full_name), ''),
        p.email,
        CASE a.actor_kind
          WHEN 'system' THEN 'System'
          WHEN 'platform_owner' THEN 'Platform Owner'
          ELSE NULL
        END
      ) AS actor_name,
      p.email AS actor_email,
      acc.name AS account_name,
      CASE
        WHEN a.action IN ('invite', 'revoke_invitation', 'invitation.redeemed',
                          'platform.invite_organization', 'platform.revoke_invitation') THEN 'invitation'
        WHEN a.action IN ('save_role', 'delete_role') THEN 'role'
        WHEN a.action IN ('platform.request_waba_onboarding', 'platform.assign_waba_onboarding',
                          'platform.cancel_waba_onboarding', 'platform.waba_provision') THEN 'waba_request'
        WHEN a.action = 'platform.line_disconnect' THEN 'line'
        WHEN a.action = 'platform.workspace_write' THEN 'record'
        WHEN a.action IN ('role', 'status', 'rename_member', 'remove_member', 'overrides', 'lines',
                          'transfer_ownership', 'platform.owner_assigned', 'platform.owner_transferred',
                          'platform.appoint_admin', 'platform.admin_status',
                          'platform.create_organization', 'platform.set_platform_permission') THEN 'user'
        ELSE NULL
      END AS target_kind,
      CASE
        WHEN a.action IN ('invite', 'revoke_invitation', 'invitation.redeemed',
                          'platform.invite_organization', 'platform.revoke_invitation')
          THEN rbac_private.audit_uuid(COALESCE(a.details->>'invitation_id', a.details->>'target_id'))
        WHEN a.action IN ('save_role', 'delete_role')
          THEN rbac_private.audit_uuid(a.details->>'target_id')
        WHEN a.action IN ('platform.request_waba_onboarding', 'platform.assign_waba_onboarding',
                          'platform.cancel_waba_onboarding', 'platform.waba_provision')
          THEN rbac_private.audit_uuid(COALESCE(a.details->>'request_id', a.details->>'target_id'))
        WHEN a.action = 'platform.line_disconnect'
          THEN rbac_private.audit_uuid(a.details->>'config_id')
        WHEN a.action = 'platform.workspace_write'
          THEN rbac_private.audit_uuid(a.details->>'row_id')
        WHEN a.action IN ('platform.owner_assigned', 'platform.owner_transferred')
          THEN rbac_private.audit_uuid(a.details->>'user_id')
        WHEN a.action IN ('role', 'status', 'rename_member', 'remove_member', 'overrides', 'lines',
                          'transfer_ownership', 'platform.appoint_admin', 'platform.admin_status',
                          'platform.create_organization', 'platform.set_platform_permission')
          THEN rbac_private.audit_uuid(a.details->>'target_id')
        ELSE NULL
      END AS target_uuid
    FROM public.audit_log a
    LEFT JOIN public.profiles p ON p.user_id = a.actor_id
    LEFT JOIN public.accounts acc ON acc.id = a.account_id
    WHERE (p_account IS NULL OR a.account_id = p_account)
      AND (p_from IS NULL OR a.created_at >= p_from)
      AND (p_to IS NULL OR a.created_at < p_to)
      AND (p_actor_id IS NULL OR a.actor_id = p_actor_id)
      AND (p_actor_kind IS NULL OR a.actor_kind = p_actor_kind)
  ),
  enriched AS (
    SELECT
      r.*,
      CASE r.target_kind
        WHEN 'invitation' THEN inv.email
        WHEN 'role' THEN rl.name
        WHEN 'waba_request' THEN COALESCE(NULLIF(btrim(wr.waba_name), ''), wr.client_business_id, 'WABA request')
        WHEN 'line' THEN CASE
          WHEN NULLIF(btrim(wc.verified_name), '') IS NOT NULL AND NULLIF(btrim(wc.display_phone_number), '') IS NOT NULL
            THEN btrim(wc.verified_name) || ' (' || btrim(wc.display_phone_number) || ')'
          ELSE COALESCE(NULLIF(btrim(wc.verified_name), ''), NULLIF(btrim(wc.display_phone_number), ''), wc.phone_number_id, 'WhatsApp line')
        END
        WHEN 'user' THEN COALESCE(NULLIF(btrim(tp.full_name), ''), tp.email)
        ELSE NULL
      END AS target_label,
      CASE r.target_kind
        WHEN 'user' THEN tp.email
        WHEN 'invitation' THEN inv.email
        ELSE NULL
      END AS target_email,
      r.target_uuid AS target_id,
      pn.names AS permission_names,
      ln.names AS line_names
    FROM raw r
    LEFT JOIN public.account_invitations inv ON inv.id = r.target_uuid AND r.target_kind = 'invitation'
    LEFT JOIN public.organization_roles rl ON rl.id = r.target_uuid AND r.target_kind = 'role'
    LEFT JOIN public.profiles tp ON tp.user_id = r.target_uuid AND r.target_kind = 'user'
    LEFT JOIN public.waba_onboarding_requests wr ON wr.id = r.target_uuid AND r.target_kind = 'waba_request'
    LEFT JOIN public.whatsapp_config wc ON wc.id = r.target_uuid AND r.target_kind = 'line'
    CROSS JOIN LATERAL (
      SELECT COALESCE(string_agg(DISTINCT perm.name, ' '), '') AS names
      FROM (
        SELECT jsonb_array_elements_text(CASE
          WHEN jsonb_typeof(r.details->'before'->'permissions') = 'array'
            THEN r.details->'before'->'permissions' ELSE '[]'::jsonb END) AS key
        UNION
        SELECT jsonb_array_elements_text(CASE
          WHEN jsonb_typeof(r.details->'after'->'permissions') = 'array'
            THEN r.details->'after'->'permissions' ELSE '[]'::jsonb END)
        UNION
        SELECT o.elem->>'permission_key' FROM jsonb_array_elements(CASE
          WHEN jsonb_typeof(r.details->'before'->'overrides') = 'array'
            THEN r.details->'before'->'overrides' ELSE '[]'::jsonb END) AS o(elem)
        UNION
        SELECT o.elem->>'permission_key' FROM jsonb_array_elements(CASE
          WHEN jsonb_typeof(r.details->'after'->'overrides') = 'array'
            THEN r.details->'after'->'overrides' ELSE '[]'::jsonb END) AS o(elem)
        UNION
        SELECT r.details->>'permission_key'
      ) keys
      JOIN public.permissions perm ON perm.key = keys.key
    ) pn
    CROSS JOIN LATERAL (
      SELECT COALESCE(string_agg(DISTINCT COALESCE(
        NULLIF(btrim(w.verified_name), ''),
        NULLIF(btrim(w.display_phone_number), ''),
        w.phone_number_id
      ), ' '), '') AS names
      FROM (
        SELECT jsonb_array_elements_text(CASE
          WHEN jsonb_typeof(r.details->'before'->'line_ids') = 'array'
            THEN r.details->'before'->'line_ids' ELSE '[]'::jsonb END) AS id
        UNION
        SELECT jsonb_array_elements_text(CASE
          WHEN jsonb_typeof(r.details->'after'->'line_ids') = 'array'
            THEN r.details->'after'->'line_ids' ELSE '[]'::jsonb END) AS id
      ) line_keys
      JOIN public.whatsapp_config w ON w.id = rbac_private.audit_uuid(line_keys.id)
    ) ln
  ),
  searched AS (
    SELECT
      e.*,
      lower(concat_ws(' ',
        e.actor_name, e.actor_email, e.account_name, e.action, e.resource,
        e.target_label, e.target_email, e.details::text, e.permission_names,
        e.line_names,
        CASE e.target_kind WHEN 'record' THEN e.resource ELSE NULL END
      )) AS haystack
    FROM enriched e
  ),
  base AS (
    SELECT * FROM searched
    WHERE term IS NULL
      OR strpos(haystack, lower(term)) > 0
      OR (p_search_actions IS NOT NULL AND action = ANY(p_search_actions))
  ),
  filtered AS (
    SELECT * FROM base
    WHERE (p_actions IS NULL OR action = ANY(p_actions))
      AND (p_include_reads OR action <> 'platform.read')
  ),
  paged AS (
    SELECT * FROM filtered
    ORDER BY created_at DESC, id
    LIMIT p_limit OFFSET p_offset
  ),
  counts AS (
    SELECT COALESCE(jsonb_object_agg(action, n), '{}'::jsonb) AS map
    FROM (SELECT action, count(*)::int AS n FROM base GROUP BY action) c
  ),
  actor_list AS (
    SELECT COALESCE(jsonb_agg(
      jsonb_build_object('id', id, 'kind', kind, 'name', name, 'email', email)
      ORDER BY kind, name
    ), '[]'::jsonb) AS list
    FROM (
      SELECT DISTINCT ON (a.actor_id, a.actor_kind)
        a.actor_id AS id,
        a.actor_kind AS kind,
        COALESCE(
          NULLIF(btrim(p.full_name), ''),
          p.email,
          CASE a.actor_kind
            WHEN 'system' THEN 'System'
            WHEN 'platform_owner' THEN 'Platform Owner'
            ELSE 'Unknown user'
          END
        ) AS name,
        p.email AS email
      FROM public.audit_log a
      LEFT JOIN public.profiles p ON p.user_id = a.actor_id
      WHERE (p_account IS NULL OR a.account_id = p_account)
        AND (p_from IS NULL OR a.created_at >= p_from)
        AND (p_to IS NULL OR a.created_at < p_to)
      ORDER BY a.actor_id, a.actor_kind, a.created_at DESC
    ) d
  )
  SELECT jsonb_build_object(
    'rows', COALESCE((
      SELECT jsonb_agg(to_jsonb(pg) ORDER BY pg.created_at DESC, pg.id)
      FROM (
        SELECT id, account_id, account_name, actor_id, actor_kind, actor_name, actor_email,
               action, resource, row_count, details, created_at,
               target_kind, target_id, target_label, target_email
        FROM paged
      ) pg
    ), '[]'::jsonb),
    'total', (SELECT count(*)::int FROM filtered),
    'action_counts', (SELECT map FROM counts),
    'actors', (SELECT list FROM actor_list),
    'line_labels', COALESCE((
      SELECT jsonb_object_agg(
        w.id::text,
        CASE
          WHEN NULLIF(btrim(w.verified_name), '') IS NOT NULL AND NULLIF(btrim(w.display_phone_number), '') IS NOT NULL
            THEN btrim(w.verified_name) || ' (' || btrim(w.display_phone_number) || ')'
          ELSE COALESCE(NULLIF(btrim(w.verified_name), ''), NULLIF(btrim(w.display_phone_number), ''), w.phone_number_id)
        END
      )
      FROM public.whatsapp_config w
    ), '{}'::jsonb),
    'role_labels', COALESCE((
      SELECT jsonb_object_agg(r.id::text, r.name)
      FROM public.organization_roles r
    ), '{}'::jsonb)
  ) INTO result;

  INSERT INTO public.audit_log(account_id, actor_id, actor_kind, action, resource, row_count, details)
  VALUES (p_account, auth.uid(), 'platform_owner', 'platform.read', 'audit',
    jsonb_array_length(result->'rows'),
    jsonb_build_object('rpc', 'platform_audit_read', 'limit', p_limit, 'offset', p_offset));
  RETURN result;
END;
$$;

-- ------------------------------------------------------------
-- 10. Delete recording metadata + audit (audio/Drive removed by route)
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.delete_call_recording(p_run_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  call_row public.voice_calls;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO call_row FROM public.voice_calls WHERE id = p_run_id;
  IF call_row.id IS NULL OR call_row.recording_path IS NULL THEN
    RAISE EXCEPTION 'Recording not found' USING ERRCODE = 'P0002';
  END IF;
  IF NOT public.has_permission(call_row.account_id, 'calls.delete_recordings') THEN
    RAISE EXCEPTION 'Permission denied' USING ERRCODE = '42501';
  END IF;

  UPDATE public.voice_calls
  SET recording_path = NULL,
      recording_mime = NULL,
      recording_size_bytes = NULL,
      recording_duration_seconds = NULL,
      recorded_by_user_id = NULL,
      recorded_at = NULL,
      export_status = NULL,
      export_provider = NULL,
      export_file_id = NULL,
      export_url = NULL,
      export_error = NULL,
      exported_at = NULL,
      updated_at = now()
  WHERE id = p_run_id AND account_id = call_row.account_id;

  INSERT INTO public.audit_log(account_id, actor_id, actor_kind, action, resource, details)
  VALUES (
    call_row.account_id,
    auth.uid(),
    CASE WHEN public.is_platform_owner() THEN 'platform_owner' ELSE 'member' END,
    'recording.delete',
    'voice_calls',
    jsonb_build_object(
      'run_id', p_run_id,
      'had_drive_export', call_row.export_file_id IS NOT NULL
    )
  );

  RETURN jsonb_build_object(
    'account_id', call_row.account_id,
    'recording_path', call_row.recording_path,
    'export_file_id', call_row.export_file_id
  );
END;
$$;

-- ------------------------------------------------------------
-- 11. Privilege discipline
-- ------------------------------------------------------------
DO $$
DECLARE fn regprocedure;
BEGIN
  FOR fn IN
    SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname IN (
      'rbac_prepare_membership', 'rbac_refresh_platform_grant_member',
      'rbac_guard_override', 'rbac_guard_role_permission',
      'has_permission', 'rbac_org_read', 'platform_manage',
      'platform_audit_read', 'delete_call_recording'
    )
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres', fn);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', fn);
  END LOOP;
END;
$$;

GRANT EXECUTE ON FUNCTION public.has_permission(uuid, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.rbac_org_read(text, integer, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.platform_manage(text, uuid, uuid, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.platform_audit_read(uuid, integer, integer, text, text[], text[], uuid, text, boolean, timestamptz, timestamptz) TO authenticated;
GRANT EXECUTE ON FUNCTION public.delete_call_recording(uuid) TO authenticated;
