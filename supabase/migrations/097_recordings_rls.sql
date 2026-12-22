-- ============================================================
-- 097_recordings_rls
--
-- The Recordings section (/recordings) is gated by the
-- `calls.recordings` permission ("Listen to Call Recordings").
-- Today voice_calls SELECT requires inbox.view + line access, so a
-- member granted only calls.recordings would see an empty page.
--
-- Add a permissive, line-scoped SELECT policy for recorded rows:
--   * recording_path IS NOT NULL  — only rows that actually have audio
--   * has_permission(account_id, 'calls.recordings')
--   * can_access_line(account_id, whatsapp_config_id)
--
-- Admins get all lines; members see their granted lines. Postgres
-- ORs permissive policies, so the existing inbox-based rbac_select
-- policy is untouched.
--
-- NOTE: rbac_private.install drops every policy on a table when it is
-- re-run — a future migration that re-installs voice_calls policies
-- must preserve this one.
-- ============================================================

DROP POLICY IF EXISTS voice_calls_recordings_select ON public.voice_calls;
CREATE POLICY voice_calls_recordings_select ON public.voice_calls
  FOR SELECT TO authenticated
  USING (
    recording_path IS NOT NULL
    AND public.has_permission(account_id, 'calls.recordings')
    AND public.can_access_line(account_id, whatsapp_config_id)
  );
