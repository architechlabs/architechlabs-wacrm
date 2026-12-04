-- Workspace impersonation replaces the membership context.
--
-- Before this migration the platform-owner workspace was additive: the
-- member checks in has_permission / can_access_line / is_active_member
-- fired for the user's own organization even while impersonating another,
-- and rbac_org_read resolved the membership org first. A Platform Owner
-- who is also a member of a tenant org therefore saw their own org's data
-- inside every workspace they entered. While a workspace session is active
-- it now REPLACES the membership context entirely: the membership branch
-- is suppressed and all data resolution targets the workspace org. Non
-- platform-owners can never hold a session row, so their behavior is
-- unchanged either way.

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
        AND (m.membership_role IN ('owner', 'admin') OR p.key = ANY(m.effective_permissions))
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

CREATE OR REPLACE FUNCTION public.can_access_line(target_account_id uuid, line_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT (
    rbac_private.platform_active_org() IS NULL
    AND EXISTS (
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
  SELECT (
    rbac_private.platform_active_org() IS NULL
    AND EXISTS (
      SELECT 1 FROM public.account_members m JOIN public.accounts a ON a.id = m.account_id
      WHERE m.account_id = target_account_id AND m.user_id = (SELECT auth.uid())
        AND m.status = 'active' AND a.status = 'active'
    )
  )
  OR (
    public.is_platform_owner()
    AND target_account_id IS NOT NULL
    AND target_account_id = rbac_private.platform_active_org()
  );
$$;

-- rbac_org_read: the workspace session wins over membership. Body otherwise
-- verbatim from 077.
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
