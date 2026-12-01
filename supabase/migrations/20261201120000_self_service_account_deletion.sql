BEGIN;

-- Retain only the credential data needed to recognize revocation and process the ledger outbox.
ALTER TABLE public.credentials ALTER COLUMN user_id DROP NOT NULL;
ALTER TABLE public.credentials ADD COLUMN IF NOT EXISTS erased_uri_hash text;
CREATE UNIQUE INDEX IF NOT EXISTS credentials_erased_uri_hash_idx
  ON public.credentials (erased_uri_hash) WHERE erased_uri_hash IS NOT NULL;
CREATE POLICY credentials_hide_erased_accounts ON public.credentials AS RESTRICTIVE
  FOR SELECT TO authenticated USING (user_id IS NOT NULL);

-- These original tables were scoped by UUID but did not reference Auth. NOT VALID
-- permits pre-existing orphan rows while enforcing ownership for subsequent writes.
DO $$
DECLARE relation_name text;
BEGIN
  FOREACH relation_name IN ARRAY ARRAY['user_roles','learner_profiles','recruiter_profiles',
    'github_repos','github_repo_contributors','lms_connections','lms_evidence']
  LOOP
    IF to_regclass(format('public.%I', relation_name)) IS NOT NULL
       AND EXISTS (SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = relation_name AND column_name = 'user_id')
    THEN
      EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT account_owner_auth_fk
        FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE NOT VALID', relation_name);
    END IF;
  END LOOP;
END $$;

CREATE FUNCTION public.account_deletion_objects(p_user uuid)
RETURNS TABLE(bucket_id text, object_name text)
LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$
  SELECT o.bucket_id, o.name
  FROM storage.objects o
  WHERE EXISTS (SELECT 1 FROM auth.users u WHERE u.id = p_user)
    AND (
      coalesce(o.owner_id, o.owner::text) = p_user::text
      OR (o.owner_id IS NULL AND o.owner IS NULL
        AND o.bucket_id IN ('profile-avatars', 'skill-evidence', 'lms-transcripts')
        AND split_part(o.name, '/', 1) = p_user::text)
    )
  ORDER BY o.bucket_id, o.name
  LIMIT 100;
$$;

-- Serialize user-owned uploads with final account deletion. A still-valid JWT
-- from a deleted account must not be able to recreate an owned storage object.
CREATE FUNCTION public.account_storage_owner_exists()
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM 1 FROM auth.users WHERE id = auth.uid() FOR KEY SHARE;
  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.account_storage_owner_exists() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.account_storage_owner_exists() TO authenticated;
CREATE POLICY account_storage_insert_requires_owner ON storage.objects AS RESTRICTIVE
  FOR INSERT TO authenticated WITH CHECK (public.account_storage_owner_exists());
CREATE POLICY account_storage_update_requires_owner ON storage.objects AS RESTRICTIVE
  FOR UPDATE TO authenticated WITH CHECK (public.account_storage_owner_exists());

-- Allow erasure for only the row owner in the privileged deletion transaction.
-- Ordinary updates and deletes on trusted proof records remain forbidden.
CREATE OR REPLACE FUNCTION public.prevent_github_zkp_record_changes()
RETURNS trigger LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_user = 'postgres'
    AND current_setting('sijil.erasing_account', true) = OLD.learner_user_id::text
  THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Trusted GitHub ZKP records cannot be modified or deleted';
END;
$$;

CREATE FUNCTION public.delete_own_sijil_account(p_user uuid)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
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
  -- Optional modules may be absent on deployments that have not enabled them.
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

  -- Remove owner shares and revoke targeted shares granted by other learners to this recruiter.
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

  -- Auth deletion and the remaining ownership cascades commit with the revocations.
  DELETE FROM auth.users WHERE id = p_user;
  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.account_deletion_objects(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.delete_own_sijil_account(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.account_deletion_objects(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.delete_own_sijil_account(uuid) TO service_role;

COMMIT;
