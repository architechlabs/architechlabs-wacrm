-- ============================================================
-- 112_call_source_and_dept_routing
--
-- Phase 2 + 4 of the department/SLA roadmap:
--   * voice_calls.deeplink_payload — the raw `biz_payload` a caller
--     tapped in a wa.me/call deep link, echoed back by Meta's Calling
--     API webhooks as `deeplink_payload` (or `cta_payload` for CTWA
--     calls). Written by the webhook's source backfill; doubles as the
--     call's source label and — when it matches a department slug —
--     resolves voice_calls.department_id.
--   * department_members.last_assigned_at — the round-robin cursor for
--     department assignment (oldest-assigned active member goes next).
--   * Member-scoped department visibility: agents can read the
--     departments they belong to (and those departments' member rows)
--     so the inbox can render department badges/filters and the
--     automation builder can offer routing targets without handing
--     every agent settings.view. Admins (settings.view) keep reading
--     everything; writes stay settings.manage.
-- ============================================================

ALTER TABLE public.voice_calls
  ADD COLUMN IF NOT EXISTS deeplink_payload text;

ALTER TABLE public.department_members
  ADD COLUMN IF NOT EXISTS last_assigned_at timestamptz;

-- Recursion-safe membership test. The SELECT policies on departments /
-- department_members need to ask "is the caller a member of THIS
-- department", which is itself a department_members read — a direct
-- EXISTS subquery would recurse through RLS. Same escape hatch as
-- is_active_member / has_permission: SECURITY DEFINER owned by postgres
-- (the table owner) bypasses RLS for the inner query.
CREATE OR REPLACE FUNCTION public.is_department_member(
  target_account_id uuid,
  target_department_id uuid
)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.department_members dm
    JOIN public.account_members m
      ON m.account_id = dm.account_id AND m.user_id = dm.user_id
    JOIN public.accounts a ON a.id = dm.account_id
    WHERE dm.account_id = target_account_id
      AND dm.department_id = target_department_id
      AND dm.user_id = (SELECT auth.uid())
      AND m.status = 'active'
      AND a.status = 'active'
  );
$$;

GRANT EXECUTE ON FUNCTION public.is_department_member(uuid, uuid)
  TO authenticated, service_role;

-- SELECT widening only; INSERT/UPDATE/DELETE stay settings.manage
-- exactly as installed by migration 111's module_policies call.
DROP POLICY IF EXISTS rbac_select ON public.departments;
CREATE POLICY rbac_select ON public.departments FOR SELECT TO authenticated
  USING (
    public.has_permission(account_id, 'settings.view')
    OR public.is_department_member(account_id, id)
  );

DROP POLICY IF EXISTS rbac_select ON public.department_members;
CREATE POLICY rbac_select ON public.department_members FOR SELECT TO authenticated
  USING (
    public.has_permission(account_id, 'settings.view')
    OR public.is_department_member(account_id, department_id)
  );
