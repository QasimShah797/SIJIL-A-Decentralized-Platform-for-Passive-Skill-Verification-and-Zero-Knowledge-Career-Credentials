BEGIN;

-- Public legacy forms may store feedback but only trusted writers can certify context.
CREATE POLICY peer_reviews_public_submission_unverified ON public.peer_reviews
  AS RESTRICTIVE FOR INSERT TO anon
  WITH CHECK (
    context_status IS DISTINCT FROM 'Context Verified'
    AND context_verified IS NOT TRUE
    AND pg_catalog.to_jsonb(contributor_verification)
        IS DISTINCT FROM pg_catalog.to_jsonb('Contributor Verified'::text)
  );

-- Moodle sync writes feedback with the service role after fetching it from the LMS.
REVOKE INSERT, UPDATE ON public.moodle_feedback FROM anon, authenticated;

-- Deliver progress changes through the existing owner-scoped SELECT policies.
DO $$
DECLARE
  relation_name text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime' AND NOT puballtables) THEN
    FOREACH relation_name IN ARRAY ARRAY[
      'peer_reviews', 'moodle_feedback', 'lms_evidence', 'moodle_assignments',
      'github_repos', 'skill_evidence_links'
    ] LOOP
      IF NOT EXISTS (
        SELECT 1 FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = relation_name
      ) THEN
        EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', relation_name);
      END IF;
    END LOOP;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.submit_sijil_peer_review(p_token text, p_invite_id uuid, p_review jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  invite public.peer_review_invites%ROWTYPE;
  review public.peer_reviews%ROWTYPE;
  submitted_at timestamptz;
BEGIN
  SELECT * INTO invite FROM public.peer_review_invites
  WHERE id = p_invite_id AND token = p_token FOR UPDATE;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('status', 'invalid');
  END IF;
  IF invite.status = 'completed' OR invite.completed_review_id IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('status', 'completed');
  END IF;
  IF invite.expires_at <= pg_catalog.clock_timestamp() THEN
    RETURN pg_catalog.jsonb_build_object('status', 'expired');
  END IF;
  IF invite.status NOT IN ('pending', 'sent') OR NOT EXISTS (
    SELECT 1 FROM public.declared_skills
    WHERE id = invite.skill_id AND user_id = invite.learner_user_id
  ) THEN
    RETURN pg_catalog.jsonb_build_object('status', 'invalid');
  END IF;

  -- Decode against the real column types (including JSONB verification and text ratings).
  review := pg_catalog.jsonb_populate_record(NULL::public.peer_reviews, p_review);
  submitted_at := pg_catalog.clock_timestamp();
  INSERT INTO public.peer_reviews (
    learner_user_id, user_id, reviewer_name, reviewer_role, reviewer_email, source, origin,
    skill, skill_id, project_id, project_name, evidence_record_id, evidence_label, evidence_url,
    rating, comment, recommendation, review_date, reviewed_at, review_type, context_status,
    contributor_verification, trust_weight, trust_weight_score, relationship, imported, external_reference,
    verification_status, status, context_verified
  ) VALUES (
    invite.learner_user_id, invite.learner_user_id, review.reviewer_name, invite.contributor_role,
    invite.contributor_email, invite.source, 'SIJIL', invite.skill, invite.skill_id,
    invite.project_id, invite.project_name, invite.evidence_record_id, review.evidence_label, review.evidence_url,
    review.rating, review.comment, review.recommendation, submitted_at,
    submitted_at, review.review_type, review.context_status,
    review.contributor_verification, review.trust_weight, review.trust_weight_score,
    invite.relationship, false, 'sijil-invite:' || invite.id::text,
    CASE WHEN review.context_status = 'Context Verified' THEN 'verified' END,
    'completed', review.context_status = 'Context Verified'
  ) RETURNING * INTO review;

  UPDATE public.peer_review_invites
  SET status = 'completed', completed_review_id = review.id
  WHERE id = invite.id;

  RETURN pg_catalog.jsonb_build_object('status', 'submitted', 'review', pg_catalog.to_jsonb(review));
END;
$$;

REVOKE ALL ON FUNCTION public.submit_sijil_peer_review(text, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_sijil_peer_review(text, uuid, jsonb) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
