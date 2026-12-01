BEGIN;

-- Reviews shared with recruiters are served through selective disclosure.
DROP POLICY IF EXISTS peer_reviews_select_recruiter ON public.peer_reviews;
DROP POLICY IF EXISTS peer_reviews_select_reviewer ON public.peer_reviews;
CREATE POLICY peer_reviews_recruiter_disclosure_only ON public.peer_reviews
  AS RESTRICTIVE FOR SELECT TO authenticated
  USING (auth.uid() = learner_user_id OR NOT public.has_role(auth.uid(), 'recruiter'));
CREATE POLICY peer_reviews_client_submission_unverified ON public.peer_reviews
  AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (
    learner_user_id = auth.uid() AND user_id = auth.uid()
    AND context_status = 'Context Pending' AND context_verified IS FALSE
    -- Hosted stores JSONB while the baseline schema stores text.
    AND pg_catalog.to_jsonb(contributor_verification)
        IS DISTINCT FROM pg_catalog.to_jsonb('Contributor Verified'::text)
  );

-- The public review form resolves bearer links through the backend.
DROP POLICY IF EXISTS peer_review_invites_select_reviewer ON public.peer_review_invites;
DROP POLICY IF EXISTS peer_review_invites_select_institution ON public.peer_review_invites;
DROP POLICY IF EXISTS peer_review_invites_insert_learner ON public.peer_review_invites;
DROP POLICY IF EXISTS peer_review_invites_update_learner ON public.peer_review_invites;
DROP POLICY IF EXISTS review_requests_select_reviewer ON public.review_requests;
DROP POLICY IF EXISTS review_requests_select_institution ON public.review_requests;

CREATE FUNCTION public.submit_sijil_peer_review(p_token text, p_invite_id uuid, p_review jsonb)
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
    verification_status
  ) VALUES (
    invite.learner_user_id, invite.learner_user_id, review.reviewer_name, invite.contributor_role,
    invite.contributor_email, invite.source, 'SIJIL', invite.skill, invite.skill_id,
    invite.project_id, invite.project_name, invite.evidence_record_id, review.evidence_label, review.evidence_url,
    review.rating, review.comment, review.recommendation, submitted_at,
    submitted_at, review.review_type, review.context_status,
    review.contributor_verification, review.trust_weight, review.trust_weight_score,
    -- A pending review must not inherit the hosted "verified" default.
    invite.relationship, false, 'sijil-invite:' || invite.id::text, NULL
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
