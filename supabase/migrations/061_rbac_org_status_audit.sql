-- Existing access stays unchanged until the separately gated RLS cutover.
ALTER TABLE public.accounts
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active';
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.accounts'::regclass AND conname = 'accounts_rbac_status_check'
  ) THEN
    ALTER TABLE public.accounts ADD CONSTRAINT accounts_rbac_status_check
      CHECK (status IN ('active', 'suspended'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.whatsapp_config'::regclass AND conname = 'whatsapp_config_account_id_id_key'
  ) THEN
    ALTER TABLE public.whatsapp_config ADD CONSTRAINT whatsapp_config_account_id_id_key
      UNIQUE (account_id, id);
  END IF;
END;
$$;

-- Existing account UPDATE grants must not turn a new platform-only field into
-- a client-editable setting before the authorization cutover.
CREATE OR REPLACE FUNCTION public.rbac_guard_org_status()
RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF (NEW.status IS DISTINCT FROM OLD.status OR NEW.owner_user_id IS DISTINCT FROM OLD.owner_user_id)
    AND current_user <> 'postgres' THEN
    RAISE EXCEPTION 'Organization status changes require an audited platform RPC'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.rbac_guard_org_status() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS rbac_org_status_guard ON public.accounts;
CREATE TRIGGER rbac_org_status_guard BEFORE UPDATE ON public.accounts
  FOR EACH ROW EXECUTE FUNCTION public.rbac_guard_org_status();

CREATE TABLE IF NOT EXISTS public.audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid REFERENCES public.accounts(id) ON DELETE RESTRICT,
  -- Immutable actor identifier, deliberately not an FK: deleting an auth user
  -- must neither delete nor mutate append-only evidence.
  actor_id uuid,
  actor_kind text NOT NULL CHECK (actor_kind IN ('member', 'platform_owner', 'system')),
  action text NOT NULL CHECK (btrim(action) <> ''),
  resource text,
  row_count integer CHECK (row_count >= 0),
  details jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(details) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_log_account_time_idx
  ON public.audit_log (account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS audit_log_actor_time_idx
  ON public.audit_log (actor_id, created_at DESC);
ALTER TABLE public.audit_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.audit_log FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.audit_log TO service_role;

CREATE OR REPLACE FUNCTION public.rbac_reject_audit_mutation()
RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'Audit history is append-only' USING ERRCODE = '42501';
END;
$$;
REVOKE ALL ON FUNCTION public.rbac_reject_audit_mutation() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS rbac_audit_immutable ON public.audit_log;
CREATE TRIGGER rbac_audit_immutable
  BEFORE UPDATE OR DELETE OR TRUNCATE ON public.audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION public.rbac_reject_audit_mutation();
