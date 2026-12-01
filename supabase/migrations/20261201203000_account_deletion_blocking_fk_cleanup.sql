BEGIN;

-- Preserve counterpart interview history when one party erases their account.
-- Personal fields for the leaving party are anonymized below before SET NULL.
ALTER TABLE public.scheduled_interviews
  ALTER COLUMN recruiter_user_id DROP NOT NULL,
  ALTER COLUMN candidate_user_id DROP NOT NULL;

ALTER TABLE public.scheduled_interviews
  DROP CONSTRAINT IF EXISTS scheduled_interviews_recruiter_user_id_fkey,
  DROP CONSTRAINT IF EXISTS scheduled_interviews_candidate_user_id_fkey;

ALTER TABLE public.scheduled_interviews
  ADD CONSTRAINT scheduled_interviews_recruiter_user_id_fkey
    FOREIGN KEY (recruiter_user_id) REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD CONSTRAINT scheduled_interviews_candidate_user_id_fkey
    FOREIGN KEY (candidate_user_id) REFERENCES auth.users(id) ON DELETE SET NULL;

-- Learner skill / assessment rows historically referenced auth.users with NO ACTION,
-- which blocked DELETE FROM auth.users even after cascade-owned profile rows were gone.
DO $$
BEGIN
  IF to_regclass('public.declared_skills') IS NOT NULL THEN
    ALTER TABLE public.declared_skills DROP CONSTRAINT IF EXISTS declared_skills_user_id_fkey;
    ALTER TABLE public.declared_skills
      ADD CONSTRAINT declared_skills_user_id_fkey
      FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
  END IF;

  IF to_regclass('public.practical_attempts') IS NOT NULL THEN
    ALTER TABLE public.practical_attempts DROP CONSTRAINT IF EXISTS practical_attempts_user_id_fkey;
    ALTER TABLE public.practical_attempts
      ADD CONSTRAINT practical_attempts_user_id_fkey
      FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
  END IF;

  IF to_regclass('public.mcq_task_attempts') IS NOT NULL THEN
    ALTER TABLE public.mcq_task_attempts DROP CONSTRAINT IF EXISTS mcq_task_attempts_user_id_fkey;
    ALTER TABLE public.mcq_task_attempts DROP CONSTRAINT IF EXISTS mcq_task_attempts_learner_user_id_fkey;
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'mcq_task_attempts' AND column_name = 'user_id'
    ) THEN
      ALTER TABLE public.mcq_task_attempts
        ADD CONSTRAINT mcq_task_attempts_user_id_fkey
        FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
    END IF;
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'mcq_task_attempts' AND column_name = 'learner_user_id'
    ) THEN
      ALTER TABLE public.mcq_task_attempts
        ADD CONSTRAINT mcq_task_attempts_learner_user_id_fkey
        FOREIGN KEY (learner_user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
    END IF;
  END IF;

  IF to_regclass('public.peer_reviews') IS NOT NULL THEN
    ALTER TABLE public.peer_reviews DROP CONSTRAINT IF EXISTS peer_reviews_user_id_fkey;
    ALTER TABLE public.peer_reviews DROP CONSTRAINT IF EXISTS peer_reviews_reviewer_user_id_fkey;
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'peer_reviews' AND column_name = 'user_id'
    ) THEN
      ALTER TABLE public.peer_reviews
        ADD CONSTRAINT peer_reviews_user_id_fkey
        FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
    END IF;
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'peer_reviews' AND column_name = 'reviewer_user_id'
    ) THEN
      ALTER TABLE public.peer_reviews
        ADD CONSTRAINT peer_reviews_reviewer_user_id_fkey
        FOREIGN KEY (reviewer_user_id) REFERENCES auth.users(id) ON DELETE SET NULL;
    END IF;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.delete_own_sijil_account(p_user uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  optional_table text;
BEGIN
  PERFORM 1 FROM auth.users WHERE id = p_user FOR UPDATE;
  IF NOT FOUND THEN
    RETURN true;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = p_user AND role::text IN ('learner','recruiter'))
     OR EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = p_user AND role::text NOT IN ('learner','recruiter'))
  THEN
    RETURN false;
  END IF;
  IF EXISTS (SELECT 1 FROM public.account_deletion_objects(p_user)) THEN
    RAISE EXCEPTION 'Account still owns stored files';
  END IF;

  PERFORM set_config('sijil.erasing_account', p_user::text, true);

  -- Anonymize multi-party interviews before auth SET NULL.
  IF to_regclass('public.scheduled_interviews') IS NOT NULL THEN
    UPDATE public.scheduled_interviews SET
      candidate_user_id = NULL,
      candidate_name = 'Deleted user',
      candidate_email = '',
      notes = NULL,
      location_or_link = CASE
        WHEN mode = 'video_call' THEN 'Meeting link removed'
        ELSE coalesce(location_or_link, '')
      END,
      updated_at = now()
    WHERE candidate_user_id = p_user;

    UPDATE public.scheduled_interviews SET
      recruiter_user_id = NULL,
      recruiter_name = 'Deleted recruiter',
      recruiter_company = NULL,
      notes = NULL,
      updated_at = now()
    WHERE recruiter_user_id = p_user;
  END IF;

  -- Clear learner-owned skill / assessment rows that historically blocked auth deletion.
  IF to_regclass('public.peer_reviews') IS NOT NULL THEN
    DELETE FROM public.peer_reviews
      WHERE learner_user_id = p_user
         OR user_id = p_user;
    UPDATE public.peer_reviews
      SET reviewer_user_id = NULL
      WHERE reviewer_user_id = p_user;
  END IF;
  IF to_regclass('public.mcq_task_attempts') IS NOT NULL THEN
    DELETE FROM public.mcq_task_attempts
      WHERE user_id = p_user
         OR learner_user_id = p_user;
  END IF;
  IF to_regclass('public.practical_attempts') IS NOT NULL THEN
    DELETE FROM public.practical_attempts WHERE user_id = p_user;
  END IF;
  IF to_regclass('public.declared_skills') IS NOT NULL THEN
    DELETE FROM public.declared_skills WHERE user_id = p_user;
  END IF;

  FOREACH optional_table IN ARRAY ARRAY[
    'github_contribution_disclosures', 'github_contribution_proofs',
    'github_contribution_openings', 'github_contribution_snapshots',
    'zkp_policy_verifications', 'learner_disclosure_preferences', 'competency_credential_versions'
  ] LOOP
    IF to_regclass(format('public.%I', optional_table)) IS NOT NULL THEN
      EXECUTE format('DELETE FROM public.%I WHERE learner_user_id = $1', optional_table) USING p_user;
    END IF;
  END LOOP;
  IF to_regclass('public.zkp_notifications') IS NOT NULL THEN
    DELETE FROM public.zkp_notifications WHERE recipient_user_id = p_user;
  END IF;
  FOREACH optional_table IN ARRAY ARRAY[
    'zkp_verification_requests','zkp_score_verification_requests','recruiter_shortlist_entries'
  ] LOOP
    IF to_regclass(format('public.%I', optional_table)) IS NOT NULL THEN
      EXECUTE format('DELETE FROM public.%I WHERE learner_user_id = $1 OR recruiter_user_id = $1', optional_table)
        USING p_user;
    END IF;
  END LOOP;
  IF to_regclass('public.institution_attestation_requests') IS NOT NULL THEN
    UPDATE public.institution_attestation_requests SET reviewed_by = NULL WHERE reviewed_by = p_user;
  END IF;
  IF to_regclass('public.credential_anchor_reconciliations') IS NOT NULL THEN
    DELETE FROM public.credential_anchor_reconciliations WHERE requested_by = p_user
      OR credential_id IN (SELECT id FROM public.credentials WHERE user_id = p_user);
  END IF;
  IF to_regclass('public.credential_sd_claims') IS NOT NULL THEN
    DELETE FROM public.credential_sd_claims
      WHERE credential_id IN (SELECT id FROM public.credentials WHERE user_id = p_user);
  END IF;

  IF to_regclass('public.selective_disclosure_presentations') IS NOT NULL THEN
    DELETE FROM public.selective_disclosure_presentations WHERE learner_id = p_user;
    UPDATE public.selective_disclosure_presentations SET
      revoked_at = coalesce(revoked_at, now()),
      disclosed_payload = disclosed_payload - 'recipientUserId' - 'recipientName' - 'recipientOrganization',
      proof_value = NULL, updated_at = now()
      WHERE disclosed_payload ->> 'recipientUserId' = p_user::text;
  END IF;
  IF to_regclass('public.presentations') IS NOT NULL THEN
    DELETE FROM public.presentations WHERE user_id = p_user OR candidate_user_id = p_user
      OR credential_id IN (SELECT id FROM public.credentials WHERE user_id = p_user);
  END IF;

  IF to_regclass('public.linkedin_oauth_states') IS NOT NULL THEN
    DELETE FROM public.linkedin_oauth_states WHERE user_id = p_user;
  END IF;
  IF to_regclass('public.google_calendar_oauth_states') IS NOT NULL THEN
    DELETE FROM public.google_calendar_oauth_states WHERE admin_user_id = p_user;
  END IF;

  UPDATE public.credentials SET
    erased_uri_hash = encode(sha256(convert_to(credential_uri, 'UTF8')), 'hex'),
    credential_uri = id::text, user_id = NULL, holder_did = '',
    name = 'Deleted account credential', skill_name = NULL, proof = NULL, issuer_name = '', issuer_did = '',
    credential_document = NULL, supporting_records = 0,
    verification_status = 'Revoked', competency_version_id = NULL,
    revoked_at = coalesce(revoked_at, now()), revocation_reason = 'account_deleted',
    revoke_status = CASE WHEN revoke_status = 'revoked' THEN 'revoked' ELSE 'pending' END,
    revoke_attempts = CASE WHEN revoke_status = 'revoked' THEN revoke_attempts ELSE 0 END,
    revoke_last_error = NULL, updated_at = now()
  WHERE user_id = p_user;

  DELETE FROM auth.users WHERE id = p_user;
  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_own_sijil_account(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_own_sijil_account(uuid) TO service_role;

COMMIT;
