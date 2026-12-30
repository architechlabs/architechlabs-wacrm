-- ============================================================
-- 109_platform_owner_permission_management
--
-- Let the Platform Owner manage organization-level permissions from
-- inside an active workspace (Settings -> User Permissions / Members):
-- member overrides, WhatsApp line grants, role edits, member rename /
-- status / removal, ownership transfer and member invitations.
--
-- Before this migration the Platform Owner had no account_members row
-- in the entered organization, so rbac_private.can_delegate() returned
-- false for every rbac_manage call ("Requested access exceeds your
-- delegation ceiling") and the matrix UI disabled all non-platform-
-- controlled permissions. This migration:
--
--   1. adds a Platform Owner branch to rbac_private.can_delegate():
--      any delegable, non-platform_only, non-platform_controlled key
--      and any line of the target organization is delegable;
--   2. recreates rbac_manage() with explicit Platform Owner handling:
--      inside the active workspace the owner acts at Owner tier
--      (tier gate, Admin rows, Admin appointment, ownership transfer,
--      own-role guards) and the audit row records
--      actor_kind = 'platform_owner';
--   3. lets redeem_invitation() accept member invitations created by a
--      Platform Owner (the inviter has no membership row).
--
-- Workspace entry remains the gate: has_permission() only returns true
-- for a Platform Owner inside the entered organization (migration 099),
-- so nothing changes without an active workspace. platform_only and
-- platform_controlled permissions are still rejected by can_delegate
-- and stay on their dedicated platform paths.
-- ============================================================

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
        SELECT 1 FROM unnest(lines) l
        WHERE NOT rbac_private.is_account_line(account, l) OR (m.membership_role NOT IN ('owner', 'admin') AND NOT EXISTS (
          SELECT 1 FROM public.member_line_grants g
          WHERE g.account_id = account AND g.user_id = actor AND g.whatsapp_config_id = l
        ))
      )
  )
  OR (
    EXISTS (SELECT 1 FROM public.platform_owner o WHERE o.user_id = actor)
    AND EXISTS (SELECT 1 FROM public.accounts a WHERE a.id = account)
    AND NOT EXISTS (
      SELECT 1 FROM unnest(keys) k LEFT JOIN public.permissions p ON p.key = k
      WHERE p.key IS NULL OR p.platform_only OR p.platform_controlled OR NOT p.delegable
    )
    AND NOT EXISTS (
      SELECT 1 FROM unnest(lines) l
      WHERE NOT rbac_private.is_account_line(account, l)
    )
  );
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
  expected_role_id uuid;
  expected_keys text[] := '{}';
  current_keys text[] := '{}';
  expected_lines uuid[] := '{}';
  current_lines uuid[] := '{}';
  current_overrides jsonb := '[]'::jsonb;
  expected_overrides jsonb := '[]'::jsonb;
  new_overrides jsonb := '[]'::jsonb;
  before_details jsonb;
  after_details jsonb;
  v_platform boolean := false;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Organization membership required' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(p_payload) <> 'object' OR octet_length(p_payload::text) > 65536 THEN
    RAISE EXCEPTION 'Invalid management payload' USING ERRCODE = '22023';
  END IF;
  -- Platform Owner inside an active workspace: acts at Owner tier for that
  -- organization (audited as platform_owner below).
  v_platform := public.is_platform_owner()
    AND rbac_private.platform_active_org() IS NOT DISTINCT FROM p_account;
  required := CASE p_action
    WHEN 'invite' THEN 'members.invite' WHEN 'revoke_invitation' THEN 'members.invite'
    WHEN 'status' THEN 'members.deactivate' WHEN 'remove_member' THEN 'members.deactivate'
    WHEN 'rename_member' THEN 'members.edit'
    WHEN 'role' THEN 'members.permissions' WHEN 'overrides' THEN 'members.permissions'
    WHEN 'lines' THEN 'members.permissions'
    WHEN 'save_role' THEN 'members.permissions' WHEN 'delete_role' THEN 'members.permissions'
    WHEN 'transfer_ownership' THEN 'members.permissions'
    ELSE NULL END;
  IF required IS NULL THEN RAISE EXCEPTION 'Unknown management action' USING ERRCODE = '22023'; END IF;
  -- Same serialization point as the membership and last-Admin triggers.
  PERFORM 1 FROM public.accounts WHERE id = p_account FOR UPDATE;
  SELECT * INTO actor FROM public.account_members WHERE account_id = p_account AND user_id = auth.uid();
  IF NOT COALESCE(public.has_permission(p_account, required), false) THEN
    RAISE EXCEPTION 'Permission denied' USING ERRCODE = '42501';
  END IF;
  -- Permission administration and member removal are strictly tier-gated:
  -- even members holding delegated grants may not define roles, change member
  -- access, or remove organization members.
  IF p_action IN ('role', 'overrides', 'lines', 'save_role', 'delete_role', 'rename_member', 'remove_member')
    AND NOT v_platform
    AND COALESCE(actor.membership_role, '') NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'Only Admins may manage user permissions' USING ERRCODE = '42501';
  END IF;
  IF p_action IN ('role', 'overrides', 'lines', 'status', 'rename_member', 'remove_member') THEN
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
    IF target.membership_role = 'admin' AND NOT v_platform AND actor.membership_role <> 'owner' THEN
      RAISE EXCEPTION 'Only the Owner may change an Org Admin' USING ERRCODE = '42501';
    END IF;
    IF p_action = 'role' AND p_payload ? 'expected_role_id' THEN
      expected_role_id := NULLIF(p_payload->>'expected_role_id', '')::uuid;
      IF target.role_id IS DISTINCT FROM expected_role_id THEN
        RAISE EXCEPTION 'Concurrent permission update detected; reload and retry' USING ERRCODE = '40001';
      END IF;
    END IF;
  END IF;
  IF p_action = 'transfer_ownership' THEN
    SELECT * INTO target FROM public.account_members WHERE account_id = p_account AND user_id = p_target FOR UPDATE;
    IF target.user_id IS NULL OR target.status <> 'active' OR p_target = auth.uid() THEN
      RAISE EXCEPTION 'Transfer target must be another active member of the organization' USING ERRCODE = '42501';
    END IF;
    IF NOT v_platform AND actor.membership_role <> 'owner' THEN
      RAISE EXCEPTION 'Only the Owner may transfer ownership' USING ERRCODE = '42501';
    END IF;
  END IF;
  IF p_action IN ('role', 'invite') THEN
    desired_role := COALESCE(p_payload->>'membership_role', 'member');
    IF desired_role NOT IN ('admin', 'member') THEN RAISE EXCEPTION 'Invalid membership role' USING ERRCODE = '22023'; END IF;
    IF desired_role = 'admin' THEN
      IF NOT v_platform AND actor.membership_role <> 'owner' THEN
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
    IF jsonb_typeof(COALESCE(p_payload->'line_ids', '[]'::jsonb)) IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'line_ids must be an array' USING ERRCODE = '22023';
    END IF;
    IF (SELECT count(*) FROM jsonb_array_elements_text(COALESCE(p_payload->'line_ids', '[]'::jsonb)) x(value))
      <> (SELECT count(DISTINCT value) FROM jsonb_array_elements_text(COALESCE(p_payload->'line_ids', '[]'::jsonb)) x(value)) THEN
      RAISE EXCEPTION 'Line grants must not contain duplicates' USING ERRCODE = '22023';
    END IF;
    lines := ARRAY(
      SELECT value::uuid FROM jsonb_array_elements_text(COALESCE(p_payload->'line_ids', '[]'::jsonb)) x(value)
      ORDER BY value
    );
    IF cardinality(lines) > 500 THEN RAISE EXCEPTION 'Too many line grants' USING ERRCODE = '22023'; END IF;
  END IF;
  IF p_action = 'lines' THEN
    current_lines := ARRAY(
      SELECT whatsapp_config_id FROM public.member_line_grants
      WHERE account_id = p_account AND user_id = p_target ORDER BY whatsapp_config_id
    );
    IF p_payload ? 'expected_line_ids' THEN
      IF jsonb_typeof(p_payload->'expected_line_ids') IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'expected_line_ids must be an array' USING ERRCODE = '22023';
      END IF;
      expected_lines := ARRAY(
        SELECT value::uuid FROM jsonb_array_elements_text(p_payload->'expected_line_ids') x(value)
        ORDER BY value
      );
      IF current_lines IS DISTINCT FROM expected_lines THEN
        RAISE EXCEPTION 'Concurrent permission update detected; reload and retry' USING ERRCODE = '40001';
      END IF;
    END IF;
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
    IF (SELECT count(*) FROM jsonb_array_elements(p_payload->'overrides'))
      <> (SELECT count(DISTINCT x->>'permission_key') FROM jsonb_array_elements(p_payload->'overrides') x) THEN
      RAISE EXCEPTION 'Override permission keys must not contain duplicates' USING ERRCODE = '22023';
    END IF;
    keys := ARRAY(
      SELECT value FROM (
        SELECT x->>'permission_key' AS value FROM jsonb_array_elements(p_payload->'overrides') x
      ) s ORDER BY value
    );
    SELECT COALESCE(jsonb_agg(jsonb_build_object('permission_key', permission_key, 'effect', effect) ORDER BY permission_key), '[]'::jsonb)
    INTO current_overrides
    FROM public.member_permission_overrides
    WHERE account_id = p_account AND user_id = p_target;
    SELECT COALESCE(jsonb_agg(jsonb_build_object('permission_key', x->>'permission_key', 'effect', x->>'effect') ORDER BY x->>'permission_key'), '[]'::jsonb)
    INTO new_overrides
    FROM jsonb_array_elements(p_payload->'overrides') x;
    IF p_payload ? 'expected_overrides' THEN
      IF jsonb_typeof(p_payload->'expected_overrides') IS DISTINCT FROM 'array'
        OR EXISTS (
          SELECT 1 FROM jsonb_array_elements(p_payload->'expected_overrides') x
          WHERE COALESCE(x->>'effect', '') NOT IN ('grant', 'deny')
            OR COALESCE(x->>'permission_key', '') = ''
        ) THEN
        RAISE EXCEPTION 'expected_overrides must be an array of {permission_key, grant|deny}' USING ERRCODE = '22023';
      END IF;
      SELECT COALESCE(jsonb_agg(jsonb_build_object('permission_key', x->>'permission_key', 'effect', x->>'effect') ORDER BY x->>'permission_key'), '[]'::jsonb)
      INTO expected_overrides
      FROM jsonb_array_elements(p_payload->'expected_overrides') x;
      IF current_overrides IS DISTINCT FROM expected_overrides THEN
        RAISE EXCEPTION 'Concurrent permission update detected; reload and retry' USING ERRCODE = '40001';
      END IF;
    END IF;
  END IF;
  IF p_action = 'save_role' THEN
    IF jsonb_typeof(COALESCE(p_payload->'permissions', '[]'::jsonb)) IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'permissions must be an array' USING ERRCODE = '22023';
    END IF;
    IF (SELECT count(*) FROM jsonb_array_elements_text(COALESCE(p_payload->'permissions', '[]'::jsonb)) x(value))
      <> (SELECT count(DISTINCT value) FROM jsonb_array_elements_text(COALESCE(p_payload->'permissions', '[]'::jsonb)) x(value)) THEN
      RAISE EXCEPTION 'Role permission keys must not contain duplicates' USING ERRCODE = '22023';
    END IF;
    keys := ARRAY(
      SELECT value FROM jsonb_array_elements_text(COALESCE(p_payload->'permissions', '[]'::jsonb)) x(value)
      ORDER BY value
    );
    IF p_target IS NOT NULL THEN
      SELECT * INTO r FROM public.organization_roles WHERE id = p_target AND account_id = p_account FOR UPDATE;
      IF r.id IS NULL OR (NOT v_platform AND actor.role_id = p_target) THEN
        RAISE EXCEPTION 'Cannot edit a preset, foreign role, or your own role' USING ERRCODE = '42501';
      END IF;
      current_keys := ARRAY(
        SELECT permission_key FROM public.role_permissions WHERE role_id = p_target ORDER BY permission_key
      );
      IF p_payload ? 'expected_permissions' THEN
        IF jsonb_typeof(p_payload->'expected_permissions') IS DISTINCT FROM 'array' THEN
          RAISE EXCEPTION 'expected_permissions must be an array' USING ERRCODE = '22023';
        END IF;
        expected_keys := ARRAY(
          SELECT value FROM jsonb_array_elements_text(p_payload->'expected_permissions') x(value)
          ORDER BY value
        );
        IF current_keys IS DISTINCT FROM expected_keys THEN
          RAISE EXCEPTION 'Concurrent permission update detected; reload and retry' USING ERRCODE = '40001';
        END IF;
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
      before_details := jsonb_build_object(
        'membership_role', target.membership_role,
        'role_id', target.role_id,
        'permissions', COALESCE((SELECT to_jsonb(ARRAY(SELECT permission_key FROM public.role_permissions WHERE role_id = target.role_id ORDER BY permission_key))), '[]'::jsonb)
      );
      UPDATE public.account_members SET membership_role = desired_role,
        role_id = CASE WHEN desired_role = 'admin' THEN NULL ELSE r.id END
      WHERE account_id = p_account AND user_id = p_target;
      after_details := jsonb_build_object(
        'membership_role', desired_role,
        'role_id', CASE WHEN desired_role = 'admin' THEN NULL ELSE r.id END,
        'permissions', CASE WHEN desired_role = 'admin' THEN '[]'::jsonb ELSE to_jsonb(keys) END
      );
    WHEN 'rename_member' THEN
      IF length(btrim(COALESCE(p_payload->>'full_name', ''))) NOT BETWEEN 1 AND 120 THEN
        RAISE EXCEPTION 'Invalid member name' USING ERRCODE = '22023';
      END IF;
      before_details := jsonb_build_object('full_name', (SELECT full_name FROM public.profiles WHERE user_id = p_target));
      UPDATE public.profiles SET full_name = btrim(p_payload->>'full_name') WHERE user_id = p_target;
      after_details := jsonb_build_object('full_name', btrim(p_payload->>'full_name'));
    WHEN 'status' THEN
      IF COALESCE(p_payload->>'status', '') NOT IN ('active', 'deactivated') THEN
        RAISE EXCEPTION 'Invalid member status' USING ERRCODE = '22023';
      END IF;
      before_details := jsonb_build_object('status', target.status);
      UPDATE public.account_members SET status = p_payload->>'status'
      WHERE account_id = p_account AND user_id = p_target;
      after_details := jsonb_build_object('status', p_payload->>'status');
    WHEN 'remove_member' THEN
      before_details := jsonb_build_object(
        'membership_role', target.membership_role,
        'role_id', target.role_id,
        'status', target.status
      );
      DELETE FROM public.member_permission_overrides WHERE account_id = p_account AND user_id = p_target;
      DELETE FROM public.member_line_grants WHERE account_id = p_account AND user_id = p_target;
      DELETE FROM public.account_members WHERE account_id = p_account AND user_id = p_target;
      UPDATE public.profiles SET account_id = NULL WHERE user_id = p_target AND account_id = p_account;
      after_details := NULL;
    WHEN 'overrides' THEN
      before_details := jsonb_build_object('overrides', current_overrides);
      DELETE FROM public.member_permission_overrides WHERE account_id = p_account AND user_id = p_target;
      INSERT INTO public.member_permission_overrides(account_id, user_id, permission_key, effect)
      SELECT p_account, p_target, x->>'permission_key', x->>'effect'
      FROM jsonb_array_elements(p_payload->'overrides') x;
      after_details := jsonb_build_object('overrides', new_overrides);
    WHEN 'lines' THEN
      before_details := jsonb_build_object('line_ids', to_jsonb(current_lines));
      DELETE FROM public.member_line_grants WHERE account_id = p_account AND user_id = p_target;
      INSERT INTO public.member_line_grants SELECT p_account, p_target, l FROM unnest(lines) l;
      after_details := jsonb_build_object('line_ids', to_jsonb(lines));
    WHEN 'save_role' THEN
      new_id := COALESCE(p_target, gen_random_uuid());
      before_details := CASE WHEN p_target IS NULL THEN NULL ELSE jsonb_build_object(
        'name', r.name,
        'description', r.description,
        'permissions', to_jsonb(current_keys)
      ) END;
      INSERT INTO public.organization_roles(id, account_id, name, description, created_by)
      VALUES (new_id, p_account, btrim(p_payload->>'name'), COALESCE(p_payload->>'description', ''), auth.uid())
      ON CONFLICT (id) DO UPDATE SET name = excluded.name, description = excluded.description;
      DELETE FROM public.role_permissions WHERE role_id = new_id;
      INSERT INTO public.role_permissions SELECT new_id, k FROM unnest(keys) k;
      after_details := jsonb_build_object(
        'name', btrim(p_payload->>'name'),
        'description', COALESCE(p_payload->>'description', ''),
        'permissions', to_jsonb(keys)
      );
      result := jsonb_build_object('id', new_id);
    WHEN 'delete_role' THEN
      IF NOT v_platform AND actor.role_id = p_target THEN RAISE EXCEPTION 'Cannot delete your own role' USING ERRCODE = '42501'; END IF;
      SELECT * INTO r FROM public.organization_roles WHERE id = p_target AND account_id = p_account FOR UPDATE;
      IF r.id IS NULL THEN RAISE EXCEPTION 'Custom role not found' USING ERRCODE = '22023'; END IF;
      before_details := jsonb_build_object(
        'name', r.name,
        'description', r.description,
        'permissions', COALESCE((SELECT to_jsonb(ARRAY(SELECT permission_key FROM public.role_permissions WHERE role_id = r.id ORDER BY permission_key))), '[]'::jsonb)
      );
      DELETE FROM public.organization_roles WHERE id = p_target AND account_id = p_account;
      after_details := NULL;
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
      before_details := NULL;
      after_details := jsonb_build_object(
        'email', lower(btrim(p_payload->>'email')),
        'membership_role', desired_role,
        'role_id', r.id,
        'permissions', to_jsonb(keys),
        'line_ids', to_jsonb(lines)
      );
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
      before_details := jsonb_build_object('owner', auth.uid());
      after_details := jsonb_build_object('owner', p_target);
      result := jsonb_build_object('previous_owner', auth.uid(), 'owner', p_target);
  END CASE;
  -- Check at the RPC boundary too, not only at eventual transaction commit.
  SET CONSTRAINTS public.rbac_membership_last_admin IMMEDIATE;
  SET CONSTRAINTS public.rbac_membership_last_admin DEFERRED;
  INSERT INTO public.audit_log(account_id, actor_id, actor_kind, action, resource, details)
  VALUES (p_account, auth.uid(),
    CASE WHEN v_platform THEN 'platform_owner' ELSE 'member' END, p_action, 'rbac', jsonb_build_object(
    'target_id', COALESCE(new_id, p_target),
    'before', before_details,
    'after', after_details
  ));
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
  IF inviter.user_id IS NULL THEN
    -- Platform Owner-created invitation: the inviter holds no membership;
    -- the snapshot check below still validates the granted access.
    IF NOT EXISTS (SELECT 1 FROM public.platform_owner o WHERE o.user_id = i.created_by_user_id) THEN
      RAISE EXCEPTION 'Inviter no longer has authority' USING ERRCODE = '42501';
    END IF;
  ELSIF inviter.status <> 'active'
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

-- ------------------------------------------------------------
-- Privilege discipline (same shape as 066/076/100): rbac_manage and
-- redeem_invitation stay authenticated-only; the rbac_private helper
-- is not callable by any client role.
-- ------------------------------------------------------------
DO $$
DECLARE fn regprocedure;
BEGIN
  FOR fn IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname IN ('rbac_manage', 'redeem_invitation')
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres', fn);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', fn);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', fn);
  END LOOP;
  FOR fn IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'rbac_private' AND p.proname = 'can_delegate'
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres', fn);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', fn);
  END LOOP;
END;
$$;
