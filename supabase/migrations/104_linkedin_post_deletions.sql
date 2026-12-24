-- 104_linkedin_post_deletions.sql
-- Soft-delete support for LinkedIn posts removed directly on LinkedIn.
-- Sync reconciliation marks rows deleted when they no longer exist on
-- the connected Company Page; the UI hides them while preserving
-- metrics history and audit data.

ALTER TABLE public.linkedin_posts
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_linkedin_posts_config_active
  ON public.linkedin_posts (linkedin_config_id, published_at DESC NULLS LAST)
  WHERE deleted_at IS NULL;
