-- ============================================================
-- 096_platform_admin_to_user
--
-- Platform console: "deactivate admin" no longer pauses the user's
-- access (status = 'deactivated' -> "Access paused"). It converts the
-- Admin into a regular User in the organization instead:
--   membership_role = 'member', role_id = the org's baseline "User"
--   role (created if missing), status = 'active'.
--
-- platform_manage('admin_status', ...) now accepts:
--   'active' -> reactivate a (legacy) deactivated Admin
--   'member' -> convert the Admin to a User
-- The last-active-Admin constraint trigger still protects the org.
-- ============================================================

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
      IF COALESCE(p_payload->>'status', '') NOT IN ('active', 'member') THEN
        RAISE EXCEPTION 'Invalid member status' USING ERRCODE = '22023';
      END IF;
      PERFORM 1 FROM public.accounts WHERE id = account FOR UPDATE;
      IF p_payload->>'status' = 'active' THEN
        UPDATE public.account_members SET status = 'active'
        WHERE account_id = account AND user_id = p_target AND membership_role = 'admin';
        IF NOT FOUND THEN RAISE EXCEPTION 'Org Admin not found' USING ERRCODE = '22023'; END IF;
      ELSE
        -- Convert the Admin to a regular User in the organization: the
        -- baseline "User" role (zero permissions until granted), active.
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
