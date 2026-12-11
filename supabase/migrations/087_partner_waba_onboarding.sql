-- ============================================================
-- 087_partner_waba_onboarding
--
-- Partner-initiated WABA onboarding. Meta has no API for the
-- Business-Suite "request a WABA for a client" step — the Platform
-- Owner records the intent here, performs that one Meta-side step,
-- and the account_update webhook (PARTNER_ADDED /
-- PARTNER_APP_INSTALLED) auto-provisions the WABA's numbers into the
-- target organization using the platform system-user token.
--
-- The table is platform-console state only: no member RLS policies.
-- All access goes through the platform_manage / platform_read RPCs
-- (SECURITY DEFINER, is_platform_owner-gated) or the service role.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.waba_onboarding_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- NULL while 'unassigned' — a WABA Meta reported that no console
  -- request claimed (or one awaiting assignment).
  account_id uuid REFERENCES public.accounts(id) ON DELETE CASCADE,
  -- The client Business Portfolio ID the owner typed at request time;
  -- matched against webhook waba_info.owner_business_id.
  client_business_id text,
  waba_name text,
  contact_email text,
  status text NOT NULL DEFAULT 'awaiting_meta_acceptance'
    CHECK (status IN (
      'awaiting_meta_acceptance',
      'awaiting_number',
      'unassigned',
      'provisioned',
      'failed',
      'cancelled'
    )),
  waba_id text,
  owner_business_id text,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);

-- One row per WABA once Meta reports it; webhook catch-all inserts are
-- idempotent against this.
CREATE UNIQUE INDEX IF NOT EXISTS waba_onboarding_requests_waba_id_key
  ON public.waba_onboarding_requests (waba_id)
  WHERE waba_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS waba_onboarding_requests_business
  ON public.waba_onboarding_requests (client_business_id)
  WHERE client_business_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS waba_onboarding_requests_status
  ON public.waba_onboarding_requests (status);

ALTER TABLE public.waba_onboarding_requests ENABLE ROW LEVEL SECURITY;
-- No policies: authenticated/anon have no direct access. The platform
-- RPCs are SECURITY DEFINER and the webhook uses the service role.

-- ------------------------------------------------------------
-- platform_manage — extended with the WABA onboarding actions.
-- Migration-076 actions are byte-for-byte unchanged.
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
          THEN jsonb_build_object('request_id', request_id) ELSE '{}'::jsonb END);
  RETURN jsonb_build_object('account_id', account, 'invitation_id', invitation_id, 'request_id', request_id);
END;
$$;

-- ------------------------------------------------------------
-- platform_read — extended with the waba_onboarding resource.
-- Migration-076 resources are unchanged.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.platform_read(
  p_resource text, p_account uuid DEFAULT NULL, p_limit integer DEFAULT 100, p_offset integer DEFAULT 0
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  result jsonb;
BEGIN
  IF NOT public.is_platform_owner() THEN RAISE EXCEPTION 'Platform Owner required' USING ERRCODE = '42501'; END IF;
  IF p_limit NOT BETWEEN 1 AND 200 OR p_offset NOT BETWEEN 0 AND 100000 THEN
    RAISE EXCEPTION 'Invalid pagination' USING ERRCODE = '22023';
  END IF;
  CASE p_resource
    WHEN 'organizations' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x)), '[]') INTO result FROM (
        SELECT a.id, a.name, a.status, a.created_at,
          (SELECT count(*) FROM public.account_members m WHERE m.account_id = a.id) AS member_count
        FROM public.accounts a
        WHERE p_account IS NULL OR a.id = p_account ORDER BY a.name, a.id LIMIT p_limit OFFSET p_offset
      ) x;
    WHEN 'members' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x)), '[]') INTO result FROM (
        SELECT m.account_id, m.user_id, m.membership_role, m.status, m.role_id, p.email, p.full_name
        FROM public.account_members m LEFT JOIN public.profiles p ON p.user_id = m.user_id
        WHERE p_account IS NULL OR m.account_id = p_account ORDER BY m.account_id, m.user_id LIMIT p_limit OFFSET p_offset
      ) x;
    WHEN 'pending' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x)), '[]') INTO result FROM (
        SELECT p.user_id, p.email, p.full_name FROM public.profiles p
        WHERE NOT EXISTS (SELECT 1 FROM public.account_members m WHERE m.user_id = p.user_id)
          AND NOT EXISTS (SELECT 1 FROM public.platform_owner o WHERE o.user_id = p.user_id)
        ORDER BY p.user_id LIMIT p_limit OFFSET p_offset
      ) x;
    WHEN 'roles' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x)), '[]') INTO result FROM (
        SELECT id, account_id, name, description FROM public.organization_roles
        WHERE p_account IS NULL OR account_id = p_account OR account_id IS NULL ORDER BY id LIMIT p_limit OFFSET p_offset
      ) x;
    WHEN 'lines' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x)), '[]') INTO result FROM (
        SELECT w.id, w.account_id, w.phone_number_id, to_jsonb(w)->>'display_phone_number' AS display_phone_number,
          to_jsonb(w)->>'verified_name' AS verified_name, to_jsonb(w)->>'status' AS status,
          to_jsonb(w)->>'source' AS source, to_jsonb(w)->>'waba_id' AS waba_id,
          to_jsonb(w)->>'is_default' AS is_default, to_jsonb(w)->>'connected_at' AS connected_at
        FROM public.whatsapp_config w WHERE p_account IS NULL OR account_id = p_account
        ORDER BY account_id, id LIMIT p_limit OFFSET p_offset
      ) x;
    WHEN 'invitations' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x)), '[]') INTO result FROM (
        SELECT i.id, i.account_id, i.email, i.membership_role, i.platform_created, i.expires_at,
          i.created_at, i.accepted_at, i.revoked_at
        FROM public.account_invitations i WHERE p_account IS NULL OR i.account_id = p_account
        ORDER BY i.created_at DESC, i.id LIMIT p_limit OFFSET p_offset
      ) x;
    WHEN 'waba_onboarding' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x)), '[]') INTO result FROM (
        SELECT r.id, r.account_id, a.name AS account_name, r.client_business_id,
          r.waba_name, r.contact_email, r.status, r.waba_id, r.owner_business_id,
          r.created_by, r.created_at, r.updated_at, r.resolved_at
        FROM public.waba_onboarding_requests r
        LEFT JOIN public.accounts a ON a.id = r.account_id
        WHERE p_account IS NULL OR r.account_id = p_account
        ORDER BY r.created_at DESC, r.id LIMIT p_limit OFFSET p_offset
      ) x;
    WHEN 'audit' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x)), '[]') INTO result FROM (
        SELECT * FROM public.audit_log WHERE p_account IS NULL OR account_id = p_account
        ORDER BY created_at DESC, id LIMIT p_limit OFFSET p_offset
      ) x;
    WHEN 'registry' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x)), '[]') INTO result FROM (
        SELECT * FROM public.permissions ORDER BY key LIMIT p_limit OFFSET p_offset
      ) x;
    WHEN 'settings' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x)), '[]') INTO result FROM (
        SELECT * FROM public.platform_settings ORDER BY key LIMIT p_limit OFFSET p_offset
      ) x;
    ELSE RAISE EXCEPTION 'Unknown platform read model' USING ERRCODE = '22023';
  END CASE;
  INSERT INTO public.audit_log(account_id, actor_id, actor_kind, action, resource, row_count, details)
  VALUES (p_account, auth.uid(), 'platform_owner', 'platform.read', p_resource, jsonb_array_length(result),
    jsonb_build_object('rpc', 'platform_read', 'limit', p_limit, 'offset', p_offset));
  RETURN result;
END;
$$;

-- Privilege discipline for the replaced functions, same pattern as 066/076.
DO $$
DECLARE fn regprocedure;
BEGIN
  FOR fn IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname IN ('platform_manage', 'platform_read')
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres', fn);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', fn);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', fn);
  END LOOP;
END;
$$;
