-- ============================================================
-- 108_contact_manual_name
--
-- Keep the optional customer name entered in the New Message dialog
-- after the WhatsApp profile name auto-syncs. The dialog's optional
-- name is stored here (manual_name) so the webhook can compose the
-- display name as "WhatsApp profile name (manual name)" instead of
-- overwriting it. Null for contacts whose name was never manually
-- entered through that dialog.
-- ============================================================

ALTER TABLE public.contacts
  ADD COLUMN IF NOT EXISTS manual_name text;
