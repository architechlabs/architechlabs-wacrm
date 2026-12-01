CREATE SCHEMA IF NOT EXISTS rbac_private;
REVOKE ALL ON SCHEMA rbac_private FROM PUBLIC, anon, authenticated, service_role;

ALTER TABLE public.account_invitations
  ADD COLUMN IF NOT EXISTS email text,
  ADD COLUMN IF NOT EXISTS revoked_at timestamptz,
  ADD COLUMN IF NOT EXISTS permission_snapshot text[];
UPDATE public.account_invitations i SET permission_snapshot = ARRAY(
  SELECT permission_key FROM public.role_permissions WHERE role_id = i.role_id ORDER BY permission_key
) WHERE permission_snapshot IS NULL;

-- From this point RPCs write the discriminator, not the legacy enum. Keep
-- the old enum populated only for the compatibility/soak interval.
CREATE OR REPLACE FUNCTION public.rbac_prepare_invitation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  NEW.membership_role := COALESCE(NEW.membership_role, CASE WHEN NEW.role = 'admin' THEN 'admin' ELSE 'member' END);
  NEW.role := CASE WHEN NEW.membership_role = 'admin' THEN 'admin'::public.account_role_enum ELSE 'viewer'::public.account_role_enum END;
  IF NEW.role_id IS NOT NULL AND (NEW.membership_role <> 'member' OR NOT EXISTS (
    SELECT 1 FROM public.organization_roles WHERE id = NEW.role_id AND (account_id IS NULL OR account_id = NEW.account_id)
  )) THEN RAISE EXCEPTION 'Invalid invitation role' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END;
$$;

CREATE TABLE IF NOT EXISTS public.platform_settings (
  key text PRIMARY KEY CHECK (key IN ('support_url', 'maintenance_notice')),
  value text NOT NULL CHECK (length(value) <= 2000),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.platform_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.platform_settings FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION rbac_private.can_delegate(
  actor uuid, account uuid, keys text[], lines uuid[]
) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.account_members m JOIN public.accounts a ON a.id = m.account_id
    WHERE m.user_id = actor AND m.account_id = account AND m.status = 'active' AND a.status = 'active'
      AND NOT EXISTS (
        SELECT 1 FROM unnest(keys) k LEFT JOIN public.permissions p ON p.key = k
        WHERE p.key IS NULL OR p.platform_only OR NOT p.delegable
          OR (m.membership_role NOT IN ('owner', 'admin') AND NOT p.key = ANY(m.effective_permissions))
      )
      AND NOT EXISTS (
        SELECT 1 FROM unnest(lines) l LEFT JOIN public.whatsapp_config w ON w.id = l AND w.account_id = account
        WHERE w.id IS NULL OR (m.membership_role NOT IN ('owner', 'admin') AND NOT EXISTS (
          SELECT 1 FROM public.member_line_grants g
          WHERE g.account_id = account AND g.user_id = actor AND g.whatsapp_config_id = l
        ))
      )
  );
$$;

CREATE OR REPLACE FUNCTION public.get_rbac_context()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  m public.account_members;
  a public.accounts;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501'; END IF;
  SELECT * INTO m FROM public.account_members WHERE user_id = auth.uid();
  IF m.user_id IS NOT NULL THEN SELECT * INTO a FROM public.accounts WHERE id = m.account_id; END IF;
  RETURN jsonb_build_object(
    'isPlatformOwner', public.is_platform_owner(),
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

CREATE OR REPLACE FUNCTION public.rbac_manage(
  p_account uuid, p_action text, p_target uuid DEFAULT NULL, p_payload jsonb DEFAULT '{}'
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor public.account_members;
  target public.account_members;
  r public.organization_roles;
  keys text[] := '{}';
  lines uuid[] := '{}';
  result jsonb := '{}'::jsonb;
  new_id uuid;
  required text;
  desired_role text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Organization membership required' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(p_payload) <> 'object' OR octet_length(p_payload::text) > 65536 THEN
    RAISE EXCEPTION 'Invalid management payload' USING ERRCODE = '22023';
  END IF;
  required := CASE p_action
    WHEN 'invite' THEN 'members.invite' WHEN 'revoke_invitation' THEN 'members.invite'
    WHEN 'status' THEN 'members.deactivate'
    WHEN 'role' THEN 'members.permissions' WHEN 'overrides' THEN 'members.permissions'
    WHEN 'lines' THEN 'members.permissions'
    WHEN 'save_role' THEN 'members.permissions' WHEN 'delete_role' THEN 'members.permissions'
    WHEN 'transfer_ownership' THEN 'members.permissions'
    ELSE NULL END;
  IF required IS NULL THEN RAISE EXCEPTION 'Unknown management action' USING ERRCODE = '22023'; END IF;
  -- Same serialization point as the membership and last-Admin triggers.
  PERFORM 1 FROM public.accounts WHERE id = p_account FOR UPDATE;
  SELECT * INTO actor FROM public.account_members WHERE account_id = p_account AND user_id = auth.uid();
  IF NOT public.has_permission(p_account, required) THEN
    RAISE EXCEPTION 'Permission denied' USING ERRCODE = '42501';
  END IF;
  -- Scope definition management is strictly tier-gated: even members holding a
  -- delegated members.permissions grant may not define or edit role scopes.
  IF p_action IN ('save_role', 'delete_role') AND actor.membership_role NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'Only Admins may manage permission scopes' USING ERRCODE = '42501';
  END IF;
  IF p_action IN ('role', 'overrides', 'lines', 'status') THEN
    SELECT * INTO target FROM public.account_members WHERE account_id = p_account AND user_id = p_target FOR UPDATE;
    IF target.user_id IS NULL OR p_target = auth.uid() THEN
      RAISE EXCEPTION 'Cannot change yourself or a non-member' USING ERRCODE = '42501';
    END IF;
    -- The Owner row is immutable here: ownership moves only through the
    -- explicit transfer action. Admin-tier rows may only be changed by the
    -- organization Owner (or by the Platform Owner's audited platform path).
    IF target.membership_role = 'owner' THEN
      RAISE EXCEPTION 'The Owner cannot be changed; transfer ownership instead' USING ERRCODE = '42501';
    END IF;
    IF target.membership_role = 'admin' AND actor.membership_role <> 'owner' THEN
      RAISE EXCEPTION 'Only the Owner may change an Org Admin' USING ERRCODE = '42501';
    END IF;
  END IF;
  IF p_action = 'transfer_ownership' THEN
    SELECT * INTO target FROM public.account_members WHERE account_id = p_account AND user_id = p_target FOR UPDATE;
    IF target.user_id IS NULL OR target.status <> 'active' OR p_target = auth.uid() THEN
      RAISE EXCEPTION 'Transfer target must be another active member of the organization' USING ERRCODE = '42501';
    END IF;
    IF actor.membership_role <> 'owner' THEN
      RAISE EXCEPTION 'Only the Owner may transfer ownership' USING ERRCODE = '42501';
    END IF;
  END IF;
  IF p_action IN ('role', 'invite') THEN
    desired_role := COALESCE(p_payload->>'membership_role', 'member');
    IF desired_role NOT IN ('admin', 'member') THEN RAISE EXCEPTION 'Invalid membership role' USING ERRCODE = '22023'; END IF;
    IF desired_role = 'admin' THEN
      IF actor.membership_role <> 'owner' THEN
        RAISE EXCEPTION 'Admin appointment requires the Owner' USING ERRCODE = '42501';
      END IF;
    ELSE
      SELECT * INTO r FROM public.organization_roles WHERE id = (p_payload->>'role_id')::uuid FOR SHARE;
      IF r.id IS NULL OR (r.account_id IS NOT NULL AND r.account_id <> p_account) THEN
        RAISE EXCEPTION 'Invalid organization role' USING ERRCODE = '22023';
      END IF;
      keys := ARRAY(SELECT permission_key FROM public.role_permissions WHERE role_id = r.id ORDER BY permission_key);
    END IF;
  END IF;
  IF p_action IN ('invite', 'lines') THEN
    lines := ARRAY(SELECT jsonb_array_elements_text(COALESCE(p_payload->'line_ids', '[]'))::uuid);
    IF cardinality(lines) > 500 THEN RAISE EXCEPTION 'Too many line grants' USING ERRCODE = '22023'; END IF;
  END IF;
  IF p_action = 'overrides' THEN
    IF jsonb_typeof(p_payload->'overrides') IS DISTINCT FROM 'array'
      OR EXISTS (
        SELECT 1 FROM jsonb_array_elements(p_payload->'overrides') x
        WHERE COALESCE(x->>'effect', '') NOT IN ('grant', 'deny')
          OR COALESCE(x->>'permission_key', '') = ''
      ) THEN
      RAISE EXCEPTION 'Overrides must be an array of {permission_key, grant|deny}' USING ERRCODE = '22023';
    END IF;
    keys := ARRAY(SELECT x->>'permission_key' FROM jsonb_array_elements(p_payload->'overrides') x);
  END IF;
  IF p_action = 'save_role' THEN
    keys := ARRAY(SELECT jsonb_array_elements_text(COALESCE(p_payload->'permissions', '[]')));
    IF p_target IS NOT NULL THEN
      SELECT * INTO r FROM public.organization_roles WHERE id = p_target AND account_id = p_account FOR UPDATE;
      IF r.id IS NULL OR actor.role_id = p_target THEN
        RAISE EXCEPTION 'Cannot edit a preset, foreign role, or your own role' USING ERRCODE = '42501';
      END IF;
    END IF;
    IF length(btrim(COALESCE(p_payload->>'name', ''))) NOT BETWEEN 1 AND 80
      OR length(COALESCE(p_payload->>'description', '')) > 1000 THEN
      RAISE EXCEPTION 'Invalid role name or description' USING ERRCODE = '22023';
    END IF;
  END IF;
  IF NOT rbac_private.can_delegate(auth.uid(), p_account, keys, lines) THEN
    RAISE EXCEPTION 'Requested access exceeds your delegation ceiling' USING ERRCODE = '42501';
  END IF;

  CASE p_action
    WHEN 'role' THEN
      -- A new role must not retain grants above the delegating actor's ceiling.
      IF NOT rbac_private.can_delegate(auth.uid(), p_account, ARRAY(
        SELECT permission_key FROM public.member_permission_overrides
        WHERE account_id = p_account AND user_id = p_target AND effect = 'grant'
      ), '{}') THEN RAISE EXCEPTION 'Remove non-delegable overrides first' USING ERRCODE = '42501'; END IF;
      UPDATE public.account_members SET membership_role = desired_role,
        role_id = CASE WHEN desired_role = 'admin' THEN NULL ELSE r.id END
      WHERE account_id = p_account AND user_id = p_target;
    WHEN 'status' THEN
      IF COALESCE(p_payload->>'status', '') NOT IN ('active', 'deactivated') THEN
        RAISE EXCEPTION 'Invalid member status' USING ERRCODE = '22023';
      END IF;
      UPDATE public.account_members SET status = p_payload->>'status'
      WHERE account_id = p_account AND user_id = p_target;
    WHEN 'overrides' THEN
      DELETE FROM public.member_permission_overrides WHERE account_id = p_account AND user_id = p_target;
      INSERT INTO public.member_permission_overrides(account_id, user_id, permission_key, effect)
      SELECT p_account, p_target, x->>'permission_key', x->>'effect'
      FROM jsonb_array_elements(p_payload->'overrides') x;
    WHEN 'lines' THEN
      DELETE FROM public.member_line_grants WHERE account_id = p_account AND user_id = p_target;
      INSERT INTO public.member_line_grants SELECT p_account, p_target, l FROM unnest(lines) l;
    WHEN 'save_role' THEN
      new_id := COALESCE(p_target, gen_random_uuid());
      INSERT INTO public.organization_roles(id, account_id, name, description, created_by)
      VALUES (new_id, p_account, btrim(p_payload->>'name'), COALESCE(p_payload->>'description', ''), auth.uid())
      ON CONFLICT (id) DO UPDATE SET name = excluded.name, description = excluded.description;
      DELETE FROM public.role_permissions WHERE role_id = new_id;
      INSERT INTO public.role_permissions SELECT new_id, k FROM unnest(keys) k;
      result := jsonb_build_object('id', new_id);
    WHEN 'delete_role' THEN
      IF actor.role_id = p_target THEN RAISE EXCEPTION 'Cannot delete your own role' USING ERRCODE = '42501'; END IF;
      DELETE FROM public.organization_roles WHERE id = p_target AND account_id = p_account;
      IF NOT FOUND THEN RAISE EXCEPTION 'Custom role not found' USING ERRCODE = '22023'; END IF;
    WHEN 'invite' THEN
      IF COALESCE(p_payload->>'token_hash', '') !~ '^[0-9a-f]{64}$'
        OR COALESCE(p_payload->>'email', '') !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
        OR p_payload->>'expires_at' IS NULL OR (p_payload->>'expires_at')::timestamptz <= now()
        OR (p_payload->>'expires_at')::timestamptz > now() + interval '365 days' THEN
        RAISE EXCEPTION 'Invalid invitation' USING ERRCODE = '22023';
      END IF;
      new_id := gen_random_uuid();
      INSERT INTO public.account_invitations(
        id, account_id, token_hash, membership_role, role_id, email, expires_at, created_by_user_id, permission_snapshot
      ) VALUES (
        new_id, p_account, p_payload->>'token_hash',
        desired_role,
        r.id, lower(btrim(p_payload->>'email')), (p_payload->>'expires_at')::timestamptz, auth.uid(), keys
      );
      INSERT INTO public.invitation_line_grants SELECT p_account, new_id, l FROM unnest(lines) l;
      result := jsonb_build_object('id', new_id);
    WHEN 'revoke_invitation' THEN
      UPDATE public.account_invitations SET revoked_at = now()
      WHERE id = p_target AND account_id = p_account AND accepted_at IS NULL;
      IF NOT FOUND THEN RAISE EXCEPTION 'Pending invitation not found' USING ERRCODE = '22023'; END IF;
    WHEN 'transfer_ownership' THEN
      -- Actor steps down to Admin first so the one-owner unique index is
      -- never violated mid-transfer; the target then becomes the Owner.
      UPDATE public.account_members SET membership_role = 'admin', role_id = NULL
      WHERE account_id = p_account AND user_id = auth.uid() AND membership_role = 'owner';
      UPDATE public.account_members SET membership_role = 'owner', role_id = NULL
      WHERE account_id = p_account AND user_id = p_target;
      -- Legacy pointer retained for UI compatibility until Phase 6.
      UPDATE public.accounts SET owner_user_id = p_target WHERE id = p_account;
      result := jsonb_build_object('previous_owner', auth.uid(), 'owner', p_target);
  END CASE;
  -- Check at the RPC boundary too, not only at eventual transaction commit.
  SET CONSTRAINTS public.rbac_membership_last_admin IMMEDIATE;
  SET CONSTRAINTS public.rbac_membership_last_admin DEFERRED;
  INSERT INTO public.audit_log(account_id, actor_id, actor_kind, action, resource, details)
  VALUES (p_account, auth.uid(), 'member', p_action, 'rbac', jsonb_build_object('target_id', COALESCE(new_id, p_target)));
  RETURN result;
END;
$$;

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

CREATE OR REPLACE FUNCTION public.peek_invitation(p_token_hash text)
RETURNS json LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT COALESCE((
    SELECT json_build_object('ok', true, 'account_name', a.name, 'role', i.membership_role,
      'role_name', CASE WHEN i.membership_role = 'admin' THEN 'Admin'
        ELSE (SELECT name FROM public.organization_roles WHERE id = i.role_id) END, 'expires_at', i.expires_at)
    FROM public.account_invitations i JOIN public.accounts a ON a.id = i.account_id
    WHERE i.token_hash = p_token_hash AND i.accepted_at IS NULL AND i.revoked_at IS NULL
      AND i.expires_at > now() AND a.status = 'active'
  ), json_build_object('ok', false, 'reason', 'not_found'));
$$;

CREATE OR REPLACE FUNCTION public.rbac_org_read(p_resource text, p_limit integer DEFAULT 100, p_offset integer DEFAULT 0)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  account uuid;
  result jsonb;
BEGIN
  SELECT account_id INTO account FROM public.account_members WHERE user_id = auth.uid();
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
        SELECT a.id, a.name, a.status, a.created_at FROM public.accounts a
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
        SELECT id, account_id, phone_number_id, to_jsonb(w)->>'display_phone_number' AS display_phone_number
        FROM public.whatsapp_config w WHERE p_account IS NULL OR account_id = p_account
        ORDER BY account_id, id LIMIT p_limit OFFSET p_offset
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

CREATE OR REPLACE FUNCTION public.platform_manage(
  p_action text, p_account uuid DEFAULT NULL, p_target uuid DEFAULT NULL, p_payload jsonb DEFAULT '{}'
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  account uuid := p_account;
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
    jsonb_build_object('target_id', p_target));
  RETURN jsonb_build_object('account_id', account);
END;
$$;

CREATE OR REPLACE FUNCTION public.assign_platform_owner(p_user_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.platform_owner(user_id) VALUES (p_user_id);
  INSERT INTO public.audit_log(actor_kind, action, resource, details)
    VALUES ('system', 'platform.owner_assigned', 'platform_owner', jsonb_build_object('user_id', p_user_id));
END;
$$;
CREATE OR REPLACE FUNCTION public.transfer_platform_owner(p_user_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NOT public.is_platform_owner() AND current_setting('role', true) <> 'service_role' THEN
    RAISE EXCEPTION 'Platform Owner required' USING ERRCODE = '42501';
  END IF;
  UPDATE public.platform_owner SET user_id = p_user_id WHERE singleton;
  IF NOT FOUND THEN RAISE EXCEPTION 'No Platform Owner assigned' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.audit_log(actor_id, actor_kind, action, resource, details)
    VALUES (auth.uid(), 'platform_owner', 'platform.owner_transferred', 'platform_owner', jsonb_build_object('user_id', p_user_id));
END;
$$;

DO $$
DECLARE fn regprocedure;
BEGIN
  FOR fn IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname IN (
      'get_rbac_context', 'rbac_manage', 'rbac_org_read', 'platform_read', 'platform_manage',
      'assign_platform_owner', 'transfer_platform_owner', 'redeem_invitation', 'peek_invitation'
    )
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres', fn);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', fn);
    IF fn <> 'public.assign_platform_owner(uuid)'::regprocedure THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', fn);
    END IF;
  END LOOP;
END;
$$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA rbac_private FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.peek_invitation(text) TO anon;
GRANT EXECUTE ON FUNCTION public.assign_platform_owner(uuid), public.transfer_platform_owner(uuid) TO service_role;
