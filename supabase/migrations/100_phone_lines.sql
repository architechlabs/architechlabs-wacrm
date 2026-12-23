-- CRM migration 100 (phone numbers). Run once in the Supabase SQL editor, project nthvtmzvmjiowvjgitmv.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Migration 100: phone numbers (carrier DID/PRI and SIM "trunk lines").
--
-- Simson sells and routes the numbers. public.phone_lines mirrors the ones
-- assigned to an account so call history, line access grants and incoming
-- calls can treat them like WhatsApp lines. Only the server writes it.

CREATE TABLE IF NOT EXISTS public.phone_lines (
  id uuid PRIMARY KEY, -- Simson line_id
  account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  number text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('did', 'sim', 'whatsapp')),
  inbound_media_route_id text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS phone_lines_account_idx ON public.phone_lines (account_id);

ALTER TABLE public.phone_lines ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.phone_lines FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.phone_lines TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.phone_lines TO service_role;

-- ------------------------------------------------------------
-- A "line" is now a WhatsApp line or a phone number
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION rbac_private.is_account_line(account uuid, line uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM public.whatsapp_config w WHERE w.id = line AND w.account_id = account)
    OR EXISTS (SELECT 1 FROM public.phone_lines p WHERE p.id = line AND p.account_id = account);
$$;

DROP POLICY IF EXISTS phone_lines_select ON public.phone_lines;
CREATE POLICY phone_lines_select ON public.phone_lines
  FOR SELECT TO authenticated
  USING (public.can_access_line(account_id, id));

-- The grant tables' whatsapp_config foreign keys become triggers so that a
-- grant can name either kind of line, with the same guarantees.
ALTER TABLE public.member_line_grants
  DROP CONSTRAINT IF EXISTS member_line_grants_account_id_whatsapp_config_id_fkey;
ALTER TABLE public.invitation_line_grants
  DROP CONSTRAINT IF EXISTS invitation_line_grants_account_id_whatsapp_config_id_fkey;

CREATE OR REPLACE FUNCTION rbac_private.check_line_grant()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NOT rbac_private.is_account_line(NEW.account_id, NEW.whatsapp_config_id) THEN
    RAISE EXCEPTION 'Unknown line for this organization' USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION rbac_private.drop_line_grants()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  DELETE FROM public.member_line_grants
    WHERE account_id = OLD.account_id AND whatsapp_config_id = OLD.id;
  DELETE FROM public.invitation_line_grants
    WHERE account_id = OLD.account_id AND whatsapp_config_id = OLD.id;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS check_line_grant ON public.member_line_grants;
CREATE TRIGGER check_line_grant BEFORE INSERT OR UPDATE ON public.member_line_grants
  FOR EACH ROW EXECUTE FUNCTION rbac_private.check_line_grant();
DROP TRIGGER IF EXISTS check_line_grant ON public.invitation_line_grants;
CREATE TRIGGER check_line_grant BEFORE INSERT OR UPDATE ON public.invitation_line_grants
  FOR EACH ROW EXECUTE FUNCTION rbac_private.check_line_grant();

DROP TRIGGER IF EXISTS drop_line_grants ON public.whatsapp_config;
CREATE TRIGGER drop_line_grants AFTER DELETE OR UPDATE OF account_id ON public.whatsapp_config
  FOR EACH ROW EXECUTE FUNCTION rbac_private.drop_line_grants();
DROP TRIGGER IF EXISTS drop_line_grants ON public.phone_lines;
CREATE TRIGGER drop_line_grants AFTER DELETE ON public.phone_lines
  FOR EACH ROW EXECUTE FUNCTION rbac_private.drop_line_grants();
-- A number can be sold on to another organization. The server writes
-- account_id on every save, so act only when the value really changes.
DROP TRIGGER IF EXISTS drop_moved_line_grants ON public.phone_lines;
CREATE TRIGGER drop_moved_line_grants AFTER UPDATE OF account_id ON public.phone_lines
  FOR EACH ROW WHEN (OLD.account_id IS DISTINCT FROM NEW.account_id)
  EXECUTE FUNCTION rbac_private.drop_line_grants();

-- ------------------------------------------------------------
-- An incoming media route serves one organization, on either kind of line
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION rbac_private.check_media_route()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE route text := to_jsonb(NEW)->>TG_ARGV[0];
BEGIN
  IF route IS NULL THEN RETURN NEW; END IF;
  -- Serialise claims on one route, so two transactions cannot both pass.
  PERFORM pg_advisory_xact_lock(hashtextextended(route, 0));
  IF EXISTS (SELECT 1 FROM public.whatsapp_config w
      WHERE w.simson_inbound_media_route_id = route AND w.account_id <> NEW.account_id)
    OR EXISTS (SELECT 1 FROM public.phone_lines p
      WHERE p.inbound_media_route_id = route AND p.account_id <> NEW.account_id) THEN
    RAISE EXCEPTION 'Media route belongs to another organization' USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS check_media_route ON public.whatsapp_config;
CREATE TRIGGER check_media_route
  BEFORE INSERT OR UPDATE OF simson_inbound_media_route_id, account_id ON public.whatsapp_config
  FOR EACH ROW EXECUTE FUNCTION rbac_private.check_media_route('simson_inbound_media_route_id');
DROP TRIGGER IF EXISTS check_media_route ON public.phone_lines;
CREATE TRIGGER check_media_route
  BEFORE INSERT OR UPDATE OF inbound_media_route_id, account_id ON public.phone_lines
  FOR EACH ROW EXECUTE FUNCTION rbac_private.check_media_route('inbound_media_route_id');

-- ------------------------------------------------------------
-- Purchase audit (audit_log is not writable by the service role)
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_phone_purchase(
  p_account uuid, p_actor uuid, p_line uuid, p_details jsonb
) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$
  -- The line id is the entry id, so a retried purchase is logged once.
  INSERT INTO public.audit_log(id, account_id, actor_id, actor_kind, action, resource, details)
  VALUES (p_line, p_account, p_actor,
    CASE WHEN EXISTS (SELECT 1 FROM public.platform_owner o WHERE o.user_id = p_actor)
      THEN 'platform_owner' ELSE 'member' END,
    'phone_number.purchase', 'phone_lines', p_details)
  ON CONFLICT (id) DO NOTHING;
$$;
REVOKE ALL ON FUNCTION public.record_phone_purchase(uuid, uuid, uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_phone_purchase(uuid, uuid, uuid, jsonb) TO service_role;

-- can_access_line (from 079), can_delegate (066) and rbac_org_read (099),
-- unchanged apart from also knowing about phone numbers.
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
            rbac_private.is_account_line(target_account_id, line_id)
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
      OR rbac_private.is_account_line(target_account_id, line_id)
    )
  );
$$;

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
  );
$$;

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
            FROM public.member_permission_overrides o WHERE o.account_id = account AND o.user_id = m.user_id) AS overrides,
          CASE WHEN public.is_platform_owner() THEN COALESCE((
            SELECT jsonb_agg(g.permission_key ORDER BY g.permission_key)
            FROM public.platform_permission_grants g
            WHERE g.account_id = account AND g.user_id = m.user_id
          ), '[]'::jsonb) ELSE '[]'::jsonb END AS platform_grants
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
        SELECT l.* FROM (
          SELECT w.id, w.phone_number_id, to_jsonb(w)->>'display_phone_number' AS display_phone_number
          FROM public.whatsapp_config w WHERE w.account_id = account
          UNION ALL
          SELECT p.id, 'Phone number', p.number
          FROM public.phone_lines p WHERE p.account_id = account
        ) l
        WHERE public.has_permission(account, 'members.permissions')
          OR public.has_permission(account, 'members.invite')
          OR public.has_permission(account, 'whatsapp.manage')
          OR public.can_access_line(account, l.id)
        ORDER BY l.id LIMIT p_limit OFFSET p_offset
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

-- ------------------------------------------------------------
-- Calls belong to exactly one kind of line
-- ------------------------------------------------------------
-- A number with call history cannot be deleted on its own, so billed calls
-- survive. NO ACTION, not RESTRICT: removing both together stays allowed.
ALTER TABLE public.voice_calls ALTER COLUMN whatsapp_config_id DROP NOT NULL;
ALTER TABLE public.voice_calls
  ADD COLUMN IF NOT EXISTS phone_line_id uuid REFERENCES public.phone_lines(id);
ALTER TABLE public.voice_calls DROP CONSTRAINT IF EXISTS voice_calls_one_line;
ALTER TABLE public.voice_calls ADD CONSTRAINT voice_calls_one_line
  CHECK (num_nonnulls(whatsapp_config_id, phone_line_id) = 1);
CREATE INDEX IF NOT EXISTS idx_voice_calls_phone_line
  ON public.voice_calls (account_id, created_at DESC) WHERE phone_line_id IS NOT NULL;

SELECT rbac_private.install(
  'inbox',
  'voice_calls',
  'public.has_permission(account_id, ''inbox.view'') AND public.can_access_line(account_id, coalesce(whatsapp_config_id, phone_line_id))',
  'public.has_permission(account_id, ''inbox.send'') AND public.can_access_line(account_id, coalesce(whatsapp_config_id, phone_line_id))',
  'public.has_permission(account_id, ''inbox.send'') AND public.can_access_line(account_id, coalesce(whatsapp_config_id, phone_line_id))',
  -- Phone call rows feed the daily call limit: members cannot delete them.
  'public.has_permission(account_id, ''inbox.send'') AND public.can_access_line(account_id, coalesce(whatsapp_config_id, phone_line_id)) AND phone_line_id IS NULL'
);

-- Nor rewrite what the limit counts.
CREATE OR REPLACE FUNCTION rbac_private.freeze_phone_call()
RETURNS trigger LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF (NEW.account_id, NEW.phone_line_id, NEW.direction, NEW.created_at)
    IS DISTINCT FROM (OLD.account_id, OLD.phone_line_id, OLD.direction, OLD.created_at) THEN
    RAISE EXCEPTION 'Phone call records cannot be rewritten' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS freeze_phone_call ON public.voice_calls;
CREATE TRIGGER freeze_phone_call BEFORE UPDATE ON public.voice_calls
  FOR EACH ROW WHEN (OLD.phone_line_id IS NOT NULL)
  EXECUTE FUNCTION rbac_private.freeze_phone_call();

-- Deleting a contact or chat must not erase billed calls through the
-- cascading foreign keys: unlink them first.
CREATE OR REPLACE FUNCTION rbac_private.keep_phone_calls()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF TG_TABLE_NAME = 'contacts' THEN
    UPDATE public.voice_calls SET contact_id = NULL
      WHERE contact_id = OLD.id AND phone_line_id IS NOT NULL;
  ELSE
    UPDATE public.voice_calls SET conversation_id = NULL
      WHERE conversation_id = OLD.id AND phone_line_id IS NOT NULL;
  END IF;
  RETURN OLD;
END;
$$;
DROP TRIGGER IF EXISTS keep_phone_calls ON public.contacts;
CREATE TRIGGER keep_phone_calls BEFORE DELETE ON public.contacts
  FOR EACH ROW EXECUTE FUNCTION rbac_private.keep_phone_calls();
DROP TRIGGER IF EXISTS keep_phone_calls ON public.conversations;
CREATE TRIGGER keep_phone_calls BEFORE DELETE ON public.conversations
  FOR EACH ROW EXECUTE FUNCTION rbac_private.keep_phone_calls();

-- install() drops every policy, so restore the one from 097.
DROP POLICY IF EXISTS voice_calls_recordings_select ON public.voice_calls;
CREATE POLICY voice_calls_recordings_select ON public.voice_calls
  FOR SELECT TO authenticated
  USING (
    recording_path IS NOT NULL
    AND public.has_permission(account_id, 'calls.recordings')
    AND public.can_access_line(account_id, coalesce(whatsapp_config_id, phone_line_id))
  );

-- Same ownership and privileges as the other rbac_private helpers.
DO $$
DECLARE fn regprocedure;
BEGIN
  FOR fn IN
    SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'rbac_private' AND p.proname IN (
      'is_account_line', 'check_line_grant', 'drop_line_grants',
      'check_media_route', 'keep_phone_calls', 'freeze_phone_call')
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres', fn);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', fn);
  END LOOP;
END $$;

COMMIT;
