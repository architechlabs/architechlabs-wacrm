-- RBAC phase 1: additive only. No owner assignment or tenant policy changes.
CREATE TABLE IF NOT EXISTS public.platform_owner (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  user_id uuid NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE RESTRICT
);
ALTER TABLE public.platform_owner ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.platform_owner FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.platform_owner TO service_role;

CREATE OR REPLACE FUNCTION public.is_platform_owner()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.platform_owner WHERE user_id = (SELECT auth.uid())
  );
$$;
ALTER FUNCTION public.is_platform_owner() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.is_platform_owner() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_platform_owner() TO authenticated, service_role;
