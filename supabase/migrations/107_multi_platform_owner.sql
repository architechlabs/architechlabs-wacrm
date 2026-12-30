-- ============================================================
-- 107_multi_platform_owner
--
-- Allow more than one Platform Owner. Migration 060 made
-- platform_owner a singleton (boolean primary key + CHECK), so a
-- second owner row was impossible and adding an operator meant
-- transferring the single seat away from the current owner. This
-- migration:
--
--   1. replaces the singleton key with user_id as the primary key
--      (drops the singleton column and its constraints);
--   2. makes assign_platform_owner() an idempotent "add an owner"
--      (audited as platform.owner_assigned only when a row is added);
--   3. keeps transfer_platform_owner() as "make this user the sole
--      owner" so the existing /api/platform transfer_owner action and
--      the console keep their semantics;
--   4. adds remove_platform_owner() with a last-owner guard
--      (service_role only, audited as platform.owner_removed).
--
-- Every consumer (is_platform_owner(), platform_read('pending'), the
-- audit trail, workspace sessions) already tests membership per
-- user_id, so they need no change. Idempotent (re-runnable).
-- ============================================================

ALTER TABLE public.platform_owner DROP CONSTRAINT IF EXISTS platform_owner_pkey;
ALTER TABLE public.platform_owner DROP CONSTRAINT IF EXISTS platform_owner_singleton_check;
ALTER TABLE public.platform_owner DROP CONSTRAINT IF EXISTS platform_owner_user_id_key;
ALTER TABLE public.platform_owner DROP COLUMN IF EXISTS singleton;
ALTER TABLE public.platform_owner ADD CONSTRAINT platform_owner_pkey PRIMARY KEY (user_id);

-- ------------------------------------------------------------
-- Add an owner. Idempotent: re-assigning an existing owner is a
-- no-op (no duplicate audit row). service_role only (same grant
-- shape as 066).
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.assign_platform_owner(p_user_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF p_user_id IS NULL OR NOT EXISTS (SELECT 1 FROM auth.users WHERE id = p_user_id) THEN
    RAISE EXCEPTION 'Invalid user' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.platform_owner(user_id) VALUES (p_user_id)
  ON CONFLICT (user_id) DO NOTHING;
  IF FOUND THEN
    INSERT INTO public.audit_log(actor_kind, action, resource, details)
      VALUES ('system', 'platform.owner_assigned', 'platform_owner', jsonb_build_object('user_id', p_user_id));
  END IF;
END;
$$;

-- ------------------------------------------------------------
-- Transfer: make p_user_id the sole Platform Owner (replaces any
-- other owners). Existing semantics of the /api/platform
-- transfer_owner action; callable by a current Platform Owner or
-- service_role.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.transfer_platform_owner(p_user_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NOT public.is_platform_owner() AND current_setting('role', true) <> 'service_role' THEN
    RAISE EXCEPTION 'Platform Owner required' USING ERRCODE = '42501';
  END IF;
  IF p_user_id IS NULL OR NOT EXISTS (SELECT 1 FROM auth.users WHERE id = p_user_id) THEN
    RAISE EXCEPTION 'Invalid user' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.platform_owner) THEN
    RAISE EXCEPTION 'No Platform Owner assigned' USING ERRCODE = '22023';
  END IF;
  DELETE FROM public.platform_owner WHERE user_id <> p_user_id;
  INSERT INTO public.platform_owner(user_id) VALUES (p_user_id)
  ON CONFLICT (user_id) DO NOTHING;
  INSERT INTO public.audit_log(actor_id, actor_kind, action, resource, details)
    VALUES (auth.uid(), 'platform_owner', 'platform.owner_transferred', 'platform_owner', jsonb_build_object('user_id', p_user_id));
END;
$$;

-- ------------------------------------------------------------
-- Remove one owner. Refuses to remove the last remaining owner;
-- service_role only; audited as platform.owner_removed.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.remove_platform_owner(p_user_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF p_user_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.platform_owner WHERE user_id = p_user_id) THEN
    RAISE EXCEPTION 'Platform Owner not found' USING ERRCODE = '22023';
  END IF;
  IF (SELECT count(*) FROM public.platform_owner) <= 1 THEN
    RAISE EXCEPTION 'Cannot remove the last Platform Owner' USING ERRCODE = '22023';
  END IF;
  DELETE FROM public.platform_owner WHERE user_id = p_user_id;
  INSERT INTO public.audit_log(actor_id, actor_kind, action, resource, details)
    VALUES (auth.uid(), 'system', 'platform.owner_removed', 'platform_owner', jsonb_build_object('user_id', p_user_id));
END;
$$;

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
                          'platform.owner_removed',
                          'platform.appoint_admin', 'platform.admin_status', 'platform.assign_member',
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
        WHEN a.action IN ('platform.owner_assigned', 'platform.owner_transferred', 'platform.owner_removed')
          THEN rbac_private.audit_uuid(a.details->>'user_id')
        WHEN a.action IN ('role', 'status', 'rename_member', 'remove_member', 'overrides', 'lines',
                          'transfer_ownership', 'platform.appoint_admin', 'platform.admin_status', 'platform.assign_member',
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
-- Privilege discipline (same shape as 066/106): SECURITY DEFINER
-- owned by postgres; only authenticated callers may execute the
-- platform-owner-gated read; owner management is service_role-only
-- (transfer also stays callable by a Platform Owner via authenticated).
-- ------------------------------------------------------------
DO $$
DECLARE fn regprocedure;
BEGIN
  FOR fn IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname IN (
      'assign_platform_owner', 'transfer_platform_owner', 'remove_platform_owner', 'platform_audit_read'
    )
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres', fn);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', fn);
  END LOOP;
END;
$$;

GRANT EXECUTE ON FUNCTION public.assign_platform_owner(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.transfer_platform_owner(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.remove_platform_owner(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.platform_audit_read(uuid, integer, integer, text, text[], text[], uuid, text, boolean, timestamptz, timestamptz) TO authenticated;
