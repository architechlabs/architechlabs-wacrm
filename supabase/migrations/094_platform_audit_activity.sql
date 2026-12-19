-- ============================================================
-- 094 — Plain-language platform audit activity.
--
-- Functions only; no table changes. Adds:
--   1. rbac_private.audit_uuid — regex-guarded UUID cast so malformed
--      legacy details can never break an audit read.
--   2. Enriched platform_manage audit details (status direction,
--      settings key/value, registry key, organization name/email,
--      WABA request fields). Behaviour and validation are unchanged
--      from migration 087.
--   3. platform_audit_read — owner-gated, enriched, filtered audit
--      read model used by the Platform Console Audit trail.
-- ============================================================

CREATE OR REPLACE FUNCTION rbac_private.audit_uuid(p_value text)
RETURNS uuid LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN p_value::uuid
    ELSE NULL
  END
$$;

-- ------------------------------------------------------------
-- platform_manage — migration-087 behaviour preserved; the audit
-- row now records action-specific detail keys so the activity feed
-- can say what changed, not just that something changed.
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
      -- Email-first provisioning: the organization starts empty and the
      -- invited client owner redeems the one-time link. The plaintext token
      -- never reaches the database; the console hashes it client-side,
      -- exactly like member invitations.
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
      IF COALESCE(p_payload->>'status', '') NOT IN ('active', 'deactivated') THEN
        RAISE EXCEPTION 'Invalid member status' USING ERRCODE = '22023';
      END IF;
      PERFORM 1 FROM public.accounts WHERE id = account FOR UPDATE;
      UPDATE public.account_members SET status = p_payload->>'status'
      WHERE account_id = account AND user_id = p_target AND membership_role = 'admin';
      IF NOT FOUND THEN RAISE EXCEPTION 'Org Admin not found' USING ERRCODE = '22023'; END IF;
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
      -- Record the intent to onboard a client WABA through Meta's
      -- partner-initiated flow. p_account is the target organization;
      -- the actual Business Suite request is a manual Meta-side step.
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
      -- Attach a webhook-discovered (unassigned) WABA to an org. The
      -- actual provisioning runs through the platform provision route /
      -- the next Meta event — this action only fixes ownership.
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
           ELSE '{}'::jsonb
         END);
  RETURN jsonb_build_object('account_id', account, 'invitation_id', invitation_id, 'request_id', request_id);
END;
$$;

-- ------------------------------------------------------------
-- platform_audit_read — enriched, filtered audit activity feed.
-- Returns { rows, total, action_counts, actors, line_labels, role_labels }.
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
                          'platform.create_organization') THEN 'user'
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
                          'platform.create_organization')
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

-- Privilege discipline, same pattern as 066/076/087.
ALTER FUNCTION rbac_private.audit_uuid(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION rbac_private.audit_uuid(text) FROM PUBLIC, anon, authenticated, service_role;
DO $$
DECLARE fn regprocedure;
BEGIN
  FOR fn IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname IN ('platform_manage', 'platform_audit_read')
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres', fn);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', fn);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', fn);
  END LOOP;
END;
$$;
