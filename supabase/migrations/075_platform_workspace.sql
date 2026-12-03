-- Platform-owner workspace access. Additive only: no existing member,
-- organization, or policy behavior changes. The Platform Owner gains full
-- operational control inside one explicitly entered organization workspace at
-- a time; entry and exit are audited, and every helper branch requires the
-- active workspace row, so without an audited entry the Platform Owner has no
-- tenant access at all.

CREATE TABLE IF NOT EXISTS public.platform_org_session (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  entered_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.platform_org_session ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.platform_org_session FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.platform_org_session TO service_role;

-- The organization the calling user has actively entered as Platform Owner,
-- or NULL. Kept in rbac_private so no role can call it directly; the public
-- helpers below are the only consumers.
CREATE OR REPLACE FUNCTION rbac_private.platform_active_org()
RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.account_id FROM public.platform_org_session s
  WHERE s.user_id = (SELECT auth.uid())
$$;

-- Workspace entry. Suspended organizations are enterable on purpose: the
-- Platform Owner must be able to inspect and remediate suspended tenants.
CREATE OR REPLACE FUNCTION public.platform_enter_org(p_account uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  previous uuid;
BEGIN
  IF NOT public.is_platform_owner() THEN
    RAISE EXCEPTION 'Platform Owner required' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.accounts WHERE id = p_account) THEN
    RAISE EXCEPTION 'Organization not found' USING ERRCODE = '22023';
  END IF;
  SELECT account_id INTO previous FROM public.platform_org_session WHERE user_id = auth.uid();
  INSERT INTO public.platform_org_session(user_id, account_id)
  VALUES (auth.uid(), p_account)
  ON CONFLICT (user_id) DO UPDATE SET account_id = excluded.account_id, entered_at = now();
  INSERT INTO public.audit_log(account_id, actor_id, actor_kind, action, resource, details)
  VALUES (p_account, auth.uid(), 'platform_owner', 'platform.workspace_enter', 'platform_org_session',
    jsonb_build_object('account_id', p_account, 'previous_account_id', previous));
  RETURN jsonb_build_object('account_id', p_account);
END;
$$;

CREATE OR REPLACE FUNCTION public.platform_exit_org()
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  departed uuid;
BEGIN
  IF NOT public.is_platform_owner() THEN
    RAISE EXCEPTION 'Platform Owner required' USING ERRCODE = '42501';
  END IF;
  DELETE FROM public.platform_org_session WHERE user_id = auth.uid() RETURNING account_id INTO departed;
  IF departed IS NOT NULL THEN
    INSERT INTO public.audit_log(account_id, actor_id, actor_kind, action, resource, details)
    VALUES (departed, auth.uid(), 'platform_owner', 'platform.workspace_exit', 'platform_org_session',
      jsonb_build_object('account_id', departed));
  END IF;
  RETURN jsonb_build_object('account_id', departed);
END;
$$;

-- Tenant permission helper: unchanged member branch, plus a workspace branch.
-- The workspace branch deliberately does NOT require accounts.status =
-- 'active' so suspended tenants remain inspectable, and it never grants
-- platform_only keys (those stay reserved for platform-level RPCs).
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
  )
  OR (
    public.is_platform_owner()
    AND target_account_id IS NOT NULL
    AND target_account_id = rbac_private.platform_active_org()
    AND (
      line_id IS NULL
      OR EXISTS (
        SELECT 1 FROM public.whatsapp_config w WHERE w.id = line_id AND w.account_id = target_account_id
      )
    )
  );
$$;

CREATE OR REPLACE FUNCTION public.is_active_member(target_account_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.account_members m JOIN public.accounts a ON a.id = m.account_id
    WHERE m.account_id = target_account_id AND m.user_id = (SELECT auth.uid())
      AND m.status = 'active' AND a.status = 'active'
  )
  OR (
    public.is_platform_owner()
    AND target_account_id IS NOT NULL
    AND target_account_id = rbac_private.platform_active_org()
  );
$$;

-- Session synthesis. When the Platform Owner holds a workspace row, the
-- context describes the workspace organization with owner-tier shape and the
-- full non-platform permission set, so every existing client and server
-- permission check passes transparently. `impersonating` lets the UI banner
-- and the suspended-organization overrides distinguish synthesis from a real
-- membership. Without a workspace row the context is exactly as before.
CREATE OR REPLACE FUNCTION public.get_rbac_context()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  m public.account_members;
  a public.accounts;
  ws uuid;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501'; END IF;
  IF public.is_platform_owner() THEN
    ws := rbac_private.platform_active_org();
    IF ws IS NOT NULL THEN
      SELECT * INTO a FROM public.accounts WHERE id = ws;
      IF a.id IS NOT NULL THEN
        RETURN jsonb_build_object(
          'isPlatformOwner', true,
          'impersonating', true,
          'membership', jsonb_build_object(
            'account_id', a.id, 'user_id', auth.uid(), 'membership_role', 'owner',
            'role_id', NULL, 'status', 'active',
            'effective_permissions', (SELECT ARRAY(SELECT key FROM public.permissions WHERE NOT platform_only ORDER BY key))
          ),
          'account', jsonb_build_object(
            'id', a.id, 'name', a.name, 'status', a.status, 'owner_user_id', a.owner_user_id,
            'default_currency', a.default_currency
          ),
          'lineGrants', COALESCE((
            SELECT jsonb_agg(id) FROM public.whatsapp_config WHERE account_id = a.id
          ), '[]'::jsonb)
        );
      END IF;
    END IF;
  END IF;
  SELECT * INTO m FROM public.account_members WHERE user_id = auth.uid();
  IF m.user_id IS NOT NULL THEN SELECT * INTO a FROM public.accounts WHERE id = m.account_id; END IF;
  RETURN jsonb_build_object(
    'isPlatformOwner', public.is_platform_owner(),
    'impersonating', false,
    'membership', CASE WHEN m.user_id IS NULL THEN NULL ELSE jsonb_build_object(
      'account_id', m.account_id, 'user_id', m.user_id, 'membership_role', m.membership_role,
      'role_id', m.role_id, 'status', m.status,
      'effective_permissions', CASE WHEN m.status = 'active' AND a.status = 'active'
        THEN m.effective_permissions ELSE '{}'::text[] END
    ) END,
    'account', CASE WHEN a.id IS NULL THEN NULL ELSE jsonb_build_object(
      'id', a.id, 'name', a.name, 'status', a.status, 'owner_user_id', a.owner_user_id,
      'default_currency', a.default_currency
    ) END,
    'lineGrants', COALESCE((
      SELECT jsonb_agg(whatsapp_config_id) FROM public.member_line_grants
      WHERE user_id = auth.uid() AND account_id = m.account_id
    ), '[]'::jsonb)
  );
END;
$$;

-- Org-scoped read model behind the access-management UI. The workspace branch
-- only widens WHICH account the read targets; the per-resource permission
-- checks below are unchanged and still apply through has_permission.
CREATE OR REPLACE FUNCTION public.rbac_org_read(p_resource text, p_limit integer DEFAULT 100, p_offset integer DEFAULT 0)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  account uuid;
  result jsonb;
BEGIN
  SELECT account_id INTO account FROM public.account_members WHERE user_id = auth.uid();
  IF account IS NULL AND public.is_platform_owner() THEN
    account := rbac_private.platform_active_org();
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
            FROM public.member_permission_overrides o WHERE o.account_id = account AND o.user_id = m.user_id) AS overrides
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
          AND (public.has_permission(account, 'whatsapp.view') OR public.can_access_line(account, w.id))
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

-- Append-only audit of Platform Owner writes inside a workspace. Attached to
-- low-volume tenant tables only; the high-volume messages table is audited at
-- the application layer instead. Service-role and member writes skip in the
-- first line because auth.uid() is never the Platform Owner there. Row
-- contents are never recorded — table, operation, and row id only.
CREATE OR REPLACE FUNCTION rbac_private.audit_platform_write()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  org uuid;
  row_account uuid;
  row_id uuid;
BEGIN
  IF NOT public.is_platform_owner() THEN RETURN NULL; END IF;
  org := rbac_private.platform_active_org();
  IF org IS NULL THEN RETURN NULL; END IF;
  IF TG_OP = 'DELETE' THEN
    row_account := OLD.account_id;
    row_id := OLD.id;
  ELSE
    row_account := NEW.account_id;
    row_id := NEW.id;
  END IF;
  IF row_account IS DISTINCT FROM org THEN RETURN NULL; END IF;
  INSERT INTO public.audit_log(account_id, actor_id, actor_kind, action, resource, details)
  VALUES (row_account, auth.uid(), 'platform_owner', 'platform.workspace_write', TG_TABLE_NAME,
    jsonb_build_object('op', TG_OP, 'row_id', row_id));
  RETURN NULL;
END;
$$;

DO $$
DECLARE
  tbl text;
BEGIN
  FOR tbl IN SELECT unnest(ARRAY[
    'whatsapp_config', 'contacts', 'conversations', 'broadcasts',
    'message_templates', 'automations', 'flows', 'deals', 'pipelines'
  ])
  LOOP
    IF to_regclass('public.' || tbl) IS NOT NULL THEN
      EXECUTE format('DROP TRIGGER IF EXISTS rbac_platform_write_audit ON public.%I', tbl);
      EXECUTE format(
        'CREATE TRIGGER rbac_platform_write_audit AFTER INSERT OR UPDATE OR DELETE ON public.%I
           FOR EACH ROW EXECUTE FUNCTION rbac_private.audit_platform_write()', tbl);
    END IF;
  END LOOP;
END;
$$;

-- Bootstrap invitations (migration 076) create organizations before their
-- first owner exists, so the legacy ownership pointer must tolerate NULL.
-- The column remains maintained for every existing and transferred ownership.
ALTER TABLE public.accounts ALTER COLUMN owner_user_id DROP NOT NULL;

-- Privilege discipline, same pattern as migration 066.
DO $$
DECLARE fn regprocedure;
BEGIN
  FOR fn IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname IN ('platform_enter_org', 'platform_exit_org')
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres', fn);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', fn);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', fn);
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION rbac_private.platform_active_org() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION rbac_private.audit_platform_write() FROM PUBLIC, anon, authenticated, service_role;
