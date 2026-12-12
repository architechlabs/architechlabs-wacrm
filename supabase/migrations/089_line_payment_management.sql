-- ============================================================
-- 089_line_payment_management
--
-- Admin / Platform Owner payment management on /billing:
--   1. whatsapp_config.billing_paused (+ timestamp + reason)
--   2. line_payment_links (Razorpay payment links per line)
--   3. Explicit RLS + RBAC policies
-- ============================================================

-- ------------------------------------------------------------
-- 1. Pause/resume outbound sending per line for billing
-- ------------------------------------------------------------
ALTER TABLE public.whatsapp_config
  ADD COLUMN IF NOT EXISTS billing_paused BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS billing_paused_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS billing_pause_reason TEXT;

-- ------------------------------------------------------------
-- 2. line_payment_links (Razorpay payment links per line)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.line_payment_links (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  whatsapp_config_id UUID NOT NULL REFERENCES public.whatsapp_config(id) ON DELETE CASCADE,
  razorpay_link_id TEXT NOT NULL UNIQUE,
  short_url TEXT NOT NULL,
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  currency TEXT NOT NULL DEFAULT 'INR',
  description TEXT,
  customer_name TEXT,
  customer_phone TEXT,
  customer_email TEXT,
  status TEXT NOT NULL DEFAULT 'created'
    CHECK (status IN ('created', 'paid', 'partially_paid', 'expired', 'cancelled')),
  paid_at TIMESTAMPTZ,
  created_by_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_line_payment_links_config_created
  ON public.line_payment_links (whatsapp_config_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_line_payment_links_account
  ON public.line_payment_links (account_id);

-- ------------------------------------------------------------
-- 3. Grants & Row Level Security
-- ------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON public.line_payment_links
TO authenticated, service_role;

ALTER TABLE public.line_payment_links ENABLE ROW LEVEL SECURITY;

SELECT rbac_private.install('settings', 'line_payment_links',
  'public.has_permission(account_id, ''settings.edit'')',
  'public.has_permission(account_id, ''settings.edit'')',
  'public.has_permission(account_id, ''settings.edit'')',
  'public.has_permission(account_id, ''settings.edit'')');
