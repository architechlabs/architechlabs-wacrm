-- Platform-created bootstrap invitations. Lets the Platform Owner provision a
-- new organization with nothing but a name and the client owner's email: the
-- org starts empty with no members, the emailed invitee redeems the one-time
-- link and becomes its first Owner. Additive only — member-created invitation
-- behavior is unchanged.

ALTER TABLE public.account_invitations
  ADD COLUMN IF NOT EXISTS platform_created boolean NOT NULL DEFAULT false;

-- The migration-063 table CHECK predates bootstrap invitations and would
-- reject membership_role = 'owner' outright. Owner rows are valid only for
-- platform-created invitations with no role; every other shape is unchanged.
ALTER TABLE public.account_invitations DROP CONSTRAINT IF EXISTS account_invitations_membership_shape;
ALTER TABLE public.account_invitations ADD CONSTRAINT account_invitations_membership_shape
  CHECK (
    (membership_role IS NULL AND role_id IS NULL)
    OR (membership_role IS NOT NULL AND (
      (membership_role = 'admin' AND role_id IS NULL)
      OR membership_role = 'member'
      OR (membership_role = 'owner' AND role_id IS NULL AND platform_created)
    ))
  );

-- Invitation shape validation, extended: 'owner' is valid only for
-- platform-created bootstrap invitations, which never carry a role,
-- permission snapshot entries, or line grants. Member-created invitations
-- keep the exact admin/member rules from migration 073.
CREATE OR REPLACE FUNCTION public.rbac_prepare_invitation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NEW.membership_role = 'owner' THEN
    IF NOT NEW.platform_created OR NEW.role_id IS NOT NULL THEN
      RAISE EXCEPTION 'Invalid invitation role' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.platform_created THEN
    RAISE EXCEPTION 'Invalid invitation role' USING ERRCODE = '23514';
  END IF;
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
REVOKE ALL ON FUNCTION public.rbac_prepare_invitation() FROM PUBLIC, anon, authenticated, service_role;

-- Redemption, extended with the bootstrap path. Member invitations are
-- byte-for-byte the migration-066 logic; platform bootstrap invitations skip
-- the inviter-authority and permission-snapshot checks (the inviter is the
-- Platform Owner, who is never a member of the new organization) and install
-- the redeemer as the organization's first Owner.
CREATE OR REPLACE FUNCTION public.redeem_invitation(p_token_hash text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  i public.account_invitations;
  keys text[];
  lines uuid[];
  inviter public.account_members;
  email_address text;
  invitation_account uuid;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501'; END IF;
  SELECT account_id INTO invitation_account FROM public.account_invitations WHERE token_hash = p_token_hash;
  PERFORM 1 FROM public.accounts WHERE id = invitation_account FOR UPDATE;
  SELECT * INTO i FROM public.account_invitations WHERE token_hash = p_token_hash FOR UPDATE;
  IF i.id IS NULL OR i.accepted_at IS NOT NULL OR i.revoked_at IS NOT NULL OR i.expires_at <= now() THEN
    RAISE EXCEPTION 'Invitation is invalid, expired, revoked or already used' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('rbac-user:' || auth.uid()::text, 0));
  IF EXISTS (SELECT 1 FROM public.account_members WHERE user_id = auth.uid()) THEN
    RAISE EXCEPTION 'User already has an organization membership' USING ERRCODE = '23505';
  END IF;
  SELECT email INTO email_address FROM auth.users WHERE id = auth.uid() AND email_confirmed_at IS NOT NULL;
  IF email_address IS NULL OR (i.email IS NOT NULL AND lower(email_address) <> i.email) THEN
    RAISE EXCEPTION 'Sign in with the verified invited email address' USING ERRCODE = '42501';
  END IF;

  IF i.platform_created AND i.membership_role = 'owner' THEN
    -- Bootstrap path: exactly one owner per organization, guaranteed by the
    -- partial unique index even under concurrent redemptions of separate
    -- invitations; the explicit check produces the clearer error.
    IF EXISTS (
      SELECT 1 FROM public.account_members
      WHERE account_id = i.account_id AND membership_role = 'owner'
    ) THEN
      RAISE EXCEPTION 'Organization already has an Owner' USING ERRCODE = '23505';
    END IF;
    INSERT INTO public.account_members(account_id, user_id, membership_role, role_id, invited_by)
      VALUES (i.account_id, auth.uid(), 'owner', NULL, i.created_by_user_id);
    UPDATE public.accounts SET owner_user_id = auth.uid() WHERE id = i.account_id;
    UPDATE public.account_invitations SET accepted_at = now(), accepted_by_user_id = auth.uid() WHERE id = i.id;
    INSERT INTO public.audit_log(account_id, actor_id, actor_kind, action, resource, details)
      VALUES (i.account_id, auth.uid(), 'member', 'invitation.redeemed', 'membership',
        jsonb_build_object('invitation_id', i.id, 'bootstrap', true));
    RETURN i.account_id;
  END IF;

  SELECT * INTO inviter FROM public.account_members WHERE account_id = i.account_id AND user_id = i.created_by_user_id;
  IF inviter.user_id IS NULL OR inviter.status <> 'active'
    OR (inviter.membership_role = 'member' AND NOT 'members.invite' = ANY(inviter.effective_permissions))
    OR (i.membership_role = 'admin' AND inviter.membership_role <> 'owner')
    THEN RAISE EXCEPTION 'Inviter no longer has authority' USING ERRCODE = '42501'; END IF;
  keys := ARRAY(SELECT permission_key FROM public.role_permissions WHERE role_id = i.role_id ORDER BY permission_key);
  lines := ARRAY(SELECT whatsapp_config_id FROM public.invitation_line_grants WHERE invitation_id = i.id);
  IF keys IS DISTINCT FROM i.permission_snapshot
    OR NOT rbac_private.can_delegate(i.created_by_user_id, i.account_id, keys, lines) THEN
    RAISE EXCEPTION 'Invitation access changed; request a new invitation' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.account_members(account_id, user_id, membership_role, role_id, invited_by)
    VALUES (i.account_id, auth.uid(), i.membership_role, i.role_id, i.created_by_user_id);
  INSERT INTO public.member_line_grants SELECT i.account_id, auth.uid(), l FROM unnest(lines) l;
  UPDATE public.account_invitations SET accepted_at = now(), accepted_by_user_id = auth.uid() WHERE id = i.id;
  INSERT INTO public.audit_log(account_id, actor_id, actor_kind, action, resource, details)
    VALUES (i.account_id, auth.uid(), 'member', 'invitation.redeemed', 'membership', jsonb_build_object('invitation_id', i.id));
  RETURN i.account_id;
END;
$$;

-- Platform management, extended with invite_organization and
-- revoke_invitation. All migration-066 actions are unchanged.
CREATE OR REPLACE FUNCTION public.platform_manage(
  p_action text, p_account uuid DEFAULT NULL, p_target uuid DEFAULT NULL, p_payload jsonb DEFAULT '{}'
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  account uuid := p_account;
  invitation_id uuid;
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
    ELSE RAISE EXCEPTION 'Unknown platform action' USING ERRCODE = '22023';
  END CASE;
  INSERT INTO public.audit_log(account_id, actor_id, actor_kind, action, resource, details)
  VALUES (account, auth.uid(), 'platform_owner', 'platform.' || p_action, 'platform',
    jsonb_build_object('target_id', COALESCE(invitation_id, p_target)));
  RETURN jsonb_build_object('account_id', account, 'invitation_id', invitation_id);
END;
$$;

-- Platform read models, extended: bootstrap invitation tracking and the wider
-- line oversight columns the centralized credential view needs. Tokens are
-- never selected — access_token and verify_token stay out of every platform
-- read path.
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

-- Audit channel for platform line revocation. The disconnect itself runs
-- through the service-role client in the API route (sharing the member-facing
-- semantics), so neither the workspace write trigger nor a member audit row
-- can capture it; this function exists solely to append the evidence. It
-- writes no tenant data and cannot be used to forge arbitrary audit entries
-- beyond the line-disconnect action shape.
CREATE OR REPLACE FUNCTION public.platform_log_line_disconnect(
  p_account uuid, p_config_id uuid, p_result jsonb DEFAULT '{}'::jsonb
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NOT public.is_platform_owner() THEN
    RAISE EXCEPTION 'Platform Owner required' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(p_result) <> 'object' OR octet_length(p_result::text) > 2048 THEN
    RAISE EXCEPTION 'Invalid result payload' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.audit_log(account_id, actor_id, actor_kind, action, resource, details)
  VALUES (p_account, auth.uid(), 'platform_owner', 'platform.line_disconnect', 'whatsapp_config',
    jsonb_build_object('config_id', p_config_id, 'result', p_result));
END;
$$;

-- Privilege discipline for the replaced functions, same pattern as 066.
DO $$
DECLARE fn regprocedure;
BEGIN
  FOR fn IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname IN ('platform_manage', 'platform_read', 'redeem_invitation', 'platform_log_line_disconnect')
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres', fn);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', fn);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', fn);
  END LOOP;
END;
$$;
