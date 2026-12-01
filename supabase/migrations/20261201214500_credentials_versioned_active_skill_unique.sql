-- Allow multiple active versioned credentials for the same skill while keeping
-- legacy single-active-skill protection and replay safeguards.
-- Forward-only. Does not rewrite credential rows, invent versions, or touch Fabric.
-- Do not apply to hosted Supabase until explicitly approved.

BEGIN;

DO $$
BEGIN
  IF to_regclass('public.credentials') IS NULL THEN
    RAISE EXCEPTION 'public.credentials does not exist.';
  END IF;
END $$;

-- Replace the one-active-credential-per-skill rule with a legacy-only rule.
-- Versioned credentials are uniquely bound via competency_version_id instead.
DROP INDEX IF EXISTS public.credentials_active_user_skill_once;

CREATE UNIQUE INDEX IF NOT EXISTS credentials_active_legacy_user_skill_once
  ON public.credentials (user_id, skill_name)
  WHERE revoked_at IS NULL
    AND competency_version_id IS NULL
    AND skill_name IS NOT NULL
    AND btrim(skill_name) <> '';

-- One credential row per competency version (idempotent if 20261117200000 applied).
CREATE UNIQUE INDEX IF NOT EXISTS credentials_competency_version_once
  ON public.credentials (competency_version_id)
  WHERE competency_version_id IS NOT NULL;

-- Replay / duplicate evidence protection lives on competency_credential_versions
-- (evidence fingerprint + evidence reference uniques + immutability trigger).
-- Those objects are created by 20261117180000 / 20261117190000 when approved.

COMMIT;
