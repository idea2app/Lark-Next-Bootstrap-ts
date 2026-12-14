-- Install with a privileged SQL connection. Grant access only to the private
-- backend role; a role without BYPASSRLS also needs an explicit policy:
-- CREATE POLICY edit_history_backend ON public.edit_history
--   TO backend_role USING (true) WITH CHECK (true);
-- GRANT SELECT, INSERT ON public.edit_history TO backend_role;
-- Replace backend_role with the actual private role. Revoke existing direct
-- grants from every anonymous and browser-facing role:
-- REVOKE ALL ON public.edit_history FROM anonymous_role, browser_role;
-- Remove inherited privileges through role memberships and review existing
-- policies as well; table owners and BYPASSRLS roles bypass row security.
CREATE TABLE IF NOT EXISTS public.edit_history (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  "eventId" text NOT NULL,
  "eventIndex" integer NOT NULL CHECK ("eventIndex" >= 0),
  action text NOT NULL CHECK (action IN ('record_added', 'record_edited', 'record_deleted')),
  "appId" text NOT NULL,
  "tenantKey" text NOT NULL,
  "fileToken" text NOT NULL,
  "tableId" text NOT NULL,
  "recordId" text NOT NULL,
  revision bigint,
  operator jsonb,
  "beforeFields" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "afterFields" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "createdAt" bigint NOT NULL CHECK ("createdAt" > 0),
  UNIQUE ("appId", "tenantKey", "eventId", "eventIndex")
);

CREATE INDEX IF NOT EXISTS edit_history_record_created_idx
ON public.edit_history ("fileToken", "tableId", "recordId", "createdAt" DESC, "eventId" DESC, "eventIndex" DESC, id DESC);

ALTER TABLE public.edit_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.edit_history FROM PUBLIC;
