-- Line visibility driven by grants, not by view permissions.
--
-- Before this migration, two surfaces treated whatsapp.view (or
-- campaigns.send) as a see-everything bypass:
--
--   1. The whatsapp_config SELECT policy exposed every line row to any
--      member holding whatsapp.view — and the shared "Viewer" preset
--      includes every view permission, so all User-role members could
--      read all lines in the number switcher.
--   2. The rbac_org_read('lines') branch applied the same bypass in a
--      SECURITY DEFINER read model.
--
-- The intended model already exists in public.can_access_line: owner and
-- admin members bypass grants, regular members see only their
-- member_line_grants, and Platform Owner impersonation is handled in the
-- same function. This migration makes both surfaces defer to it.
--
-- Operational consequence: non-admin members see zero lines until an
-- administrator assigns line grants in the permission matrix.

-- ---------------------------------------------------------------
-- 1. whatsapp_config row visibility follows can_access_line only.
--    The admin's grant IS the access decision; no extra permission
--    gate. Writes still require whatsapp.manage (unchanged).
-- ---------------------------------------------------------------
DROP POLICY rbac_select ON public.whatsapp_config;
CREATE POLICY rbac_select ON public.whatsapp_config FOR SELECT TO authenticated
  USING (public.can_access_line(account_id, id));

-- ---------------------------------------------------------------
-- 2. rbac_org_read('lines'): the full list is for members who
--    administer assignments (members.permissions / members.invite /
--    whatsapp.manage). Everyone else is scoped to their grants.
--    Body is verbatim from 075 except the lines-branch predicate.
-- ---------------------------------------------------------------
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
