-- ============================================================
-- 086_waba_number_auto_provision
--
-- Webhook-driven number onboarding: when Meta delivers events for a
-- phone number on an already-connected WABA that has no
-- whatsapp_config row yet (a line added in WhatsApp Manager /
-- Business Suite, or the first number of a partner-onboarded WABA),
-- the app provisions the row automatically instead of requiring the
-- manual ID-paste setup.
--
-- `source` gains two values:
--   'auto'               — detected on a WABA already connected in the
--                          CRM; token copied from a sibling row.
--   'partner_onboarding' — first number(s) of a WABA onboarded through
--                          the platform console's partner flow; token
--                          is the platform system-user token.
--
-- Same drop/re-add pattern as migration 047 — the CHECK is the only
-- thing standing between 'manual'/'embedded_signup' and arbitrary
-- strings, so widening it is safe and idempotent.
-- ============================================================

ALTER TABLE whatsapp_config DROP CONSTRAINT IF EXISTS whatsapp_config_source_check;
ALTER TABLE whatsapp_config
  ADD CONSTRAINT whatsapp_config_source_check
  CHECK (source IN ('manual', 'embedded_signup', 'auto', 'partner_onboarding'));
