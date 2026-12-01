import { supabase } from "@/integrations/supabase/client";
import { MOODLE_SITE_URL, normalizeMoodleSiteUrl } from "@/lib/moodle-integration";
import type { DeclaredSkill } from "@/lib/sijil-data";
import { rowToReview } from "@/lib/db/peer-reviews";
import {
  attemptTaskLabel,
  fetchAttempt,
  fetchLatestCompletedMcqAttemptResult,
  isAttemptSubmitted,
  resolveAttempt,
} from "@/lib/db/practical-attempts";
import { fetchCredentials } from "@/lib/db/credentials";
import { apiRequest } from "@/services/api/client";
import { institutionDisplayName } from "@/lib/institution-routing";
import {
  lmsEvidenceMatchesSkill,
  matchesCompetency,
  moodleAssignmentMatchesSkill,
  type MoodleTrailEvidence,
} from "@/lib/moodle-evidence-matching";
import {
  evidenceLabelForAttempt,
  evidenceLabelForStage,
  nextStepForAttempt,
  nextStepForStage,
  pipelineStageLabel,
  resolveEffectivePipelineStage,
} from "@/lib/competency-pipeline";

export type ValidationSummary = {
  skillId: string;
  skill: string;
  pipelineStage: string;
  currentStageLabel: string;
  evidence: string;
  institution: string;
  nextStep: string;
  result: string;
  status: string;
  evaluatedOn: string;
  sources: string[];
  reviewCount: number;
  supportingRecords: number;
  latestActivity: string;
  task: string;
  assessmentCompleted?: boolean;
  assessmentScore?: number | null;
  hasEligiblePeerReview?: boolean;
  hasEvidence?: boolean;
  credentialId?: string | null;
  competencyVersionId?: string | null;
  anchorStatus?: string | null;
  readyForIssuance?: boolean;
  canIssue?: boolean;
  issuanceReason?: string | null;
  rows: { name: string; type: string; date: string; role: string }[];
  evidencePackageSent: boolean;
  institutionFeedback?: string;
};

function formatDate(value: unknown): string {
  if (!value) return "—";
  const raw = String(value).trim();
  if (!raw) return "—";
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString();
}

async function fetchMoodleEvidenceForSkill(
  userId: string,
  skill: DeclaredSkill,
): Promise<{ items: MoodleTrailEvidence[]; hasCompletedReview: boolean }> {
  const currentSite = normalizeMoodleSiteUrl(MOODLE_SITE_URL);

  const siteFilter = (query: any) => query.eq("moodle_site_url", currentSite);

  const [lmsAll, assignments, courses, feedback] = await Promise.all([
    safeQuery(
      () => siteFilter(
        supabase
          .from("lms_evidence")
          .select("*")
          .eq("user_id", userId),
      ).order("fetched_at", { ascending: false }),
      { data: [], error: null },
    ),
    safeQuery(
      () => siteFilter(
        supabase
          .from("moodle_assignments")
          .select("*")
          .eq("user_id", userId),
      ).order("synced_at", { ascending: false }),
      { data: [], error: null },
    ),
    safeQuery(
      () => siteFilter(
        supabase
          .from("moodle_courses")
          .select("moodle_course_id, fullname, shortname")
          .eq("user_id", userId),
      ),
      { data: [], error: null },
    ),
    safeQuery(
      () => siteFilter(
        supabase
          .from("moodle_feedback")
          .select("moodle_assignment_id, feedback_text, grader_id, synced_at, raw")
          .eq("user_id", userId),
      ),
      { data: [], error: null },
    ),
  ]);

  const courseNameById = new Map<number, string>();
  for (const row of courses.data ?? []) {
    const courseId = Number(row.moodle_course_id);
    if (!courseId) continue;
    courseNameById.set(
      courseId,
      String(row.fullname ?? row.shortname ?? `Course ${courseId}`),
    );
  }

  const feedbackByAssignment = new Map<number, string>();
  const reviewsByAssignment = new Map<number, { text: string; syncedAt: string }>();
  for (const row of feedback.data ?? []) {
    const assignmentId = Number(row.moodle_assignment_id);
    const text = String(row.feedback_text ?? "").trim();
    if (assignmentId && text) feedbackByAssignment.set(assignmentId, text);
    const source = String((row.raw as { source?: string } | null)?.source ?? "");
    if (assignmentId && text && Number(row.grader_id) > 0
      && /^mod_assign_get_(?:submission_status|grades)(?:\.|$)/.test(source)) {
      reviewsByAssignment.set(assignmentId, { text, syncedAt: String(row.synced_at ?? "") });
    }
  }

  const seen = new Set<string>();
  const items: MoodleTrailEvidence[] = [];
  const linkedAssignments = new Set<number>();
  const completedAssignmentReviews = new Set<number>();

  const pushItem = (item: MoodleTrailEvidence) => {
    if (seen.has(item.id)) return;
    seen.add(item.id);
    items.push(item);
  };

  for (const row of lmsAll.data ?? []) {
    const record = row as Record<string, unknown>;
    if (record.linked_skill_id === skill.id) {
      const raw = record.raw as { assignmentId?: unknown; feedback?: unknown } | null;
      const assignmentId = Number(raw?.assignmentId);
      if (assignmentId > 0) {
        linkedAssignments.add(assignmentId);
        const review = reviewsByAssignment.get(assignmentId);
        if (review && review.text === String(raw?.feedback ?? "").trim()
          && Number.isFinite(Date.parse(review.syncedAt))
          && Date.parse(review.syncedAt) === Date.parse(String(record.fetched_at ?? ""))) {
          completedAssignmentReviews.add(assignmentId);
        }
      }
    }
    if (!lmsEvidenceMatchesSkill(record, skill.id, skill.name)) continue;
    pushItem({
      id: `lms:${String(record.id)}`,
      name: String(record.text_preview ?? record.course_name ?? "LMS evidence"),
      courseName: String(record.course_name ?? "Moodle course"),
      grade: record.grade != null ? String(record.grade) : null,
      feedback: null,
      status: record.completion_status != null ? String(record.completion_status) : null,
      date: record.fetched_at != null ? String(record.fetched_at) : null,
    });
  }

  let hasCompletedReview = false;
  for (const row of assignments.data ?? []) {
    const record = row as Record<string, unknown>;
    const courseId = Number(record.moodle_course_id);
    const courseName = courseNameById.get(courseId) ?? String(record.course_name ?? "");
    const matchesSkill = moodleAssignmentMatchesSkill(record, skill.name)
      || matchesCompetency(courseName, skill.name);
    const assignmentId = Number(record.moodle_assignment_id);
    if (!matchesSkill && !linkedAssignments.has(assignmentId)) continue;
    // Moodle can release grader feedback independently of the numeric grade.
    if (completedAssignmentReviews.has(assignmentId)) {
      hasCompletedReview = true;
    }
    pushItem({
      id: `assignment:${String(record.id ?? assignmentId)}`,
      name: String(record.name ?? "Moodle assignment"),
      courseName: courseName || "Moodle course",
      grade: record.grade_formatted != null
        ? String(record.grade_formatted)
        : record.grade != null
          ? String(record.grade)
          : null,
      feedback: feedbackByAssignment.get(assignmentId) ?? null,
      status: record.submission_status != null ? String(record.submission_status) : null,
      date: String(record.graded_at ?? record.submitted_at ?? record.synced_at ?? ""),
    });
  }

  return { items, hasCompletedReview };
}

function reviewMatchesSkill(
  row: Record<string, unknown>,
  skillId: string,
  skillName: string,
): boolean {
  const rowSkillId = row.skill_id as string | null | undefined;
  if (rowSkillId) return rowSkillId === skillId;
  return String(row.skill ?? row.competency_name ?? "")
    .trim()
    .toLowerCase() === skillName.trim().toLowerCase();
}

async function fetchPeerReviewsForSkill(
  userId: string,
  skillId: string,
  skillName: string,
) {
  const [{ data: bySkillId, error: byIdError }, { data: legacyByName, error: byNameError }] = await Promise.all([
    supabase
      .from("peer_reviews")
      .select("*")
      .eq("learner_user_id", userId)
      .eq("skill_id", skillId)
      .order("created_at", { ascending: false }),
    supabase
      .from("peer_reviews")
      .select("*")
      .eq("learner_user_id", userId)
      .is("skill_id", null)
      .eq("skill", skillName)
      .order("created_at", { ascending: false }),
  ]);

  if (byIdError && byNameError) return [];

  const seen = new Set<string>();
  return [...(bySkillId ?? []), ...(legacyByName ?? [])]
    .filter((row) => {
      const id = row.id as string;
      if (seen.has(id)) return false;
      seen.add(id);
      return reviewMatchesSkill(row as Record<string, unknown>, skillId, skillName);
    });
}

function pushEvidenceRow(
  rows: ValidationSummary["rows"],
  params: { name: string; type: string; date: string; role: string },
) {
  rows.push(params);
}

async function safeQuery(fn: () => unknown, fallback: unknown): Promise<any> {
  try {
    return await fn();
  } catch (error) {
    console.warn("Validation trail query failed:", error);
    return fallback;
  }
}

export function createFallbackValidationSummary(skill: DeclaredSkill): ValidationSummary {
  const stage = skill.pipelineStage === "in_wallet" || skill.pipelineStage === "wallet_ready"
    ? "verification_pending"
    : skill.pipelineStage ?? "declared";
  return {
    skillId: skill.id,
    skill: skill.name,
    pipelineStage: stage,
    currentStageLabel: pipelineStageLabel(stage),
    evidence: evidenceLabelForStage(stage),
    institution: "—",
    nextStep: nextStepForStage(stage),
    result: "Pending",
    status: pipelineStageLabel(stage),
    evaluatedOn: "—",
    sources: ["No evidence yet"],
    reviewCount: 0,
    supportingRecords: 0,
    latestActivity: "—",
    task: "—",
    assessmentCompleted: false,
    rows: [],
    evidencePackageSent: false,
  };
}

export async function buildValidationSummary(
  userId: string,
  skill: DeclaredSkill,
  options?: { includeAssessmentProgress: boolean },
): Promise<ValidationSummary> {
  const [
    ghActs,
    moodleEvidence,
    ghRepos,
    supportingRecords,
    evidenceLinks,
    reviewRows,
    attempt,
    completedMcq,
    credentials,
    issuance,
  ] = await Promise.all([
    supabase
      .from("github_activities")
      .select("*")
      .eq("user_id", userId)
      .eq("linked_skill_id", skill.id)
      .order("occurred_at", { ascending: false })
      .limit(20),
    safeQuery(() => fetchMoodleEvidenceForSkill(userId, skill), { items: [], hasCompletedReview: false }),
    supabase
      .from("github_repos")
      .select("*")
      .eq("user_id", userId)
      .eq("linked_skill_id", skill.id)
      .limit(10),
    supabase
      .from("supporting_records")
      .select("*")
      .eq("user_id", userId)
      .eq("skill_id", skill.id)
      .order("occurred_at", { ascending: false }),
    safeQuery(
      () => supabase
        .from("skill_evidence_links")
        .select("match_reason, evidence_records(*)")
        .eq("user_id", userId)
        .eq("skill_id", skill.id),
      { data: [], error: null },
    ),
    safeQuery(
      () => fetchPeerReviewsForSkill(userId, skill.id, skill.name),
      [],
    ),
    safeQuery(() => options?.includeAssessmentProgress ? fetchAttempt(userId, skill.id) : resolveAttempt(userId, skill.id), null),
    options?.includeAssessmentProgress ? safeQuery(() => fetchLatestCompletedMcqAttemptResult(userId, skill.id), null) : null,
    options?.includeAssessmentProgress ? [] : safeQuery(() => fetchCredentials(userId), []),
    options?.includeAssessmentProgress ? safeQuery(() => apiRequest<{
      ready: boolean;
      reason: string | null;
      eligible?: boolean;
      credentialId?: string | null;
      versionId?: string | null;
      anchorStatus?: string | null;
    }>(`/credentials/readiness/${encodeURIComponent(skill.id)}`), null) : null,
  ]);

  const skillReviews = reviewRows.map((row: Record<string, unknown>) => rowToReview(row));
  const hasEligiblePeerReview = moodleEvidence.hasCompletedReview || reviewRows.some((row: Record<string, unknown>) =>
    row.learner_user_id === userId &&
    row.skill_id === skill.id &&
    row.context_status === "Context Verified" &&
    row.contributor_verification === "Contributor Verified" &&
    Number.isFinite(Date.parse(String(row.reviewed_at ?? ""))) &&
    ![row.status, row.review_status, row.verification_status].some((status) =>
      status != null && !["completed", "reviewed", "approved", "accepted", "verified"].includes(String(status).trim().toLowerCase()),
    ),
  );
  const rows: ValidationSummary["rows"] = [];
  const inWallet = options?.includeAssessmentProgress ? Boolean(issuance?.credentialId) : credentials.some(
    (c) => c.skill.trim().toLowerCase() === skill.name.trim().toLowerCase(),
  );

  for (const e of moodleEvidence.items) {
    const detail = [
      e.grade ? `Grade: ${e.grade}` : null,
      e.feedback ? `Feedback: ${e.feedback}` : null,
      e.status ? `Status: ${e.status}` : null,
    ].filter(Boolean).join(" · ");
    pushEvidenceRow(rows, {
      name: e.courseName !== e.name ? `${e.courseName} — ${e.name}` : e.name,
      type: "LMS",
      date: formatDate(e.date),
      role: detail || "Moodle evidence",
    });
  }
  for (const a of ghActs.data ?? []) {
    pushEvidenceRow(rows, {
      name: String(a.activity_title ?? "GitHub activity"),
      type: "GitHub",
      date: formatDate(a.occurred_at),
      role: "Code contribution",
    });
  }
  for (const r of ghRepos.data ?? []) {
    pushEvidenceRow(rows, {
      name: String(r.repo_name ?? r.full_name ?? "Repository"),
      type: "GitHub",
      date: formatDate(r.last_updated),
      role: "Repository",
    });
  }
  for (const record of supportingRecords.data ?? []) {
    pushEvidenceRow(rows, {
      name: String(record.title ?? "Uploaded evidence"),
      type: "Upload",
      date: formatDate(record.occurred_at ?? record.created_at),
      role: "Supporting record",
    });
  }
  for (const link of evidenceLinks.data ?? []) {
    const raw = link.evidence_records;
    const evidence = (Array.isArray(raw) ? raw[0] : raw) as Record<string, unknown> | null;
    if (!evidence) continue;
    pushEvidenceRow(rows, {
      name: String(evidence.repository_name ?? evidence.title ?? "Linked evidence"),
      type: String(evidence.source ?? "Evidence"),
      date: formatDate(evidence.last_updated ?? evidence.created_at),
      role: String(link.match_reason ?? "Mapped evidence"),
    });
  }
  if (attempt) {
    pushEvidenceRow(rows, {
      name: `Practical attempt ${attempt.attemptId}`,
      type: "Practical Submission",
      date: formatDate(attempt.startedAt),
      role: attempt.passed || attempt.status === "passed"
        ? "Passed practical task"
        : attempt.status === "submitted" || attempt.status === "auto_submitted"
          ? "Submitted — awaiting evaluation"
          : attempt.status === "in_progress"
            ? "In progress"
            : "Hands-on artifact",
    });
  }
  for (const r of skillReviews) {
    pushEvidenceRow(rows, {
      name: `${r.reviewerName} — ${r.reviewerRole}`,
      type: "Review",
      date: formatDate(r.date),
      role: "Peer review",
    });
  }

  const sources = [...new Set(rows.map((r) => r.type))];
  const supportingRecordCount = rows.length;
  const hasEvidence = supportingRecordCount > 0 || skill.status === "Evidence Linked";

  const dates = rows
    .map((r) => r.date)
    .filter((d) => d !== "—")
    .sort()
    .reverse();

  const progressStage = options?.includeAssessmentProgress
    && (skill.pipelineStage === "in_wallet" || skill.pipelineStage === "wallet_ready")
    ? "verification_pending" : skill.pipelineStage;
  const rawStage = resolveEffectivePipelineStage({ pipelineStage: progressStage }, {
    hasEvidence,
    attemptPassed: attempt?.passed === true || attempt?.status === "passed",
    attemptInProgress: !!attempt && ["in_progress", "submitted", "auto_submitted"].includes(attempt.status),
    inWallet,
    peerReviewCount: options?.includeAssessmentProgress ? undefined : skillReviews.length,
  });

  const pipelineStage = issuance?.eligible && !inWallet ? "wallet_ready" : rawStage;
  const currentStageLabel = issuance?.eligible && !inWallet ? "Ready for Issuance" : pipelineStageLabel(pipelineStage);
  const attemptSubmitted = isAttemptSubmitted(attempt);
  const submittedPractical = attempt?.skillId === skill.id &&
    ["submitted", "auto_submitted", "passed"].includes(attempt.status);
  const assessmentCompleted = issuance?.eligible === true || completedMcq !== null || submittedPractical;
  const assessmentScore = completedMcq ? completedMcq.percentage ?? null : submittedPractical ? attempt.score ?? null : null;

  return {
    skillId: skill.id,
    skill: skill.name,
    pipelineStage,
    currentStageLabel,
    evidence: evidenceLabelForAttempt(pipelineStage, attempt),
    institution: "—",
    nextStep: nextStepForAttempt(pipelineStage, attempt),
    result: attemptSubmitted || attempt?.passed ? "In progress" : "Pending",
    status: currentStageLabel,
    evaluatedOn: dates[0] ?? "—",
    sources: sources.length ? sources : ["No evidence yet"],
    reviewCount: skillReviews.length,
    supportingRecords: supportingRecordCount,
    latestActivity: dates[0] ?? "—",
    task: attemptTaskLabel(attempt),
    ...(options?.includeAssessmentProgress ? {
      assessmentCompleted, assessmentScore, hasEligiblePeerReview,
      hasEvidence: issuance?.eligible === true || rows.some((row) => row.type !== "Review" && row.type !== "Practical Submission"),
      credentialId: issuance?.credentialId ?? null,
      competencyVersionId: issuance?.versionId ?? null,
      anchorStatus: issuance?.anchorStatus ?? null,
      readyForIssuance: issuance?.eligible === true,
      canIssue: issuance?.eligible === true && issuance.ready === true,
      issuanceReason: issuance?.reason ?? null,
    } : {}),
    rows,
    evidencePackageSent: false,
  };
}

/** Build a read-only validation trail from a stored attestation request snapshot. */
export function buildValidationSummaryFromAttestation(
  request: import("@/lib/db/institution-attestation-requests").InstitutionAttestationRequest,
): ValidationSummary {
  const rows: ValidationSummary["rows"] = [];

  for (const item of request.moodleEvidence ?? []) {
    pushEvidenceRow(rows, {
      name: String(item.course_name ?? item.text_preview ?? "LMS evidence"),
      type: "LMS",
      date: formatDate(item.fetched_at ?? item.imported_at),
      role: "Primary evidence",
    });
  }
  for (const item of request.githubEvidence ?? []) {
    const isRepo = item.repo_name != null || item.full_name != null;
    pushEvidenceRow(rows, {
      name: String(item.activity_title ?? item.repo_name ?? item.full_name ?? "GitHub evidence"),
      type: "GitHub",
      date: formatDate(item.occurred_at ?? item.last_updated ?? item.synced_at),
      role: isRepo ? "Repository" : "Code contribution",
    });
  }
  for (const item of request.certificateEvidence ?? []) {
    pushEvidenceRow(rows, {
      name: String(item.title ?? "Certificate"),
      type: "Upload",
      date: formatDate(item.occurred_at ?? item.created_at),
      role: "Supporting record",
    });
  }
  for (const item of request.peerReviewEvidence ?? []) {
    pushEvidenceRow(rows, {
      name: `${String(item.reviewerName ?? "Reviewer")} — ${String(item.reviewerRole ?? "Peer")}`,
      type: "Review",
      date: formatDate(item.date),
      role: "Peer review",
    });
  }
  if (request.practicalTaskResult?.attemptId) {
    pushEvidenceRow(rows, {
      name: `Practical attempt ${request.practicalTaskResult.attemptId}`,
      type: "Practical Submission",
      date: formatDate(request.practicalTaskResult.submittedAt),
      role: request.practicalTaskResult.status === "Passed"
        ? "Passed practical task"
        : "Practical task submission",
    });
  }

  const dates = rows
    .map((r) => r.date)
    .filter((d) => d !== "—")
    .sort()
    .reverse();
  const sources = [...new Set(rows.map((r) => r.type))];
  const pipelineStage = request.currentStage || request.status;

  return {
    skillId: request.skillId,
    skill: request.competencyName,
    pipelineStage,
    currentStageLabel: pipelineStageLabel(pipelineStage),
    evidence: request.practicalTaskResult?.status === "Passed"
      ? "Practical Task Passed"
      : "Evidence snapshot",
    institution: institutionDisplayName(request.institutionName),
    nextStep: "Read-only attestation snapshot",
    result: request.status === "approved" ? "Approved" : request.status === "rejected" ? "Rejected" : "Pending",
    status: pipelineStageLabel(pipelineStage),
    evaluatedOn: dates[0] ?? "—",
    sources: sources.length ? sources : ["No evidence yet"],
    reviewCount: request.peerReviewEvidence?.length ?? 0,
    supportingRecords: rows.length,
    latestActivity: dates[0] ?? "—",
    task: request.practicalTaskResult?.title ?? "Practical task",
    rows,
    evidencePackageSent: request.status === "pending",
    institutionFeedback: request.institutionFeedback,
  };
}

export async function buildAllValidationSummaries(
  userId: string,
  skills: DeclaredSkill[],
  options?: { includeAssessmentProgress: boolean },
): Promise<ValidationSummary[]> {
  const summaries = await Promise.all(
    skills.map(async (skill) => {
      try {
        return await buildValidationSummary(userId, skill, options);
      } catch (error) {
        console.error("Validation summary failed for skill", skill.id, error);
        return createFallbackValidationSummary(skill);
      }
    }),
  );
  return summaries;
}
