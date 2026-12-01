import type { WalletCompetencyRecordView } from "../types/wallet.types";
import type { EvidenceModes } from "./share-evidence-summary";
import type { SupabaseClient } from "@supabase/supabase-js";
import { AppError } from "../utils/AppError";

type Row = Record<string, unknown>;

function object(value: unknown): Row {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
}

function text(value: unknown, limit = 180): string {
  if (typeof value !== "string") return "";
  return value.replace(/https?:\/\/\S+|\b[\w.%+-]+@[\w.-]+\.[a-z]{2,}\b|\/(?:review\/(?:request|invite)|api\/reviews\/(?:request|submit))\/\S+/gi, "[redacted]")
    .trim().slice(0, limit);
}

function numeric(value: unknown): number | null {
  if (typeof value !== "number" && !(typeof value === "string" && /^\s*\d+(?:\.\d+)?\s*$/.test(value))) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function date(value: unknown): string | null {
  const epoch = numeric(value);
  const ms = epoch != null ? (epoch > 0 && epoch < 1e12 ? epoch * 1000 : epoch)
    : typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(ms) && ms > 0 && ms <= 8.64e15 ? new Date(ms).toISOString() : null;
}

function restricted(row: Row): boolean {
  const truthy = (value: unknown) => /^(1|true|yes)$/i.test(String(value));
  return [row.hidden, row.gradehidden, row.gradeishidden, row.hiddenuntil, row.gradehiddenuntil]
    .some((value) => truthy(value) || (numeric(value) ?? 0) > 0)
    || [row.grade_released, row.released, row.gradereleased].some((value) => /^(0|false|no)$/i.test(String(value)))
    || (text(row.workflowstate) !== "" && !/^released$/i.test(String(row.workflowstate)));
}

function unsubmitted(value: unknown) {
  return /^(?:new|draft|pending|ungraded|unreleased|unsubmitted|not[ _-]submitted)$/i.test(String(value).trim());
}

function grade(row: Row) {
  const marks = numeric(row.grade);
  const maximum = numeric(row.grade_max);
  if (marks == null || maximum == null || maximum <= 0 || marks < 0) return null;
  return { obtainedMarks: marks, maximumMarks: maximum, percentage: Math.round(marks / maximum * 10000) / 100 };
}

function moodleSite(row: Row) {
  return String(row.moodle_site_url ?? "").trim().toLowerCase().replace(/\/+$/, "");
}

function courseBinding(row: Row) {
  return `${moodleSite(row)}|${String(row.moodle_course_id ?? "")}`;
}

export function buildRecruiterEvidenceDetails(record: WalletCompetencyRecordView, modes: EvidenceModes, includeCompetency: boolean) {
  const bundle = record.evidencePackage;
  const sharedGrades = modes.lms_evidence === "details";
  const sharedReviews = modes.peer_reviews === "details";
  const courses = new Map(bundle.lms.courses.map((row) => [
    courseBinding(row), text(row.fullname) || text(row.shortname),
  ]));
  const rows: Array<{ course: string; activity: string; kind: string; obtainedMarks: number; maximumMarks: number; percentage: number; gradedOn: string | null; feedback?: string }> = [];
  const reviews: Array<{ reviewer: string; source: "Moodle Teacher" | "GitHub Contributor"; project: string; competency: string; rating: number | null; recommendation: string; feedback: string; submittedAt: string }> = [];
  const seenAssignments = new Set<string>();

  for (const row of sharedGrades || sharedReviews ? bundle.lms.assignments : []) {
    const raw = object(row.raw);
    if (row.grade_released !== true || unsubmitted(object(raw.submission).status)
      || unsubmitted(object(object(raw.lastAttempt).submission).status)
      || restricted(raw) || restricted(object(raw.gradeReport))
      || restricted(object(raw.grade)) || !/^graded$/i.test(String(row.submission_status))) continue;
    const marks = grade(row);
    const course = courses.get(courseBinding(row)) || text(row.course_name);
    const activity = text(row.name);
    const assignmentId = String(row.moodle_assignment_id ?? "");
    if (!marks || !course || !activity || !assignmentId || seenAssignments.has(assignmentId)) continue;
    seenAssignments.add(assignmentId);
    const gradedOn = date(row.graded_at);
    const feedback = sharedReviews ? bundle.teacherFeedback.find((candidate) =>
      String(candidate.moodle_assignment_id ?? "") === assignmentId
      && (numeric(candidate.grader_id) ?? 0) > 0
      && /^mod_assign_get_(?:submission_status|grades)(?:\.|$)/.test(String(candidate.feedback_source))
      && Boolean(text(candidate.feedback_text))
      && candidate.reviewed_at != null && candidate.reviewed_at === row.synced_at
      && text(candidate.feedback_text, 5000) === text(row.feedback, 5000),
    ) : undefined;
    const feedbackText = text(feedback?.feedback_text, 5000);
    if (sharedGrades) rows.push({ course, activity, kind: "assignment", ...marks, gradedOn, ...(feedbackText ? { feedback: feedbackText } : {}) });
    if (feedbackText && gradedOn) reviews.push({
      reviewer: "", source: "Moodle Teacher", project: course, competency: includeCompetency ? text(record.competencyName) : "",
      rating: null, recommendation: "", feedback: feedbackText, submittedAt: gradedOn,
    });
  }

  if (sharedGrades) for (const row of bundle.lms.grades) {
    const raw = object(row.raw);
    const kind = text(raw.itemmodule || row.item_type, 35).toLowerCase();
    // Assignment rows above carry explicit release and submission state. Other module
    // grades must come from the restricted-grade-aware learner grade report.
    if (!kind || ["assign", "assignment", "course", "category", "manual"].includes(kind)
      || !(raw._source === "gradereport_user_get_grade_items"
        || (raw._source == null && raw.itemtype === "mod" && raw.itemmodule === kind))
      || restricted(raw) || raw.submitted === false || unsubmitted(raw.submission_status ?? raw.status)) continue;
    const marks = grade(row);
    const course = courses.get(courseBinding(row));
    const activity = text(row.item_name);
    const gradedOn = date(raw.gradedategraded ?? raw.dategraded);
    const feedback = sharedReviews ? text(raw.feedback ?? raw.feedbackcontent ?? raw.feedbacktext, 5000) : "";
    if (marks && course && activity && gradedOn) rows.push({ course, activity, kind, ...marks, gradedOn, ...(feedback ? { feedback } : {}) });
  }

  if (sharedReviews) for (const row of [...bundle.github.reviews, ...bundle.peerReviews]) {
    const submittedAt = date(row.reviewed_at ?? row.review_date);
    const feedback = text(row.comment, 5000) || text(row.review_text, 5000);
    if (row.skill_id !== record.competencyId || row.learner_user_id !== record.learnerId
      || row.context_status !== "Context Verified" || row.contributor_verification !== "Contributor Verified"
      || !/^github$/i.test(String(row.source)) || !submittedAt
      || !/^(?:completed|reviewed|verified|approved|accepted)$/i.test(String(row.status))) continue;
    const imported = row.imported === true;
    const rating = imported ? null : numeric(row.rating);
    reviews.push({
      reviewer: text(row.reviewer_name), source: "GitHub Contributor", project: text(row.project_name),
      competency: includeCompetency ? text(record.competencyName) : "",
      rating: rating != null && Number.isInteger(rating) && rating >= 1 && rating <= 5 ? rating : null,
      recommendation: imported ? "" : text(row.recommendation),
      feedback,
      submittedAt,
    });
  }

  return { version: 1, competencyId: record.competencyId, ...(rows.length ? { moodle: rows } : {}), ...(reviews.length ? { reviews } : {}) };
}

/** Fetch fresh, owned source rows only for the selected competency's linked evidence. */
export async function loadRecruiterEvidenceDetails(
  client: SupabaseClient, record: WalletCompetencyRecordView, modes: EvidenceModes, includeCompetency: boolean,
) {
  const evidence = record.evidencePackage;
  const shareReviews = modes.peer_reviews === "details";
  const shareGrades = modes.lms_evidence === "details";
  const ids = (rows: Row[], key: string) => [...new Set(rows.map((row) => String(row[key] ?? "")).filter(Boolean))];
  const assignmentIds = ids(evidence.lms.assignments, "moodle_assignment_id");
  const gradeIds = ids(evidence.lms.grades, "item_id");
  const reviewIds = ids([...evidence.peerReviews, ...evidence.github.reviews], "id");
  const courseIds = ids([...evidence.lms.assignments, ...evidence.lms.grades], "moodle_course_id");
  const [assignments, grades, feedback, reviews, courses] = await Promise.all([
    (shareGrades || shareReviews) && assignmentIds.length ? client.from("moodle_assignments")
      .select("moodle_assignment_id,moodle_course_id,name,submission_status,grade,grade_max,graded_at,grade_released,synced_at,moodle_site_url,feedback,raw")
      .eq("user_id", record.learnerId).in("moodle_assignment_id", assignmentIds) : null,
    shareGrades && gradeIds.length ? client.from("moodle_grades")
      .select("moodle_course_id,item_id,item_name,item_type,grade,grade_max,moodle_site_url,raw")
      .eq("user_id", record.learnerId).in("item_id", gradeIds) : null,
    shareReviews && assignmentIds.length ? client.from("moodle_feedback")
      .select("moodle_assignment_id,moodle_site_url,feedback_text,grader_id,synced_at,raw")
      .eq("user_id", record.learnerId).in("moodle_assignment_id", assignmentIds) : null,
    shareReviews && reviewIds.length ? client.from("peer_reviews")
      .select("learner_user_id,skill_id,reviewer_name,project_name,source,origin,imported,context_status,contributor_verification,status,verification_status,rating,recommendation,review_text,comment,reviewed_at,review_date")
      .eq("learner_user_id", record.learnerId).eq("skill_id", record.competencyId).in("id", reviewIds) : null,
    (shareGrades || shareReviews) && courseIds.length ? client.from("moodle_courses")
      .select("moodle_course_id,fullname,shortname,moodle_site_url")
      .eq("user_id", record.learnerId).in("moodle_course_id", courseIds) : null,
  ]);
  if ([assignments, grades, feedback, reviews, courses].some((result) => result?.error)) {
    throw new AppError("Could not verify linked Moodle or Peer Review details. Try again before sharing.", 503);
  }
  const sameBinding = (current: Row, linked: Row, id: string) =>
    String(current[id]) === String(linked[id])
    && courseBinding(current) === courseBinding(linked);
  const linkedAssignments = (assignments?.data ?? []).filter((row) =>
    evidence.lms.assignments.some((linked) => sameBinding(row, linked, "moodle_assignment_id")));
  const linkedGrades = (grades?.data ?? []).filter((row) =>
    evidence.lms.grades.some((linked) => sameBinding(row, linked, "item_id")));
  const linkedFeedback = (feedback?.data ?? []).filter((row) => linkedAssignments.some((assignment) =>
    row.moodle_assignment_id === assignment.moodle_assignment_id && moodleSite(row) === moodleSite(assignment)))
    .map((row) => ({ ...row, reviewed_at: row.synced_at, feedback_source: object(row.raw).source }));
  return buildRecruiterEvidenceDetails({
    ...record,
    evidencePackage: {
      ...evidence,
      lms: { ...evidence.lms, courses: courses?.data ?? [], assignments: linkedAssignments, grades: linkedGrades },
      github: { ...evidence.github, reviews: [] },
      peerReviews: reviews?.data ?? [],
      teacherFeedback: linkedFeedback,
    },
  }, modes, includeCompetency);
}

/** Read only the signed snapshot for the current presentation and its selected fields. */
export function recruiterEvidenceForPresentation(payload: Row, competencyId: string, selectedFields: unknown) {
  const snapshot = object(payload.recruiterEvidenceDetails);
  if (snapshot.version !== 1 || snapshot.competencyId !== competencyId || !Array.isArray(selectedFields)) return null;
  const modes = object(payload.evidenceModes);
  const moodleAllowed = selectedFields.includes("lms_evidence") && modes.lms_evidence === "details";
  const reviewsAllowed = selectedFields.includes("peer_reviews") && modes.peer_reviews === "details";
  const moodle = moodleAllowed && Array.isArray(snapshot.moodle) ? snapshot.moodle.map((value: unknown) => {
    const { feedback, ...grade } = object(value);
    return reviewsAllowed ? { ...grade, ...(feedback ? { feedback } : {}) } : grade;
  }) : [];
  const reviews = reviewsAllowed && Array.isArray(snapshot.reviews) ? snapshot.reviews : [];
  if (!moodle.length && !reviews.length) return null;
  return { version: 1, competencyId, moodle, reviews };
}
