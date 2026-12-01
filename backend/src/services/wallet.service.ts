import { randomUUID } from "node:crypto";
import { env } from "../config/env";
import { AppError } from "../utils/AppError";
import { generateSha256Hash } from "../utils/generateHash";
import {
  buildSelectiveDisclosureProof,
  hashDisclosurePayload,
  verifySelectiveDisclosureProof,
} from "./proof.service";
import { getRequestSupabase, getServiceSupabase, runWithServiceDb } from "../config/supabase";
import { resolveLearnerDisplayName } from "../utils/learnerDisplayName";
import {
  aggregateLmsEvidenceForCompetency,
  isLmsPeerReviewRow,
} from "../utils/moodle-evidence-matching";
import {
  buildLmsBundleFromEvidenceRecords,
  logWalletLoad,
  splitEvidenceRecordsBySource,
} from "../utils/wallet-evidence-mapping";
import { payloadVisibleToRecipient, shareLinkAccess } from "./share-access";
import { ALL_RECRUITERS_SHARE, DIRECT_RECRUITER_SHARE, directRecipientId, isAllRecruiterShare } from "./share-directory";
import { ROLES } from "../constants/roles";
import { shareCreateFailure, shareStorageFailure } from "./share-storage";
import {
  WALLET_SHARE_FIELD_IDS,
  type OwnerShareSummary,
  type PublicPresentationVerification,
  type PublicPresentationView,
  type ShareWalletCompetencyInput,
  type ShareWalletCompetencyResult,
  type WalletAttemptHistoryItem,
  type WalletCompetencyDetailView,
  type WalletCompetencyRecordView,
  type WalletEvidenceSummary,
  type WalletPracticalTaskStatus,
  type WalletRecordStatus,
  type WalletShareFieldId,
  type WalletShareRecordView,
  type WalletSourceBadge,
} from "../types/wallet.types";
import type {
  PublicCompetencyResponse,
  PublicCredentialLedger,
  PublicCredentialResponse,
} from "../types/public-credential.types";
import {
  atsResumeToPlainText,
  buildAtsResume,
  competencyFromSharePayload,
} from "../utils/public-credential-map";
import { enforcePrivateGithubDisclosure, redactExactValues, recruiterShareExactPreferences } from "../utils/exact-value-redaction";
import {
  loadRecruiterEvidenceDetails,
  normalizePeerReviewShareOptions,
} from "./recruiter-evidence-details";
import { isMissingColumnError } from "../utils/supabase-errors";
import { githubSyncService } from "./github-sync.service";
import { disclosurePreferencesStore } from "./disclosure-preferences.service";
import { verifySharedPrivateResults } from "./shared-zkp-verification";
import { walletExportAvailability } from "./wallet-pass.service";
import {
  DEFAULT_EVIDENCE_MODES,
  assertEvidenceModesAllowed,
  resolveShareFieldsForModes,
  sanitizeEvidenceModesForRecord,
  summarizeGithubDetails,
  summarizeLmsDetails,
  summarizePeerDetails,
  summarizePracticalDetails,
  type EvidenceModes,
} from "./share-evidence-summary";
import { assertNoPrivateWitnessLeak, buildShareZkpAttachment } from "./share-zkp.service";
import {
  SD_SCHEME_LEGACY,
  buildDisclosuresForSelection,
  cryptoSdBundle,
  legacySdBundle,
  readSelectiveDisclosureManifest,
  verifyDisclosuresAgainstManifest,
  type SdDisclosure,
} from "./sd-claim-disclosure";
import { evaluateCredentialVerification } from "./credential-verify";
import { verifyCredentialHash } from "./signing.service";
import { loadSignedEvidenceCategories, publicCredentialFields, publicEvidenceCategories, resolveCredentialCompetency } from "./public-evidence.service";
import { getEvaluateLedgerService } from "./ledger.factory";
import {
  findCredentialForLearnerCompetency,
  loadCredentialByIdOrUri,
  isIssuedCredentialRevoked,
  verifyPublicCredential,
} from "./credential-verify.service";
import {
  annotateSkillTrust,
  canCreateIssuedOnlyShare,
  siblingIdsForShareScope,
  type WalletShareScope,
} from "./share-trust";

type DbRow = Record<string, unknown>;

type PersistedWalletRow = {
  id: string;
  learner_id: string;
  competency_id: string;
  competency_name: string;
  status: string;
  practical_task_status: string | null;
  evidence_summary: unknown;
  created_at: string;
  updated_at: string;
};

type PresentationRow = {
  id: string;
  learner_id: string;
  competency_id: string;
  selected_fields: WalletShareFieldId[];
  selection_mode: string;
  disclosed_payload: Record<string, unknown>;
  payload_hash: string;
  proof_type: string;
  proof_value: string | null;
  verification_method: string | null;
  share_token_hash: string;
  share_token_hint: string | null;
  expires_at: string | null;
  revoked_at: string | null;
  created_at: string;
  updated_at: string;
};

/** Columns granted to authenticated learners after the commitment migration. */
export const LEARNER_MCQ_ATTEMPT_COLUMNS = [
  "id",
  "skill_id",
  "competency_name",
  "competency_domain",
  "title",
  "status",
  "percentage",
  "correct_count",
  "total_questions",
  "passed",
  "feedback",
  "submitted_at",
  "created_at",
] as const;

const DISCLOSURE_REDACT_KEYS = new Set([
  "learner_commit_count",
  "learner_last_commit_at",
  "id",
  "user_id",
  "learner_user_id",
  "learner_id",
  "candidate_user_id",
  "credential_id",
  "skill_id",
  "linked_skill_id",
  "mapped_skill_id",
  "suggested_skill_id",
  "lms_evidence_id",
  "share_token_hash",
  "share_token_hint",
  "proof_value",
  "answer_key",
  "token",
  "blinding",
  "opening",
  "privateKey",
  "private_key",
  "witness",
  "secret",
]);

function db() {
  return getRequestSupabase();
}

function isRlsError(message: string): boolean {
  return /row-level security|permission denied|42501/i.test(message);
}

/** Learner session first, then the service client when RLS blocks the write. */
async function writeWithOwnerOrService<T>(
  run: (client: ReturnType<typeof getRequestSupabase>) => PromiseLike<{ data: T; error: { message?: string } | null }>,
): Promise<{ data: T; error: { message?: string } | null }> {
  const owned = await run(db());
  if (!owned.error) return owned;
  const message = owned.error.message ?? "";
  if (!isRlsError(message)) return owned;
  return run(getServiceSupabase());
}

function asRecord(value: unknown): DbRow | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as DbRow)
    : null;
}

function asRows(value: unknown): DbRow[] {
  return Array.isArray(value)
    ? value.filter((item): item is DbRow => !!item && typeof item === "object")
    : [];
}

function asText(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

function asNullableText(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function asNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function normalizedText(value: unknown): string {
  return asText(value).trim().toLowerCase();
}

function competencyMatches(left: unknown, right: string): boolean {
  const a = normalizedText(left).replace(/\s+/g, " ");
  const b = normalizedText(right).replace(/\s+/g, " ");
  if (!a || !b) return false;
  return a === b;
}

function uniqueStrings(list: Array<string | null | undefined>): string[] {
  return [...new Set(list.filter((item): item is string => Boolean(item)))];
}

function sortStringsByLatest(list: Array<string | null | undefined>): string[] {
  return uniqueStrings(list).sort((a, b) => new Date(b).getTime() - new Date(a).getTime());
}

function sortByLatest<T extends DbRow>(rows: T[], fields: string[]): T[] {
  const getTime = (row: T) => {
    for (const field of fields) {
      const value = row[field];
      if (typeof value === "string" && value) {
        const time = new Date(value).getTime();
        if (Number.isFinite(time)) return time;
      }
    }
    return 0;
  };

  return [...rows].sort((a, b) => getTime(b) - getTime(a));
}

function dedupeByKey<T>(items: T[], getKey: (item: T) => string): T[] {
  const seen = new Set<string>();
  const deduped: T[] = [];
  for (const item of items) {
    const key = getKey(item);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    deduped.push(item);
  }
  return deduped;
}

function hasItems(list: DbRow[]): boolean {
  return list.length > 0;
}

function deriveWalletPracticalTaskStatus(params: {
  passed?: boolean | null;
  scorePercent?: number | null;
}): WalletPracticalTaskStatus {
  if (params.passed) return "Passed";
  if (params.scorePercent != null) return "Needs Improvement";
  return "Task Submitted";
}

function deriveWalletRecordStatus(params: {
  githubCount: number;
  lmsCount: number;
  practicalTaskStatus: WalletPracticalTaskStatus | null;
  reviewCount: number;
}): WalletRecordStatus {
  if (params.reviewCount > 0) return "Review Available";
  if (params.practicalTaskStatus === "Passed") return "Passed";
  if (params.practicalTaskStatus === "Needs Improvement") return "Needs Improvement";
  if (params.practicalTaskStatus === "Task Submitted") return "Task Submitted";
  if (params.githubCount > 0 || params.lmsCount > 0) return "Evidence Collected";
  return "Evidence Collected";
}

function deriveWalletSourceBadges(params: {
  github: DbRow[];
  lms: DbRow[];
  practicalTasks: WalletAttemptHistoryItem[];
  reviews: DbRow[];
}): WalletSourceBadge[] {
  const badges: WalletSourceBadge[] = [];
  if (hasItems(params.github)) badges.push("GitHub");
  if (hasItems(params.lms)) badges.push("LMS");
  if (params.practicalTasks.length > 0) badges.push("Practical Task");
  if (hasItems(params.reviews)) badges.push("Reviews");
  return badges;
}

function countWalletEvidence(summary: Pick<
  WalletEvidenceSummary,
  "github" | "lms" | "practicalTask" | "peerReviews" | "teacherFeedback" | "externalEvidence"
>): number {
  return (
    summary.github.repos.length
    + summary.github.activities.length
    + summary.github.evidenceRecords.length
    + summary.github.reviews.length
    + summary.lms.evidence.length
    + summary.lms.courses.length
    + summary.lms.assignments.length
    + summary.lms.grades.length
    + summary.lms.importedEvidence.length
    + summary.practicalTask.attemptHistory.length
    + summary.peerReviews.length
    + summary.teacherFeedback.length
    + summary.externalEvidence.length
  );
}

function extractEvidenceHashes(summary: WalletEvidenceSummary): string[] {
  const hashes: Array<string | null> = [];
  for (const item of summary.lms.evidence) {
    hashes.push(asNullableText(item.evidence_hash));
  }
  for (const item of summary.github.evidenceRecords) {
    hashes.push(asNullableText(item.external_id));
  }
  for (const item of summary.peerReviews) {
    hashes.push(asNullableText(item.external_reference));
  }
  for (const item of summary.externalEvidence) {
    hashes.push(asNullableText(item.url));
  }
  return uniqueStrings(hashes);
}

function sanitizeForDisclosure(value: unknown): unknown {
  if (value == null) return value;
  if (Array.isArray(value)) {
    const next = value
      .map((item) => sanitizeForDisclosure(item))
      .filter((item) => item !== null && item !== undefined);
    return next.length > 0 ? next : undefined;
  }
  if (typeof value !== "object") return value;

  const record = value as Record<string, unknown>;
  const next: Record<string, unknown> = {};
  for (const [key, nested] of Object.entries(record)) {
    if (DISCLOSURE_REDACT_KEYS.has(key)) continue;
    const sanitized = sanitizeForDisclosure(nested);
    if (sanitized === undefined) continue;
    if (typeof sanitized === "string" && !sanitized.trim()) continue;
    if (Array.isArray(sanitized) && sanitized.length === 0) continue;
    if (
      sanitized
      && typeof sanitized === "object"
      && !Array.isArray(sanitized)
      && Object.keys(sanitized as Record<string, unknown>).length === 0
    ) {
      continue;
    }
    next[key] = sanitized;
  }
  return Object.keys(next).length > 0 ? next : undefined;
}

function computeMcqEvaluation(row: DbRow): {
  scorePercent: number | null;
  correctCount: number | null;
  totalQuestions: number | null;
} {
  return {
    scorePercent: asNumber(row.percentage),
    correctCount: asNumber(row.correct_count),
    totalQuestions: asNumber(row.total_questions),
  };
}

function parseSubmissionSession(submission: unknown): DbRow | null {
  if (typeof submission !== "string" || !submission.trim()) return null;
  try {
    return asRecord(JSON.parse(submission));
  } catch {
    return null;
  }
}

export function buildAttemptHistoryItem(row: DbRow): WalletAttemptHistoryItem | null {
  const attemptId = asText(row.id ?? row.attempt_id) || randomUUID();
  const title = asText(row.title) || "Practical task";
  const evaluation = computeMcqEvaluation(row);
  const scorePercent = asNumber(row.score ?? row.resultPercentage) ?? evaluation.scorePercent;
  const correctCount = asNumber(row.resultCorrectCount) ?? evaluation.correctCount;
  const totalQuestions = asNumber(row.resultTotalQuestions) ?? evaluation.totalQuestions;
  // Any numeric score counts as a completed practical sitting (no fail threshold).
  const rawStatus = normalizedText(row.status).replaceAll("-", "_").replaceAll(" ", "_");
  if (["in_progress", "expired_no_submission", "not_started", "abandoned"].includes(rawStatus)) return null;
  if (scorePercent == null && row.passed !== true && !["completed", "submitted", "auto_submitted", "passed", "failed"].includes(rawStatus)) return null;
  const passed = row.passed === true || (scorePercent != null && Number.isFinite(scorePercent));
  const submittedAt = asNullableText(row.submitted_at ?? row.updated_at ?? row.created_at);

  if (!title && !submittedAt && scorePercent == null && !attemptId) {
    return null;
  }

  return {
    attemptId,
    title,
    status: deriveWalletPracticalTaskStatus({ passed, scorePercent }),
    submittedAt,
    scorePercent,
    correctCount,
    totalQuestions,
    passed,
  };
}

function throwDbError(error: { message?: string }, context: string): never {
  const message = error.message ?? "Database error";
  if (/schema cache|could not find the table/i.test(message)) {
    throw new AppError(
      `${context}: run supabase/scripts/apply-selective-disclosure-presentations.sql in the Supabase SQL Editor, then retry.`,
      503,
    );
  }
  throw new AppError(message, 500);
}

async function fetchShareRowsStrict(
  kind: "list" | "create",
  run: () => PromiseLike<{ data: unknown[] | null; error: { message?: string; code?: string } | null }>,
): Promise<DbRow[]> {
  try {
    const { data, error } = await run();
    if (error) throw kind === "create" ? shareCreateFailure(error) : shareStorageFailure(kind);
    return asRows(data);
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw shareStorageFailure(kind);
  }
}

const GITHUB_REPOSITORY_COLUMNS = "id, linked_skill_id, repo_name, full_name, github_url, primary_language, commit_count, last_updated, synced_at";

export async function fetchWalletGithubRepositories(
  select: (columns: string) => PromiseLike<{ data: unknown[] | null; error: { code?: string; message?: string } | null }>,
) {
  const result = await select(GITHUB_REPOSITORY_COLUMNS + ", learner_commit_count, learner_last_commit_at");
  // Repository identity and skill links are available on schemas that predate authored metrics.
  return isMissingColumnError(result.error) ? select(GITHUB_REPOSITORY_COLUMNS) : result;
}

async function safeFetchRows(
  table: string,
  run: () => PromiseLike<{ data: unknown[] | null; error: { message?: string } | null }>,
): Promise<DbRow[]> {
  try {
    const { data, error } = await run();
    if (error) {
      if (env.NODE_ENV === "development") {
        console.warn(`[wallet service] ${table} query failed:`, error.message ?? error);
      }
      return [];
    }
    return asRows(data);
  } catch (error) {
    if (env.NODE_ENV === "development") {
      console.warn(`[wallet service] ${table} query threw:`, error);
    }
    return [];
  }
}

async function safeFetchSingle(
  table: string,
  run: () => PromiseLike<{ data: unknown; error: { message?: string } | null }>,
): Promise<DbRow | null> {
  try {
    const { data, error } = await run();
    if (error) {
      if (env.NODE_ENV === "development") {
        console.warn(`[wallet service] ${table} query failed:`, error.message ?? error);
      }
      return null;
    }
    return asRecord(data);
  } catch (error) {
    if (env.NODE_ENV === "development") {
      console.warn(`[wallet service] ${table} query threw:`, error);
    }
    return null;
  }
}

function mapPresentationStatus(row: Pick<PresentationRow, "expires_at" | "revoked_at">): WalletShareRecordView["shareStatus"] {
  const expired = row.expires_at ? new Date(row.expires_at).getTime() < Date.now() : false;
  if (row.revoked_at) return "Revoked";
  if (expired) return "Expired";
  return "Active";
}

function deriveVerificationStatus(params: {
  attestation: DbRow | null;
  institutionRequest: DbRow | null;
  credentialMetadata: DbRow[];
}): string {
  const requestStatus = normalizedText(params.institutionRequest?.status);
  if (requestStatus === "approved" || requestStatus === "attested") return "Institution Attested";

  const validationStatus = asNullableText(params.attestation?.validation_status);
  if (validationStatus && normalizedText(validationStatus) !== "pending") return validationStatus;

  const validationResult = asNullableText(params.attestation?.validation_result);
  if (validationResult && normalizedText(validationResult) !== "pending") return validationResult;

  const approvedCredential = params.credentialMetadata.find((item) =>
    normalizedText(item.attestation_status) === "approved",
  );
  if (approvedCredential) return "Credential Issued";

  return "Unverified";
}

function rowToWalletRecord(row: PersistedWalletRow, summary: WalletEvidenceSummary): WalletCompetencyRecordView {
  return {
    id: row.id,
    learnerId: row.learner_id,
    competencyId: row.competency_id,
    competencyName: summary.competency.name,
    domain: summary.competency.domain,
    description: summary.competency.description,
    learnerDid: summary.learner.did,
    learnerIdentityReference: summary.learner.identityReference,
    status: row.status,
    practicalTaskStatus: row.practical_task_status,
    taskResult: summary.practicalTask.latestAttempt?.status ?? row.practical_task_status,
    verificationStatus: summary.status.verificationStatus,
    walletRecordStatus: summary.status.walletStatus,
    evidenceCount: summary.evidenceCount,
    sourceBadges: summary.sourceBadges,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    evidencePackage: summary,
  };
}

type LearnerDisclosureContext = {
  displayName: string | null;
  institution: string | null;
  program: string | null;
  cityCountry: string | null;
  skillsSummary: string | null;
  careerGoal: string | null;
  email: string | null;
  phone: string | null;
  photoUrl: string | null;
};

function buildSkillEvidenceSlice(
  record: WalletCompetencyRecordView,
  selectedFields: WalletShareFieldId[],
  exact?: { shareExactAssessmentMarks: boolean; shareExactGithubCommitCount: boolean },
): Record<string, unknown> | undefined {
  const hasField = (field: WalletShareFieldId) => selectedFields.includes(field);
  const evidence: Record<string, unknown> = {};
  // Per-field "details" mode uses the same safe summaries as the top-level evidence
  // block. Raw repos/scores/grades only enter via complete_evidence_package.
  if (hasField("github_evidence")) {
    const githubEvidence = summarizeGithubDetails(record, exact?.shareExactGithubCommitCount);
    if (githubEvidence) evidence.github = githubEvidence;
  }
  if (hasField("lms_evidence")) {
    const lmsEvidence = summarizeLmsDetails(record);
    if (lmsEvidence) evidence.lms = lmsEvidence;
  }
  if (hasField("practical_task_result")) {
    const practicalTask = summarizePracticalDetails(record, exact?.shareExactAssessmentMarks);
    if (practicalTask) evidence.practicalTask = practicalTask;
  }
  if (hasField("peer_reviews")) {
    const peerReviews = summarizePeerDetails(record);
    if (peerReviews) evidence.peerReviews = peerReviews;
  }
  if (hasField("teacher_feedback")) {
    const teacherFeedback = sanitizeForDisclosure(record.evidencePackage.teacherFeedback);
    if (teacherFeedback) evidence.teacherFeedback = teacherFeedback;
  }
  if (hasField("complete_evidence_package")) {
    const githubEvidence = sanitizeForDisclosure({
      repos: record.evidencePackage.github.repos,
      activities: record.evidencePackage.github.activities,
      evidenceRecords: record.evidencePackage.github.evidenceRecords,
      reviews: record.evidencePackage.github.reviews,
    });
    if (githubEvidence) evidence.github = githubEvidence;
    const lmsEvidence = sanitizeForDisclosure({
      evidence: record.evidencePackage.lms.evidence,
      courses: record.evidencePackage.lms.courses,
      assignments: record.evidencePackage.lms.assignments,
      grades: record.evidencePackage.lms.grades,
      importedEvidence: record.evidencePackage.lms.importedEvidence,
    });
    if (lmsEvidence) evidence.lms = lmsEvidence;
    const practicalTask = sanitizeForDisclosure({
      latestAttempt: record.evidencePackage.practicalTask.latestAttempt,
      attemptHistory: record.evidencePackage.practicalTask.attemptHistory,
    });
    if (practicalTask) evidence.practicalTask = practicalTask;
    const peerReviews = sanitizeForDisclosure(record.evidencePackage.peerReviews);
    if (peerReviews) evidence.peerReviews = peerReviews;
    const teacherFeedback = sanitizeForDisclosure(record.evidencePackage.teacherFeedback);
    if (teacherFeedback) evidence.teacherFeedback = teacherFeedback;
  }
  return Object.keys(evidence).length > 0 ? evidence : undefined;
}

export function buildDisclosedPayload(
  record: WalletCompetencyRecordView,
  selectedFields: WalletShareFieldId[],
  learnerContext?: LearnerDisclosureContext,
  siblingRecords: WalletCompetencyRecordView[] = [],
  credentialIssueDate?: string | null,
  exact?: { shareExactAssessmentMarks: boolean; shareExactGithubCommitCount: boolean },
): Record<string, unknown> {
  const hasField = (field: WalletShareFieldId) => selectedFields.includes(field);
  const payload: Record<string, unknown> = {};

  const competency: Record<string, unknown> = {
    competencyId: record.competencyId,
  };
  if (hasField("competency_name")) competency.name = record.competencyName;
  if (hasField("competency_domain")) competency.domain = record.domain;
  if (hasField("competency_description") && record.description) competency.description = record.description;
  if (Object.keys(competency).length > 1 || hasField("competency_name")) payload.competency = competency;

  const learner: Record<string, unknown> = {};
  if (hasField("learner_did") && record.learnerDid) learner.did = record.learnerDid;
  if (hasField("learner_name") && learnerContext?.displayName) learner.name = learnerContext.displayName;
  if (hasField("learner_institution") && learnerContext?.institution) learner.institution = learnerContext.institution;
  if (hasField("learner_program") && learnerContext?.program) learner.program = learnerContext.program;
  if (hasField("learner_location") && learnerContext?.cityCountry) learner.cityCountry = learnerContext.cityCountry;
  if (hasField("learner_skills_summary") && learnerContext?.skillsSummary) learner.skillsSummary = learnerContext.skillsSummary;
  if (hasField("learner_career_goal") && learnerContext?.careerGoal) learner.careerGoal = learnerContext.careerGoal;
  if (hasField("learner_photo")) {
    learner.photoHidden = false;
    if (learnerContext?.photoUrl) learner.photoUrl = learnerContext.photoUrl;
  } else {
    learner.photoHidden = true;
  }
  if (hasField("learner_contact")) {
    const contact: Record<string, unknown> = {};
    if (learnerContext?.email) contact.email = learnerContext.email;
    if (learnerContext?.phone) contact.phone = learnerContext.phone;
    if (Object.keys(contact).length > 0) learner.contact = contact;
  }
  if (Object.keys(learner).length > 0) payload.learner = learner;

  const status: Record<string, unknown> = {};
  if (hasField("verification_status")) status.verificationStatus = record.verificationStatus;
  if (hasField("practical_task_result") && record.taskResult) {
    status.practicalTaskResult = record.taskResult;
  }
  if (Object.keys(status).length > 0) payload.status = status;

  const evidence: Record<string, unknown> = {};
  // "Share details" uses safe summaries only — never full scores, grades, commits, or review text.
  if (hasField("github_evidence")) {
    const githubEvidence = summarizeGithubDetails(record, exact?.shareExactGithubCommitCount);
    if (githubEvidence) evidence.github = githubEvidence;
  }
  if (hasField("lms_evidence")) {
    const lmsEvidence = summarizeLmsDetails(record);
    if (lmsEvidence) evidence.lms = lmsEvidence;
  }
  if (hasField("practical_task_result")) {
    const practicalTask = summarizePracticalDetails(record, exact?.shareExactAssessmentMarks);
    if (practicalTask) evidence.practicalTask = practicalTask;
  }
  if (hasField("peer_reviews")) {
    const peerReviews = summarizePeerDetails(record);
    if (peerReviews) evidence.peerReviews = peerReviews;
  }
  if (hasField("teacher_feedback")) {
    const teacherFeedback = sanitizeForDisclosure(record.evidencePackage.teacherFeedback);
    if (teacherFeedback) evidence.teacherFeedback = teacherFeedback;
  }
  if (hasField("complete_evidence_package")) {
    const completeEvidence = sanitizeForDisclosure({
      github: {
        repos: record.evidencePackage.github.repos,
        activities: record.evidencePackage.github.activities,
        evidenceRecords: record.evidencePackage.github.evidenceRecords,
        reviews: record.evidencePackage.github.reviews,
      },
      lms: {
        evidence: record.evidencePackage.lms.evidence,
        courses: record.evidencePackage.lms.courses,
        assignments: record.evidencePackage.lms.assignments,
        grades: record.evidencePackage.lms.grades,
        importedEvidence: record.evidencePackage.lms.importedEvidence,
      },
      practicalTask: record.evidencePackage.practicalTask,
      peerReviews: [
        ...record.evidencePackage.peerReviews,
        ...record.evidencePackage.github.reviews,
      ],
      teacherFeedback: record.evidencePackage.teacherFeedback,
      externalEvidence: record.evidencePackage.externalEvidence,
    });
    if (completeEvidence) evidence.completeEvidencePackage = completeEvidence;
  }
  if (Object.keys(evidence).length > 0) payload.evidence = evidence;

  if (hasField("timestamps")) {
    const timestamps = credentialIssueDate === undefined
      ? sanitizeForDisclosure(record.evidencePackage.evidenceTimestamps)
      : credentialIssueDate ? { credentialIssuedAt: credentialIssueDate } : null;
    if (timestamps) payload.timestamps = timestamps;
  }

  if (hasField("credential_metadata")) {
    const metadata = sanitizeForDisclosure(record.evidencePackage.credentialMetadata);
    if (metadata) payload.credentialMetadata = metadata;
  }

  const includeSiblingSkills = hasField("competency_name")
    || hasField("learner_skills_summary")
    || hasField("complete_evidence_package");
  const skillRows: Record<string, unknown>[] = [];
  if (hasField("competency_name") || hasField("complete_evidence_package")) {
    const primarySkill: Record<string, unknown> = {
      competencyId: record.competencyId,
      primary: true,
      ...(credentialIssueDate === undefined ? { evidenceBacked: record.evidenceCount > 0 } : {}),
    };
    if (hasField("competency_name")) primarySkill.name = record.competencyName;
    if (hasField("competency_domain")) primarySkill.domain = record.domain;
    if (hasField("competency_description") && record.description) primarySkill.description = record.description;
    const primaryEvidence = buildSkillEvidenceSlice(record, selectedFields, exact);
    if (primaryEvidence) primarySkill.evidence = primaryEvidence;
    skillRows.push(primarySkill);
  }
  if (includeSiblingSkills) {
    for (const sibling of siblingRecords) {
      if (sibling.competencyId === record.competencyId) continue;
      const row: Record<string, unknown> = {
        competencyId: sibling.competencyId,
        primary: false,
        evidenceBacked: sibling.evidenceCount > 0,
        name: sibling.competencyName,
      };
      if (hasField("competency_domain") && sibling.domain) row.domain = sibling.domain;
      const siblingEvidence = buildSkillEvidenceSlice(sibling, selectedFields);
      if (siblingEvidence) row.evidence = siblingEvidence;
      skillRows.push(row);
    }
  }
  if (skillRows.length > 0) payload.skills = skillRows;

  return payload;
}

/**
 * @deprecated Live hydration expands private evidence beyond the signed share snapshot.
 * Recipient-facing APIs must use the frozen disclosed_payload only.
 */
async function hydrateSharedWalletPayload(row: PresentationRow): Promise<Record<string, unknown>> {
  return { ...row.disclosed_payload };
}

async function loadLearnerDisclosureContext(userId: string): Promise<LearnerDisclosureContext> {
  const { data, error } = await db()
    .from("learner_profiles")
    .select("first_name, last_name, username, university_email, contact_number, institution_name, program, city_country, skills_summary, career_goal, avatar_url")
    .eq("user_id", userId)
    .maybeSingle();

  if (error || !data) {
    return {
      displayName: null,
      institution: null,
      program: null,
      cityCountry: null,
      skillsSummary: null,
      careerGoal: null,
      email: null,
      phone: null,
      photoUrl: null,
    };
  }

  const row = data as Record<string, unknown>;
  const displayName = resolveLearnerDisplayName(row);
  return {
    displayName: displayName !== "Learner" ? displayName : null,
    institution: asNullableText(row.institution_name),
    program: asNullableText(row.program),
    cityCountry: asNullableText(row.city_country),
    skillsSummary: asNullableText(row.skills_summary),
    careerGoal: asNullableText(row.career_goal),
    email: asNullableText(row.university_email),
    phone: asNullableText(row.contact_number),
    photoUrl: await resolvePublicPhotoUrl(userId, asNullableText(row.avatar_url)),
  };
}

const PHOTO_EXTS = ["jpg", "jpeg", "png", "webp", "gif"] as const;

function avatarPathFromUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    const match = parsed.pathname.match(/\/profile-avatars\/(.+)$/);
    if (match?.[1]) return decodeURIComponent(match[1]);
  } catch {
    // stored value may already be a storage path
  }
  if (!url.includes("://") && url.includes("/")) return url.replace(/^\/+/, "");
  return null;
}

function candidateAvatarPaths(userId: string, storedUrl: string | null): string[] {
  const paths: string[] = [];
  const fromUrl = storedUrl ? avatarPathFromUrl(storedUrl) : null;
  if (fromUrl) paths.push(fromUrl);
  for (const ext of PHOTO_EXTS) {
    const candidate = `${userId}/avatar.${ext}`;
    if (!paths.includes(candidate)) paths.push(candidate);
  }
  return paths;
}

async function loadGithubAvatarUrl(userId: string): Promise<string | null> {
  const { data, error } = await getServiceSupabase()
    .from("github_connections")
    .select("github_avatar_url")
    .eq("user_id", userId)
    .maybeSingle();
  if (error || !data) return null;
  return asNullableText((data as Record<string, unknown>).github_avatar_url);
}

async function signAvatarPath(path: string): Promise<string | null> {
  const { data, error } = await getServiceSupabase()
    .storage
    .from("profile-avatars")
    .createSignedUrl(path, 60 * 60 * 24 * 14);
  return !error && data?.signedUrl ? data.signedUrl : null;
}

async function resolvePublicPhotoUrl(userId: string, storedUrl: string | null): Promise<string | null> {
  const { data: listed } = await getServiceSupabase()
    .storage
    .from("profile-avatars")
    .list(userId, { limit: 20 });
  const existing = (listed ?? []).map((file) => `${userId}/${file.name}`);
  for (const path of candidateAvatarPaths(userId, storedUrl)) {
    if (existing.includes(path)) {
      const signed = await signAvatarPath(path);
      if (signed) return signed;
    }
  }
  for (const path of existing) {
    if (!path.includes("/avatar.")) continue;
    const signed = await signAvatarPath(path);
    if (signed) return signed;
  }
  if (storedUrl) return storedUrl;
  return loadGithubAvatarUrl(userId);
}

async function downloadLearnerPhotoBytes(
  userId: string,
  storedUrl: string | null,
): Promise<{ bytes: Uint8Array; contentType: string } | null> {
  const service = getServiceSupabase();
  for (const path of candidateAvatarPaths(userId, storedUrl)) {
    const { data, error } = await service.storage.from("profile-avatars").download(path);
    if (error || !data) continue;
    const bytes = new Uint8Array(await data.arrayBuffer());
    if (bytes.length === 0) continue;
    const contentType = data.type && data.type !== "application/octet-stream"
      ? data.type
      : guessImageType(path, bytes);
    return { bytes, contentType };
  }

  const fallbackUrl = storedUrl || await loadGithubAvatarUrl(userId);
  if (!fallbackUrl) return null;
  try {
    const response = await fetch(fallbackUrl);
    if (!response.ok) return null;
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length === 0) return null;
    return {
      bytes,
      contentType: response.headers.get("content-type") || guessImageType(fallbackUrl, bytes),
    };
  } catch {
    return null;
  }
}

function guessImageType(path: string, bytes: Uint8Array): string {
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "image/jpeg";
  if (bytes[0] === 0x47 && bytes[1] === 0x49) return "image/gif";
  if (path.toLowerCase().includes(".png")) return "image/png";
  if (path.toLowerCase().includes(".webp")) return "image/webp";
  return "image/jpeg";
}

function learnerPhotoHidden(payload: Record<string, unknown>): boolean {
  const learner = payload.learner;
  return Boolean(learner && typeof learner === "object" && !Array.isArray(learner)
    && (learner as Record<string, unknown>).photoHidden === true);
}

async function loadLearnerPhotoUrl(userId: string): Promise<string | null> {
  const { data } = await getServiceSupabase()
    .from("learner_profiles")
    .select("avatar_url")
    .eq("user_id", userId)
    .maybeSingle();
  const storedUrl = asNullableText((data as Record<string, unknown> | null)?.avatar_url);
  return resolvePublicPhotoUrl(userId, storedUrl);
}

async function listSharesForCompetency(
  userId: string,
  competencyId: string,
): Promise<WalletShareRecordView[]> {
  const rows = await fetchShareRowsStrict("list", () =>
    db()
      .from("selective_disclosure_presentations")
      .select("id, competency_id, selected_fields, selection_mode, proof_type, share_token_hint, expires_at, revoked_at, created_at, updated_at, disclosed_payload")
      .eq("learner_id", userId)
      .eq("competency_id", competencyId)
      .order("created_at", { ascending: false }),
  );

  return rows.map((row) => ({
    id: asText(row.id),
    competencyId: asText(row.competency_id),
    selectedFields: Array.isArray(row.selected_fields)
      ? row.selected_fields.filter((item): item is WalletShareFieldId => typeof item === "string")
      : [],
    selectionMode: (asText(row.selection_mode) || "custom") as WalletShareRecordView["selectionMode"],
    proofType: asText(row.proof_type) || "SignedSelectiveDisclosure",
    shareStatus: mapPresentationStatus({
      expires_at: asNullableText(row.expires_at),
      revoked_at: asNullableText(row.revoked_at),
    }),
    tokenHint: asNullableText(row.share_token_hint),
    createdAt: asNullableText(row.created_at) ?? new Date().toISOString(),
    updatedAt: asNullableText(row.updated_at) ?? asNullableText(row.created_at) ?? new Date().toISOString(),
    expiresAt: asNullableText(row.expires_at),
    revokedAt: asNullableText(row.revoked_at),
    recipientName: typeof asRecord(row.disclosed_payload)?.recipientName === "string"
      ? asRecord(row.disclosed_payload)?.recipientName as string
      : null,
    recipientOrganization: typeof asRecord(row.disclosed_payload)?.recipientOrganization === "string"
      ? asRecord(row.disclosed_payload)?.recipientOrganization as string
      : null,
  }));
}

async function persistWalletRecord(record: WalletCompetencyRecordView): Promise<void> {
  const payload = {
    learner_id: record.learnerId,
    competency_id: record.competencyId,
    competency_name: record.competencyName,
    status: record.status,
    practical_task_status: record.practicalTaskStatus,
    evidence_summary: record.evidencePackage,
    updated_at: record.updatedAt,
  };

  const result = await writeWithOwnerOrService((client) =>
    client
      .from("wallet_competency_records")
      .upsert(payload, { onConflict: "learner_id,competency_id" }),
  );

  if (result?.error) {
    const message = asText(result.error.message);
    if (
      !message.includes("wallet_competency_records")
      && env.NODE_ENV === "development"
    ) {
      console.warn("[wallet service] persist wallet record failed:", message);
    }
  }
}

function dedupeRowsByKey<T extends DbRow>(
  items: T[],
  getKey: (item: T) => string,
): T[] {
  const seen = new Set<string>();
  const deduped: T[] = [];
  for (const item of items) {
    const key = getKey(item);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    deduped.push(item);
  }
  return deduped;
}

function mergeLmsBuckets(
  primary: ReturnType<typeof aggregateLmsEvidenceForCompetency>,
  fromRecords: ReturnType<typeof buildLmsBundleFromEvidenceRecords>,
) {
  return {
    evidence: dedupeRowsByKey(
      [...fromRecords.evidence, ...primary.evidence],
      (row) => asText(row.id) || `${asText(row.course_name)}:${asText(row.assignment_name)}`,
    ),
    courses: dedupeRowsByKey(
      [...fromRecords.courses, ...primary.courses],
      (row) => asText(row.moodle_course_id) || asText(row.fullname),
    ),
    // Prefer moodle_assignments rows (carry submission_status / graded_at) over
    // evidence_records stubs that omit completion fields used by Moodle ZKP.
    assignments: dedupeRowsByKey(
      [...primary.assignments, ...fromRecords.assignments],
      (row) => asText(row.moodle_assignment_id) || asText(row.name),
    ),
    grades: primary.grades,
    importedEvidence: primary.importedEvidence,
    teacherFeedback: dedupeRowsByKey(
      [...fromRecords.teacherFeedback, ...primary.teacherFeedback],
      (row) => `${asText(row.moodle_assignment_id)}:${asText(row.feedback_text).slice(0, 32)}`,
    ),
  };
}

async function loadAggregatedWallet(userId: string): Promise<WalletCompetencyRecordView[]> {
  const learnerProfile = await safeFetchSingle("learner_profiles", () =>
    db()
      .from("learner_profiles")
      .select("holder_did, student_id, first_name, last_name, institution_name")
      .eq("user_id", userId)
      .maybeSingle(),
  );

  const [
    skillRows,
    githubRepos,
    githubRepoLinks,
    githubActivities,
    evidenceRecords,
    lmsEvidence,
    moodleCourses,
    moodleAssignments,
    moodleGrades,
    moodleFeedback,
    practicalAttempts,
    mcqAttempts,
    peerReviews,
    supportingRecords,
    attestationRows,
    institutionRequests,
    credentialRows,
  ] = await Promise.all([
    safeFetchRows("declared_skills", () =>
      db()
        .from("declared_skills")
        .select("id, name, domain, description, created_at")
        .eq("user_id", userId)
        .order("created_at", { ascending: true }),
    ),
    safeFetchRows("github_repos", () => fetchWalletGithubRepositories((columns) =>
      db().from("github_repos").select(columns).eq("user_id", userId),
    )),
    safeFetchRows("github_repo_skill_links", () =>
      db()
        .from("github_repo_skill_links")
        .select("github_repo_id, skill_id")
        .eq("user_id", userId),
    ),
    safeFetchRows("github_activities", () =>
      db()
        .from("github_activities")
        .select("id, linked_skill_id, activity_type, activity_title, activity_url, repo_name, commit_hash, occurred_at, synced_at")
        .eq("user_id", userId),
    ),
    safeFetchRows("evidence_records", () =>
      db()
        .from("evidence_records")
        .select("id, mapped_skill_id, suggested_skill_id, source, repository_name, repository_url, language, commit_count, pr_summary, sync_date, status, external_id, description, metadata, last_updated")
        .eq("user_id", userId),
    ),
    safeFetchRows("lms_evidence", () =>
      db()
        .from("lms_evidence")
        .select("id, linked_skill_id, source, course_name, course_code, grade, completion_status, text_preview, fetched_at, evidence_hash, moodle_site_url")
        .eq("user_id", userId),
    ),
    safeFetchRows("moodle_courses", () =>
      db()
        .from("moodle_courses")
        .select("moodle_course_id, fullname, shortname, synced_at, moodle_site_url")
        .eq("user_id", userId),
    ),
    safeFetchRows("moodle_assignments", () =>
      db()
        .from("moodle_assignments")
        .select("moodle_course_id, moodle_assignment_id, name, module_type, submission_status, grade, grade_max, grade_formatted, graded_at, submitted_at, submission_text, competency_tags, feedback, synced_at, moodle_site_url")
        .eq("user_id", userId),
    ),
    safeFetchRows("moodle_grades", () =>
      db()
        .from("moodle_grades")
        .select("moodle_course_id, item_id, item_name, item_type, grade, grade_max, grade_formatted, synced_at, moodle_site_url")
        .eq("user_id", userId),
    ),
    safeFetchRows("moodle_feedback", () =>
      db()
        .from("moodle_feedback")
        .select("moodle_assignment_id, feedback_text, synced_at, moodle_site_url")
        .eq("user_id", userId),
    ),
    safeFetchRows("practical_attempts", () =>
      db()
        .from("practical_attempts")
        .select("attempt_id, skill_id, status, submission, updated_at, created_at")
        .eq("user_id", userId),
    ),
    safeFetchRows("mcq_task_attempts", () =>
      db()
        .from("mcq_task_attempts")
        .select(LEARNER_MCQ_ATTEMPT_COLUMNS.join(", "))
        .eq("learner_user_id", userId),
    ),
    safeFetchRows("peer_reviews", () =>
      db()
        .from("peer_reviews")
        .select("id, skill_id, skill, competency_name, reviewer_name, reviewer_role, reviewer_user_id, learner_user_id, user_id, source, origin, status, decision, review_text, comment, recommendation, reviewed_at, review_date, created_at, external_reference")
        .eq("learner_user_id", userId),
    ),
    safeFetchRows("supporting_records", () =>
      db()
        .from("supporting_records")
        .select("id, skill_id, source, title, url, occurred_at, created_at")
        .eq("user_id", userId),
    ),
    safeFetchRows("attestations", () =>
      db()
        .from("attestations")
        .select("skill_id, validation_status, validation_result, status, remarks, submitted_at, updated_at")
        .eq("learner_user_id", userId),
    ),
    safeFetchRows("institution_attestation_requests", () =>
      db()
        .from("institution_attestation_requests")
        .select("skill_id, status, institution_feedback, reviewed_at, updated_at")
        .eq("learner_user_id", userId),
    ),
    safeFetchRows("credentials", () =>
      db()
        .from("credentials")
        .select("id, credential_uri, name, issuer_name, issuer_did, holder_did, valid_from, verification_status, attestation_status, skill_name, anchor_status, anchor_tx_id, anchored_at, credential_hash, revoke_status")
        .eq("user_id", userId),
    ),
  ]);

  const repoLinksBySkill = new Map<string, Set<string>>();
  for (const link of githubRepoLinks) {
    const skillId = asText(link.skill_id);
    const repoId = asText(link.github_repo_id);
    if (!skillId || !repoId) continue;
    const bucket = repoLinksBySkill.get(skillId) ?? new Set<string>();
    bucket.add(repoId);
    repoLinksBySkill.set(skillId, bucket);
  }

  const { github: githubEvidenceAll, lms: lmsEvidenceAll } = splitEvidenceRecordsBySource(evidenceRecords);
  const walletMatchLog: Array<{ skillName: string; matched: boolean }> = [];

  const records = skillRows.map((skill) => {
    const competencyId = asText(skill.id);
    const competencyName = asText(skill.name);
    const domain = asText(skill.domain) || "General";
    const description = asText(skill.description);
    const linkedRepoIds = repoLinksBySkill.get(competencyId) ?? new Set<string>();

    const skillGithubRepos = dedupeByKey(
      githubRepos.filter((row) =>
        asText(row.linked_skill_id) === competencyId || linkedRepoIds.has(asText(row.id)),
      ),
      (row) => asText(row.id) || asText(row.full_name) || asText(row.repo_name),
    );

    const skillGithubActivities = dedupeByKey(
      githubActivities.filter((row) => asText(row.linked_skill_id) === competencyId),
      (row) => asText(row.id),
    );

    // Only stored, confirmed mappings count; suggestions are not validated associations.
    const skillGithubEvidenceRecords = dedupeByKey(
      githubEvidenceAll.filter((row) => asText(row.mapped_skill_id) === competencyId),
      (row) => asText(row.id) || asText(row.external_id),
    );

    const skillLmsEvidenceRecords = dedupeByKey(
      lmsEvidenceAll.filter((row) => asText(row.mapped_skill_id) === competencyId),
      (row) => asText(row.id) || asText(row.external_id),
    );
    walletMatchLog.push({
      skillName: competencyName,
      matched: skillLmsEvidenceRecords.length > 0,
    });

    const aggregatedLms = mergeLmsBuckets(
      aggregateLmsEvidenceForCompetency(competencyId, competencyName, {
        lmsEvidence,
        moodleCourses,
        moodleAssignments,
        moodleGrades,
        moodleFeedback,
        importedLmsEvidence: [],
        lmsEvidenceRecords: skillLmsEvidenceRecords,
      }),
      buildLmsBundleFromEvidenceRecords(lmsEvidenceAll, competencyId),
    );

    const skillLmsEvidence = sortByLatest(aggregatedLms.evidence, ["fetched_at"]);
    const skillImportedLmsEvidence = sortByLatest(aggregatedLms.importedEvidence, ["imported_at"]);
    const skillMoodleAssignments = sortByLatest(aggregatedLms.assignments, ["submitted_at", "graded_at", "synced_at"]);
    const skillMoodleCourses = sortByLatest(aggregatedLms.courses, ["synced_at"]);
    const skillMoodleGrades = sortByLatest(aggregatedLms.grades, ["synced_at"]);
    const skillTeacherFeedback = sortByLatest(aggregatedLms.teacherFeedback, ["reviewed_at"]);

    const hasUniqueCompetencyName = skillRows.filter((row) => competencyMatches(row.name, competencyName)).length === 1;
    const reviewMatches = (row: DbRow) => {
      const binding = asText(row.skill_id);
      return binding ? binding === competencyId : hasUniqueCompetencyName &&
        competencyMatches(asText(row.competency_name) || row.skill, competencyName);
    };
    const githubReviews = dedupeByKey(
      peerReviews.filter((row) =>
        (normalizedText(row.source).includes("github") || normalizedText(row.external_reference).startsWith("github:"))
        && reviewMatches(row),
      ),
      (row) => asText(row.id) || asText(row.external_reference),
    );

    const skillPeerReviews = dedupeByKey(
      peerReviews.filter((row) => {
        if (asText(row.source) === "LMS" || isLmsPeerReviewRow(row)) return false;
        if (githubReviews.some((review) => asText(review.id) === asText(row.id))) return false;
        return reviewMatches(row);
      }),
      (row) => asText(row.id) || asText(row.external_reference),
    );

    const skillExternalEvidence = dedupeByKey(
      supportingRecords.filter((row) => asText(row.skill_id) === competencyId),
      (row) => asText(row.id) || `${asText(row.title)}:${asText(row.url)}`,
    );

    const skillCredentialMetadata = dedupeByKey(
      credentialRows.filter((row) => competencyMatches(row.skill_name, competencyName)),
      (row) => asText(row.credential_uri),
    );

    const attestation = sortByLatest(
      attestationRows.filter((row) => asText(row.skill_id) === competencyId),
      ["updated_at", "submitted_at"],
    )[0] ?? null;

    const institutionRequest = sortByLatest(
      institutionRequests.filter((row) => asText(row.skill_id) === competencyId),
      ["reviewed_at", "updated_at"],
    )[0] ?? null;

    const mcqHistory = sortByLatest(
      mcqAttempts.filter((row) => asText(row.skill_id) === competencyId),
      ["submitted_at", "created_at"],
    )
      .map(buildAttemptHistoryItem)
      .filter((item): item is WalletAttemptHistoryItem => item !== null);

    const practicalAttempt = practicalAttempts.find((row) => asText(row.skill_id) === competencyId);
    if (mcqHistory.length === 0 && practicalAttempt) {
      const session = parseSubmissionSession(practicalAttempt.submission);
      const fallbackAttempt = buildAttemptHistoryItem({
        attempt_id: practicalAttempt.attempt_id,
        title: competencyName ? `${competencyName} practical task` : "Practical task",
        status: practicalAttempt.status,
        score: session?.resultPercentage ?? practicalAttempt.score,
        resultCorrectCount: session?.resultCorrectCount,
        resultTotalQuestions: session?.resultTotalQuestions,
        passed: session?.passed === true || practicalAttempt.passed === true,
        updated_at: practicalAttempt.updated_at,
        created_at: practicalAttempt.created_at,
      });
      if (fallbackAttempt) mcqHistory.push(fallbackAttempt);
    }

    const latestAttempt = mcqHistory[0] ?? null;
    const verificationStatus = deriveVerificationStatus({
      attestation,
      institutionRequest,
      credentialMetadata: skillCredentialMetadata,
    });
    const reviewCount = skillPeerReviews.length + skillTeacherFeedback.length;

    const summaryBase: WalletEvidenceSummary = {
      competency: {
        id: competencyId,
        name: competencyName,
        domain,
        description,
      },
      learner: {
        id: userId,
        did: asNullableText(learnerProfile?.holder_did),
        identityReference: asNullableText(learnerProfile?.student_id),
      },
      github: {
        repos: sortByLatest(skillGithubRepos, ["last_updated", "synced_at"]),
        activities: sortByLatest(skillGithubActivities, ["occurred_at", "synced_at"]),
        evidenceRecords: sortByLatest(skillGithubEvidenceRecords, ["sync_date"]),
        reviews: sortByLatest(githubReviews, ["reviewed_at", "review_date", "created_at"]),
      },
      lms: {
        evidence: sortByLatest(skillLmsEvidence, ["fetched_at"]),
        courses: sortByLatest(skillMoodleCourses, ["synced_at"]),
        assignments: sortByLatest(skillMoodleAssignments, ["submitted_at", "graded_at", "synced_at"]),
        grades: sortByLatest(skillMoodleGrades, ["synced_at"]),
        importedEvidence: sortByLatest(skillImportedLmsEvidence, ["imported_at"]),
      },
      practicalTask: {
        latestAttempt,
        attemptHistory: mcqHistory,
      },
      peerReviews: sortByLatest(skillPeerReviews, ["reviewed_at", "review_date", "created_at"]),
      teacherFeedback: sortByLatest(skillTeacherFeedback, ["reviewed_at"]),
      externalEvidence: sortByLatest(skillExternalEvidence, ["occurred_at", "created_at"]),
      institutionReview: {
        status: asNullableText(institutionRequest?.status) ?? asNullableText(attestation?.status),
        feedback: asNullableText(institutionRequest?.institution_feedback) ?? asNullableText(attestation?.remarks),
        reviewedAt: asNullableText(institutionRequest?.reviewed_at) ?? asNullableText(attestation?.updated_at),
      },
      credentialMetadata: skillCredentialMetadata,
      evidenceTimestamps: {
        github: sortStringsByLatest([
          ...skillGithubRepos.map((row) => asNullableText(row.last_updated) ?? asNullableText(row.synced_at)),
          ...skillGithubActivities.map((row) => asNullableText(row.occurred_at) ?? asNullableText(row.synced_at)),
          ...skillGithubEvidenceRecords.map((row) => asNullableText(row.sync_date)),
          ...githubReviews.map((row) => asNullableText(row.reviewed_at) ?? asNullableText(row.review_date) ?? asNullableText(row.created_at)),
        ]),
        lms: sortStringsByLatest([
          ...skillLmsEvidence.map((row) => asNullableText(row.fetched_at)),
          ...skillMoodleCourses.map((row) => asNullableText(row.synced_at)),
          ...skillMoodleAssignments.map((row) => asNullableText(row.submitted_at) ?? asNullableText(row.graded_at) ?? asNullableText(row.synced_at)),
          ...skillMoodleGrades.map((row) => asNullableText(row.synced_at)),
          ...skillImportedLmsEvidence.map((row) => asNullableText(row.imported_at)),
        ]),
        practicalTask: sortStringsByLatest(mcqHistory.map((item) => item.submittedAt)),
        peerReviews: sortStringsByLatest(skillPeerReviews.map((row) =>
          asNullableText(row.reviewed_at) ?? asNullableText(row.review_date) ?? asNullableText(row.created_at),
        )),
        teacherFeedback: sortStringsByLatest(skillTeacherFeedback.map((row) => asNullableText(row.reviewed_at))),
        externalEvidence: sortStringsByLatest(skillExternalEvidence.map((row) =>
          asNullableText(row.occurred_at) ?? asNullableText(row.created_at),
        )),
      },
      sourceBadges: [],
      evidenceCount: 0,
      status: {
        taskStatus: latestAttempt?.status ?? null,
        reviewStatus: reviewCount > 0 ? "Review Available" : "Pending Review",
        verificationStatus,
        walletStatus: "Evidence Collected",
      },
      metadata: {
        createdAt: asNullableText(skill.created_at) ?? new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        evidenceCount: 0,
        sourceMetadata: [],
        evidenceHashes: [],
      },
    };

    const sourceBadges = deriveWalletSourceBadges({
      github: [
        ...summaryBase.github.repos,
        ...summaryBase.github.activities,
        ...summaryBase.github.evidenceRecords,
        ...summaryBase.github.reviews,
      ],
      lms: [
        ...summaryBase.lms.evidence,
        ...summaryBase.lms.courses,
        ...summaryBase.lms.assignments,
        ...summaryBase.lms.grades,
        ...summaryBase.lms.importedEvidence,
      ],
      practicalTasks: summaryBase.practicalTask.attemptHistory,
      reviews: [...summaryBase.peerReviews, ...summaryBase.teacherFeedback],
    });

    const evidenceCount = countWalletEvidence(summaryBase);
    const walletStatus = deriveWalletRecordStatus({
      githubCount:
        summaryBase.github.repos.length
        + summaryBase.github.activities.length
        + summaryBase.github.evidenceRecords.length
        + summaryBase.github.reviews.length,
      lmsCount:
        summaryBase.lms.evidence.length
        + summaryBase.lms.courses.length
        + summaryBase.lms.assignments.length
        + summaryBase.lms.grades.length
        + summaryBase.lms.importedEvidence.length
        + summaryBase.externalEvidence.length,
      practicalTaskStatus: latestAttempt?.status ?? null,
      reviewCount,
    });

    const updatedAt = sortStringsByLatest([
      ...summaryBase.evidenceTimestamps.github,
      ...summaryBase.evidenceTimestamps.lms,
      ...summaryBase.evidenceTimestamps.practicalTask,
      ...summaryBase.evidenceTimestamps.peerReviews,
      ...summaryBase.evidenceTimestamps.teacherFeedback,
      ...summaryBase.evidenceTimestamps.externalEvidence,
      asNullableText(institutionRequest?.reviewed_at),
      asNullableText(institutionRequest?.updated_at),
      asNullableText(attestation?.updated_at),
      asNullableText(skill.created_at),
    ])[0] ?? new Date().toISOString();

    const summary: WalletEvidenceSummary = {
      ...summaryBase,
      sourceBadges,
      evidenceCount,
      status: {
        ...summaryBase.status,
        walletStatus,
      },
      metadata: {
        createdAt: asNullableText(skill.created_at) ?? updatedAt,
        updatedAt,
        evidenceCount,
        sourceMetadata: sourceBadges,
        evidenceHashes: [],
      },
    };

    summary.metadata.evidenceHashes = extractEvidenceHashes(summary);

    const persistedRow: PersistedWalletRow = {
      id: `derived-${competencyId}`,
      learner_id: userId,
      competency_id: competencyId,
      competency_name: competencyName,
      status: walletStatus,
      practical_task_status: latestAttempt?.status ?? null,
      evidence_summary: summary,
      created_at: summary.metadata.createdAt,
      updated_at: summary.metadata.updatedAt,
    };

    return rowToWalletRecord(persistedRow, summary);
  });

  logWalletLoad({
    declaredSkillCount: skillRows.length,
    lmsEvidenceCount: lmsEvidenceAll.length,
    matches: walletMatchLog,
  });

  return records
    .filter((record) => record.evidenceCount > 0 || record.taskResult || record.verificationStatus !== "Unverified")
    .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
}

function buildVerificationResult(params: {
  row: PresentationRow;
  disclosedPayload: Record<string, unknown>;
}): PublicPresentationVerification {
  const expired = params.row.expires_at ? new Date(params.row.expires_at).getTime() < Date.now() : false;
  const revoked = Boolean(params.row.revoked_at);
  const payloadHashMatches = hashDisclosurePayload(params.disclosedPayload) === params.row.payload_hash;
  const learnerDid = params.row.verification_method?.split("#")[0] ?? null;
  const proofValid = params.row.proof_value
    ? verifySelectiveDisclosureProof({
        learnerDid,
        competencyId: params.row.competency_id,
        learnerId: params.row.learner_id,
        payloadHash: params.row.payload_hash,
        createdAt: params.row.created_at,
        expiresAt: params.row.expires_at,
        proof: { proofValue: params.row.proof_value },
      })
    : false;

  const recordUnmodified = payloadHashMatches;
  let result: PublicPresentationVerification["result"] = "Invalid/Tampered";
  if (revoked) result = "Revoked";
  else if (expired) result = "Expired";
  else if (payloadHashMatches && proofValid && recordUnmodified) result = "Valid Proof";

  return {
    tokenValid: true,
    expired,
    revoked,
    payloadHashMatches,
    proofValid,
    recordUnmodified,
    result,
  };
}

async function withLedgerRevocation(
  row: PresentationRow,
  verification: PublicPresentationVerification,
): Promise<PublicPresentationVerification> {
  if (verification.revoked || verification.expired) return verification;
  const credentialRef = asText(row.disclosed_payload.publicCredentialRef);
  const selected = credentialRef ? await loadCredentialByIdOrUri(credentialRef) : null;
  if (credentialRef ? !!selected?.revoked_at : await isIssuedCredentialRevoked(row.learner_id, row.competency_id)) {
    return { ...verification, revoked: true, result: "Revoked" };
  }
  return verification;
}

async function ledgerSnapshotForCompetency(learnerId: string, competencyId: string): Promise<{
  ledgerStatus: string;
  ledgerDetail: string | null;
  ledger: PublicCredentialLedger | null;
  signatureStatus?: string;
}> {
  const cred = await findCredentialForLearnerCompetency(learnerId, competencyId);
  if (!cred) {
    return { ledgerStatus: "not_found", ledgerDetail: null, ledger: null };
  }
  const result = await verifyPublicCredential(cred.id);
  return {
    ledgerStatus: result.status,
    ledgerDetail: result.detail ?? null,
    signatureStatus: result.checks.signature,
    ledger: {
      credentialId: result.credentialId,
      hash: result.hash,
      anchorTxId: result.anchorTxId,
      anchoredAt: result.anchoredAt,
      verifiedAt: result.verifiedAt,
    },
  };
}

async function ledgerSnapshotForPresentation(row: PresentationRow): Promise<{
  ledgerStatus: string;
  ledgerDetail: string | null;
  ledger: PublicCredentialLedger | null;
  signatureStatus?: string;
}> {
  const credentialRef = asText(row.disclosed_payload.publicCredentialRef);
  if (!credentialRef) return ledgerSnapshotForCompetency(row.learner_id, row.competency_id);
  const result = await verifyPublicCredential(credentialRef);
  return { ledgerStatus: result.status, ledgerDetail: result.detail ?? null, signatureStatus: result.checks.signature, ledger: {
    credentialId: result.credentialId, hash: result.hash, anchorTxId: result.anchorTxId,
    anchoredAt: result.anchoredAt, verifiedAt: result.verifiedAt,
  } };
}

async function issuedCompetencyIds(
  userId: string,
  records: WalletCompetencyRecordView[],
): Promise<Set<string>> {
  const { data, error } = await getServiceSupabase()
    .from("credentials")
    .select("skill_name")
    .eq("user_id", userId)
    .is("revoked_at", null);
  if (error) throw new AppError(error.message, 500);
  const names = new Set(
    (data ?? [])
      .map((row) => String(row.skill_name ?? "").trim().toLowerCase())
      .filter(Boolean),
  );
  return new Set(
    records
      .filter((record) => names.has(record.competencyName.trim().toLowerCase()))
      .map((record) => record.competencyId),
  );
}

function recordsForShareScope(
  scope: WalletShareScope,
  primary: WalletCompetencyRecordView,
  records: WalletCompetencyRecordView[],
  issuedIds: Set<string>,
): WalletCompetencyRecordView[] {
  const siblingIds = new Set(siblingIdsForShareScope(
    scope,
    primary.competencyId,
    records.map((record) => record.competencyId),
    issuedIds,
  ));
  return records.filter((record) => siblingIds.has(record.competencyId));
}

async function annotatePayloadSkillTrust(
  learnerId: string,
  payload: Record<string, unknown>,
  primary: { competencyId: string; credential: Awaited<ReturnType<typeof findCredentialForLearnerCompetency>> },
): Promise<void> {
  const skills = Array.isArray(payload.skills) ? payload.skills : [];
  for (const item of skills) {
    if (!item || typeof item !== "object") continue;
    const skill = item as Record<string, unknown>;
    const competencyId = typeof skill.competencyId === "string" ? skill.competencyId : "";
    if (!competencyId) continue;
    const cred = competencyId === primary.competencyId
      ? primary.credential
      : await findCredentialForLearnerCompetency(learnerId, competencyId);
    if (!cred) {
      Object.assign(skill, annotateSkillTrust({
        issued: false,
        ledgerStatus: "not_found",
      }));
      continue;
    }
    const result = await verifyPublicCredential(cred.id);
    Object.assign(skill, annotateSkillTrust({
      issued: true,
      credentialId: cred.id,
      ledgerStatus: result.status,
      detail: result.detail,
    }));
  }
}

function mapPresentationRow(row: DbRow): PresentationRow {
  return {
    id: asText(row.id),
    learner_id: asText(row.learner_id),
    competency_id: asText(row.competency_id),
    selected_fields: Array.isArray(row.selected_fields)
      ? row.selected_fields.filter((item): item is WalletShareFieldId => typeof item === "string")
      : [],
    selection_mode: asText(row.selection_mode),
    disclosed_payload: asRecord(row.disclosed_payload) ?? {},
    payload_hash: asText(row.payload_hash),
    proof_type: asText(row.proof_type),
    proof_value: asNullableText(row.proof_value),
    verification_method: asNullableText(row.verification_method),
    share_token_hash: asText(row.share_token_hash),
    share_token_hint: asNullableText(row.share_token_hint),
    expires_at: asNullableText(row.expires_at),
    revoked_at: asNullableText(row.revoked_at),
    created_at: asNullableText(row.created_at) ?? new Date().toISOString(),
    updated_at: asNullableText(row.updated_at) ?? asNullableText(row.created_at) ?? new Date().toISOString(),
  };
}

async function loadPresentationByToken(token: string): Promise<PresentationRow> {
  const tokenHash = generateSha256Hash(token);
  const clients = [getServiceSupabase(), getRequestSupabase()];
  for (const client of clients) {
    const { data, error } = await client
      .from("selective_disclosure_presentations")
      .select("*")
      .eq("share_token_hash", tokenHash)
      .maybeSingle();
    if (error) {
      if (env.NODE_ENV === "development") {
        console.warn("[wallet service] token lookup failed:", error.message);
      }
      continue;
    }
    const row = asRecord(data);
    if (row) return mapPresentationRow(row);
  }

  throw new AppError("Presentation not found", 404);
}

function isShareActive(row: PresentationRow, now = Date.now()): boolean {
  if (row.revoked_at) return false;
  if (row.expires_at && new Date(row.expires_at).getTime() <= now) return false;
  return true;
}

type ShareTarget =
  | { kind: "public" }
  | { kind: "all-recruiters" }
  | { kind: "direct"; recipientUserId: string };

function sameShareTarget(payload: unknown, target: ShareTarget): boolean {
  if (target.kind === "direct") return directRecipientId(payload) === target.recipientUserId;
  if (target.kind === "all-recruiters") return isAllRecruiterShare(payload);
  return !directRecipientId(payload) && !isAllRecruiterShare(payload);
}

async function loadActiveShareForCompetency(
  userId: string,
  competencyId: string,
  target: ShareTarget = { kind: "public" },
): Promise<PresentationRow | null> {
  const rows = await fetchShareRowsStrict("create", () =>
    db()
      .from("selective_disclosure_presentations")
      .select("*")
      .eq("learner_id", userId)
      .eq("competency_id", competencyId)
      .is("revoked_at", null)
      .order("created_at", { ascending: false }),
  );
  const active = rows
    .map((row) => mapPresentationRow(row))
    .filter((row) => isShareActive(row) && sameShareTarget(row.disclosed_payload, target));
  return active[0] ?? null;
}

async function revokeDuplicateShares(
  userId: string,
  competencyId: string,
  keepId: string,
  target: ShareTarget = { kind: "public" },
): Promise<void> {
  const rows = await safeFetchRows("selective_disclosure_presentations", () =>
    db()
      .from("selective_disclosure_presentations")
      .select("id, expires_at, revoked_at, disclosed_payload")
      .eq("learner_id", userId)
      .eq("competency_id", competencyId)
      .is("revoked_at", null),
  );
  const extras = rows
    .filter((row) => asText(row.id) !== keepId && sameShareTarget(row.disclosed_payload, target))
    .map((row) => asText(row.id))
    .filter(Boolean);
  if (extras.length === 0) return;
  await writeWithOwnerOrService((client) =>
    client
      .from("selective_disclosure_presentations")
      .update({ revoked_at: new Date().toISOString() })
      .eq("learner_id", userId)
      .eq("competency_id", competencyId)
      .in("id", extras),
  );
}

async function assertRegisteredRecruiter(recipientUserId: string): Promise<{ name: string; organization: string }> {
  const { data: role, error } = await getServiceSupabase()
    .from("user_roles")
    .select("user_id")
    .eq("user_id", recipientUserId)
    .eq("role", ROLES.RECRUITER)
    .maybeSingle();
  if (error) throw new AppError("Recruiter directory is unavailable", 503);
  if (!role) throw new AppError("Choose a registered SIJIL recruiter.", 400);
  const { data: profile, error: profileError } = await getServiceSupabase()
    .from("recruiter_profiles")
    .select("full_name, company_name")
    .eq("user_id", recipientUserId)
    .maybeSingle();
  if (profileError) throw new AppError("Recruiter directory is unavailable", 503);
  const name = typeof profile?.full_name === "string" ? profile.full_name.trim() : "";
  const organization = typeof profile?.company_name === "string" ? profile.company_name.trim() : "";
  if (!name || !organization) {
    throw new AppError("That recruiter has not finished a public profile.", 409);
  }
  return { name, organization };
}

export class WalletService {
  async getCompetencies(userId: string): Promise<WalletCompetencyRecordView[]> {
    return loadAggregatedWallet(userId);
  }

  async getCompetency(userId: string, competencyId: string): Promise<WalletCompetencyDetailView> {
    const records = await loadAggregatedWallet(userId);
    const record = records.find((item) => item.competencyId === competencyId);
    if (!record) throw new AppError("Competency wallet record not found", 404);
    const shares = await listSharesForCompetency(userId, competencyId);
    return { record, shares };
  }

  async syncCompetency(userId: string, competencyId: string): Promise<WalletCompetencyRecordView> {
    const records = await loadAggregatedWallet(userId);
    const record = records.find((item) => item.competencyId === competencyId);
    if (!record) throw new AppError("Competency wallet record not found", 404);
    await persistWalletRecord(record);
    return record;
  }

  async shareCompetency(
    userId: string,
    competencyId: string,
    input: ShareWalletCompetencyInput,
  ): Promise<ShareWalletCompetencyResult> {
    const publicLink = !input.shareAudience && !input.recipientUserId;
    const useSelectedRecruiterDetails = input.shareAudience === "all-recruiters"
      && input.consentToAllRecruiters === true && !input.selectedFields.includes("complete_evidence_package");
    const exact = !useSelectedRecruiterDetails && (input.shareAudience === "all-recruiters" || input.recipientUserId)
      ? await disclosurePreferencesStore().get(userId)
      : undefined;
    const records = await loadAggregatedWallet(userId);
    const record = records.find((item) => item.competencyId === competencyId);
    if (!record) throw new AppError("Competency wallet record not found", 404);
    const issuedCred = input.credentialId
      ? await loadCredentialByIdOrUri(input.credentialId)
      : await findCredentialForLearnerCompetency(userId, competencyId);
    if (input.credentialId && (
      !issuedCred || issuedCred.user_id !== userId || (!publicLink && issuedCred.skill_name !== record.competencyName)
    )) {
      throw new AppError("Credential does not belong to this wallet competency", 404);
    }
    if (publicLink && issuedCred) await resolveCredentialCompetency(issuedCred, userId, competencyId);
    if (issuedCred?.revoked_at) {
      throw new AppError("Cannot create a presentation for a revoked credential", 409);
    }
    await persistWalletRecord(record);
    const learnerContext = await loadLearnerDisclosureContext(userId);
    const shareScope: WalletShareScope = input.shareAudience === "all-recruiters" || input.shareScope === "selected"
      ? "selected"
      : input.shareScope === "issued"
        ? "issued"
        : "all";
    const issuedIds = await issuedCompetencyIds(userId, records);
    if (shareScope === "issued" && !canCreateIssuedOnlyShare(competencyId, issuedIds)) {
      throw new AppError("Selected competency has no issued credential", 409);
    }
    // Reject unlinked evidence share attempts; then sanitize (force omit / disable private).
    if (!publicLink) assertEvidenceModesAllowed(input.evidenceModes, record);
    const evidenceModes: EvidenceModes = publicLink ? DEFAULT_EVIDENCE_MODES : sanitizeEvidenceModesForRecord(
      input.evidenceModes ?? DEFAULT_EVIDENCE_MODES,
      record,
    );
    // Details mode must include the evidence field even when the UI only sent
    // evidenceModes (radios) and left selectedFields as identity/timestamps.
    // Private/omit never put exact evidence into the frozen payload.
    const fieldsForPayload = resolveShareFieldsForModes(
      publicLink ? input.selectedFields.filter((field) => [
        "competency_name", "learner_name", "timestamps", "verification_status", "credential_metadata",
      ].includes(field)) : input.selectedFields,
      evidenceModes,
    ) as WalletShareFieldId[];
    if (useSelectedRecruiterDetails && evidenceModes.github_evidence === "details") {
      await githubSyncService.fillMissingLearnerCommitMetrics(userId, record.evidencePackage.github.repos);
    }
    let disclosedPayload = buildDisclosedPayload(
      record,
      publicLink ? fieldsForPayload.filter((field) => field !== "credential_metadata") : fieldsForPayload,
      learnerContext,
      publicLink ? [] : recordsForShareScope(shareScope, record, records, issuedIds),
      publicLink || input.shareAudience === "all-recruiters" ? issuedCred?.valid_from ?? null : undefined,
      useSelectedRecruiterDetails ? recruiterShareExactPreferences({ evidenceModes }) : exact,
    );
    if (useSelectedRecruiterDetails) disclosedPayload.recruiterEvidenceConsent = "selected-details-v1";
    const peerReviewShareOptions = normalizePeerReviewShareOptions(
      evidenceModes.peer_reviews === "details" ? input.peerReviewShareOptions : null,
    );
    if (useSelectedRecruiterDetails && input.consentToRecruiterEvidenceDetails === true
      && (evidenceModes.lms_evidence === "details" || evidenceModes.peer_reviews === "details")) {
      disclosedPayload.recruiterEvidenceDetails = await loadRecruiterEvidenceDetails(
        db(),
        record,
        evidenceModes,
        fieldsForPayload.includes("competency_name"),
        peerReviewShareOptions,
      );
    }
    if (evidenceModes.peer_reviews === "details") {
      disclosedPayload.peerReviewShareOptions = peerReviewShareOptions;
      const evidence = disclosedPayload.evidence && typeof disclosedPayload.evidence === "object"
        && !Array.isArray(disclosedPayload.evidence)
        ? disclosedPayload.evidence as Record<string, unknown>
        : {};
      const details = disclosedPayload.recruiterEvidenceDetails && typeof disclosedPayload.recruiterEvidenceDetails === "object"
        ? disclosedPayload.recruiterEvidenceDetails as Record<string, unknown>
        : null;
      const reviewRows = Array.isArray(details?.reviews) ? details.reviews : [];
      const prior = evidence.peerReviews && typeof evidence.peerReviews === "object" && !Array.isArray(evidence.peerReviews)
        ? evidence.peerReviews as Record<string, unknown>
        : {};
      const feedbackShared = peerReviewShareOptions.includeFeedback
        && reviewRows.some((row) => {
          const item = row && typeof row === "object" ? row as Record<string, unknown> : {};
          return typeof item.feedback === "string" && item.feedback.trim().length > 0;
        });
      const detailRequested = peerReviewShareOptions.includeFeedback
        || peerReviewShareOptions.includeReviewerIdentity;
      evidence.peerReviews = {
        ...prior,
        reviewCount: detailRequested
          ? reviewRows.length
          : (typeof prior.reviewCount === "number" ? prior.reviewCount : reviewRows.length),
        feedbackShared,
        identityShared: peerReviewShareOptions.includeReviewerIdentity && reviewRows.some((row) => {
          const item = row && typeof row === "object" ? row as Record<string, unknown> : {};
          return typeof item.reviewer === "string" && item.reviewer.trim().length > 0;
        }),
        summary: typeof prior.summary === "string" ? prior.summary : "Peer reviews on file",
      };
      disclosedPayload.evidence = evidence;
    }
    disclosedPayload.shareScope = shareScope;
    disclosedPayload.evidenceModes = evidenceModes;
    disclosedPayload.anchorStatus = "Not anchored";
    if (!publicLink && input.competencyVersionIds && input.competencyVersionIds.length > 0) {
      const { listLearnerVersions } = await import("./competency-version.store");
      const owned = await listLearnerVersions(userId);
      // Learner-selected version ids may include prior skill versions for longitudinal
      // disclosure. Only issued rows with a stored credential id are shareable.
      const allowed = input.competencyVersionIds.filter((id) => owned.some((row) =>
        row.id === id && row.status === "issued" && Boolean(row.credentialId),
      ));
      if (allowed.length !== input.competencyVersionIds.length) {
        throw new AppError("Only an issued credential version can be shared.", 409);
      }
      disclosedPayload.competencyVersionIds = allowed;
    }
    if (!publicLink) await annotatePayloadSkillTrust(userId, disclosedPayload, { competencyId, credential: issuedCred });
    if (publicLink && !issuedCred && input.publicEvidence?.length) {
      throw new AppError("Select an issued credential to disclose evidence", 409);
    }
    if (publicLink && issuedCred) {
      const requested = publicEvidenceCategories(input.publicEvidence);
      const signed = requested.length ? await loadSignedEvidenceCategories(issuedCred, competencyId) : [];
      if (requested.some((category) => !signed.includes(category))) {
        throw new AppError("Only evidence in the issued credential can be displayed on a public link", 409);
      }
      disclosedPayload.publicCredential = {
        issuer: issuedCred.issuer_name,
        issuedAt: issuedCred.valid_from,
        credentialId: issuedCred.credential_uri,
        evidence: requested,
      };
      disclosedPayload.publicCredentialRef = issuedCred.id;
    }

    const zkpAttachment = await buildShareZkpAttachment({
      userId,
      record,
      modes: { ...evidenceModes, lms_evidence: "omit", peer_reviews: "omit" },
      credential: issuedCred,
    });
    if (zkpAttachment.privateResults.length > 0) {
      disclosedPayload.privateResults = zkpAttachment.privateResults;
    }
    if (zkpAttachment.proofs.length > 0) {
      disclosedPayload.zkProofs = zkpAttachment.proofs.map((proof) => ({
        claimType: proof.claimType,
        policyId: proof.policyId,
        circuitId: proof.circuitId,
        threshold: proof.threshold,
        commitment: proof.commitment,
        publicSignals: proof.publicSignals,
        proof: proof.proof,
        credentialId: proof.credentialId,
        ...(proof.snapshotId ? { snapshotId: proof.snapshotId } : {}),
        verified: true,
        verifiedBy: "sijil",
      }));
    }

    // Issuer-bound SD metadata (crypto when credential has selectiveDisclosure; else legacy label).
    if (issuedCred) {
      const proofValue = issuedCred.proof && typeof issuedCred.proof === "object"
        ? String((issuedCred.proof as Record<string, unknown>).proofValue ?? "") || null
        : null;
      const verify = await evaluateCredentialVerification(
        {
          found: true,
          credentialId: issuedCred.id,
          storedHash: issuedCred.credential_hash ?? null,
          storedDocument: issuedCred.credential_document ?? null,
          proofValue,
          revokedAt: issuedCred.revoked_at ?? null,
          anchorStatus: issuedCred.anchor_status ?? "pending",
          anchorTxId: issuedCred.anchor_tx_id ?? null,
          anchoredAt: issuedCred.anchored_at ?? null,
          holderDid: issuedCred.holder_did,
          issuerDid: issuedCred.issuer_did,
        },
        { verifySignature: verifyCredentialHash, ledger: getEvaluateLedgerService() },
      );
      const manifest = readSelectiveDisclosureManifest(issuedCred.credential_document);
      const issuerCheck = verify.checks.signature === "valid"
        ? "valid" as const
        : verify.checks.signature === "missing"
          ? "missing" as const
          : "invalid" as const;
      if (manifest) {
        // Load issuer salts only when the migration table is available.
        const storedClaims: Array<{ claimId: string; salt: string; value: string }> = [];
        const { data: saltRows, error: saltErr } = await getServiceSupabase()
          .from("credential_sd_claims")
          .select("claim_id, salt, value_fingerprint")
          .eq("credential_id", issuedCred.id);
        if (!saltErr && Array.isArray(saltRows)) {
          const doc = issuedCred.credential_document && typeof issuedCred.credential_document === "object"
            ? issuedCred.credential_document as Record<string, unknown>
            : {};
          const credentialSubject = doc.credentialSubject && typeof doc.credentialSubject === "object"
            ? doc.credentialSubject as Record<string, unknown>
            : {};
          const valueByClaim: Record<string, string> = {
            competency_name: String(credentialSubject.skillName ?? credentialSubject.name ?? issuedCred.skill_name ?? ""),
            holder_did: String(issuedCred.holder_did ?? ""),
            issue_date: String(doc.validFrom ?? issuedCred.valid_from ?? ""),
            learner_name: String(learnerContext.displayName ?? ""),
          };
          for (const row of saltRows) {
            const claimId = asText(row.claim_id);
            const salt = asText(row.salt);
            const value = valueByClaim[claimId];
            if (!claimId || !salt || !value) continue;
            storedClaims.push({ claimId, salt, value });
          }
        }

        const disclosures: SdDisclosure[] = storedClaims.length > 0
          ? buildDisclosuresForSelection({
              selectedFields: input.selectedFields,
              storedClaims,
            })
          : [];
        const checked = storedClaims.length > 0
          ? verifyDisclosuresAgainstManifest(manifest, disclosures)
          : { ok: false as const, reason: "sd_salts_unavailable" };

        // Without persisted salts, do not advertise cryptographic SD.
        disclosedPayload.selectiveDisclosure = checked.ok
          ? cryptoSdBundle({
              credentialId: issuedCred.id,
              credentialHash: issuedCred.credential_hash ?? null,
              issuerDid: issuedCred.issuer_did,
              holderDid: issuedCred.holder_did,
              disclosures,
              withheldDigests: checked.withheldDigests,
              issuerSignatureCheck: issuerCheck,
            })
          : {
              ...legacySdBundle({
                credentialId: issuedCred.id,
                credentialHash: issuedCred.credential_hash ?? null,
                issuerDid: issuedCred.issuer_did,
                holderDid: issuedCred.holder_did,
              }),
              issuerSignatureCheck: issuerCheck,
              note: saltErr || storedClaims.length === 0
                ? "Credential has signed SD digests, but claim salts are unavailable (apply credential_sd_claims migration / re-issue). Using legacy field filtering."
                : "Selective disclosure digests failed verification; falling back to legacy field filtering.",
            };
      } else {
        disclosedPayload.selectiveDisclosure = {
          ...legacySdBundle({
            credentialId: issuedCred.id,
            credentialHash: issuedCred.credential_hash ?? null,
            issuerDid: issuedCred.issuer_did,
            holderDid: issuedCred.holder_did,
          }),
          issuerSignatureCheck: issuerCheck,
          note: issuerCheck === "valid"
            ? "Issuer signature verified on the credential. Claim filtering is legacy application-level (not cryptographic SD)."
            : "Legacy application-level field filtering. Issuer signature check: " + issuerCheck,
        };
      }
      if (input.shareAudience === "all-recruiters" || input.recipientUserId) {
        disclosedPayload.sharedCredentialId = issuedCred.id;
        disclosedPayload.recruiterCredentialInfo = {
          issuer: issuedCred.issuer_name,
          issuedAt: fieldsForPayload.includes("timestamps") ? issuedCred.valid_from : null,
        };
      }
      disclosedPayload.issuerSignatureStatus = issuerCheck;
    } else {
      disclosedPayload.selectiveDisclosure = {
        disclosureScheme: SD_SCHEME_LEGACY,
        note: "No issued credential linked; share uses application-level filtering only.",
        issuerSignatureCheck: "missing",
      };
      disclosedPayload.issuerSignatureStatus = "missing";
    }

    disclosedPayload = enforcePrivateGithubDisclosure(disclosedPayload);
    assertNoPrivateWitnessLeak(disclosedPayload);

    if (Object.keys(disclosedPayload).length === 0) {
      throw new AppError("Selected fields did not produce a shareable payload", 400);
    }

    const recipientUserId = input.recipientUserId ?? null;
    const shareWithAllRecruiters = input.shareAudience === "all-recruiters";
    if (shareWithAllRecruiters && input.consentToAllRecruiters !== true) {
      throw new AppError("Confirm that all registered SIJIL recruiters may see this.", 400);
    }
    if (shareWithAllRecruiters && recipientUserId) {
      throw new AppError("Choose either one recruiter or all recruiters.", 400);
    }
    let recipientName: string | null = null;
    let recipientOrganization: string | null = null;
    const shareTarget: ShareTarget = recipientUserId
      ? { kind: "direct", recipientUserId }
      : shareWithAllRecruiters
        ? { kind: "all-recruiters" }
        : { kind: "public" };
    if (recipientUserId) {
      const recipient = await assertRegisteredRecruiter(recipientUserId);
      if (recipientUserId === userId) {
        throw new AppError("Choose a registered SIJIL recruiter.", 400);
      }
      recipientName = recipient.name;
      recipientOrganization = recipient.organization;
      disclosedPayload.shareKind = DIRECT_RECRUITER_SHARE;
      disclosedPayload.recipientUserId = recipientUserId;
      disclosedPayload.recipientName = recipient.name;
      disclosedPayload.recipientOrganization = recipient.organization;
    } else if (shareWithAllRecruiters) {
      disclosedPayload.shareKind = ALL_RECRUITERS_SHARE;
      disclosedPayload.consentedAt = new Date().toISOString();
    }

    const token = randomUUID();
    const tokenHash = generateSha256Hash(token);
    const now = new Date().toISOString();
    const expiresAt = new Date(Date.now() + (input.expiresInDays ?? 30) * 86_400_000).toISOString();
    const payloadHash = hashDisclosurePayload(disclosedPayload);
    const existing = await loadActiveShareForCompetency(userId, competencyId, shareTarget);
    const createdAt = existing?.created_at ?? now;
    const proof = buildSelectiveDisclosureProof({
      learnerDid: record.learnerDid,
      competencyId,
      learnerId: userId,
      payloadHash,
      createdAt,
      expiresAt,
    });

    const shareRow = {
      learner_id: userId,
      competency_id: competencyId,
      // Persist the fields that actually entered the frozen payload so recipient
      // ledgers (which key off selected_fields) show authorized details.
      selected_fields: fieldsForPayload,
      selection_mode: input.selectionMode,
      disclosed_payload: disclosedPayload,
      payload_hash: payloadHash,
      proof_type: "SignedSelectiveDisclosure",
      proof_value: proof.proofValue,
      verification_method: proof.verificationMethod,
      share_token_hash: tokenHash,
      share_token_hint: token.slice(0, 8),
      expires_at: expiresAt,
      revoked_at: null,
      updated_at: now,
    };

    const service = getServiceSupabase();
    const { data, error } = existing
      ? await service
        .from("selective_disclosure_presentations")
        .update(shareRow)
        .eq("id", existing.id)
        .eq("learner_id", userId)
        .select("id, expires_at")
        .single()
      : await service
        .from("selective_disclosure_presentations")
        .insert({ ...shareRow, created_at: now })
        .select("id, expires_at")
        .single();

    if (error) {
      console.error("share create failed", { code: error.code ?? null });
      throw shareCreateFailure(error);
    }

    if (existing) {
      await revokeDuplicateShares(userId, competencyId, asText((data as DbRow).id), shareTarget);
    }

    return {
      shareId: asText((data as DbRow).id),
      shareUrl: `${env.FRONTEND_URL.replace(/\/$/, "")}/credential/${encodeURIComponent(token)}`,
      token,
      tokenHint: token.slice(0, 8),
      proofType: "SignedSelectiveDisclosure",
      expiresAt: asNullableText((data as DbRow).expires_at),
      delivery: recipientUserId ? "direct-recruiter" : shareWithAllRecruiters ? "all-recruiters" : "public-link",
      recipientName,
      recipientOrganization,
    };
  }

  async listRegisteredRecruiters(query: string): Promise<Array<{
    id: string;
    name: string;
    organization: string;
    title: string;
  }>> {
    const { data: roles, error } = await getServiceSupabase()
      .from("user_roles")
      .select("user_id")
      .eq("role", ROLES.RECRUITER)
      .limit(100);
    if (error) throw new AppError("Recruiter directory is unavailable", 503);
    const ids = (roles ?? [])
      .map((row) => (typeof row.user_id === "string" ? row.user_id : ""))
      .filter(Boolean);
    if (ids.length === 0) return [];
    const { data: profiles, error: profileError } = await getServiceSupabase()
      .from("recruiter_profiles")
      .select("user_id, full_name, company_name, job_title")
      .in("user_id", ids);
    if (profileError) throw new AppError("Recruiter directory is unavailable", 503);
    const needle = query.trim().toLowerCase();
    return (profiles ?? [])
      .map((row) => ({
        id: typeof row.user_id === "string" ? row.user_id : "",
        name: typeof row.full_name === "string" ? row.full_name.trim() : "",
        organization: typeof row.company_name === "string" ? row.company_name.trim() : "",
        title: typeof row.job_title === "string" ? row.job_title.trim() : "",
      }))
      .filter((row) => row.id && row.name && row.organization)
      .filter((row) => !needle || `${row.name} ${row.organization} ${row.title}`.toLowerCase().includes(needle))
      .slice(0, 20);
  }

  async listOwnerShares(userId: string): Promise<OwnerShareSummary[]> {
    const rows = await fetchShareRowsStrict("list", () =>
      db()
        .from("selective_disclosure_presentations")
        .select("id, disclosed_payload, expires_at, revoked_at, created_at")
        .eq("learner_id", userId)
        .order("created_at", { ascending: false })
        .limit(50),
    );
    return rows.map((row) => {
      const payload = asRecord(row.disclosed_payload) ?? {};
      const competency = asRecord(payload.competency);
      const shareKind = payload.shareKind === ALL_RECRUITERS_SHARE
        ? "all-recruiters"
        : payload.shareKind === DIRECT_RECRUITER_SHARE
          ? "direct-recruiter"
          : "public-link";
      return {
        id: asText(row.id),
        label: typeof competency?.name === "string" && competency.name.trim() ? competency.name.trim() : "Achievement",
        shareKind,
        recipientName: typeof payload.recipientName === "string" ? payload.recipientName : null,
        recipientOrganization: typeof payload.recipientOrganization === "string" ? payload.recipientOrganization : null,
        shareStatus: mapPresentationStatus({
          expires_at: asNullableText(row.expires_at),
          revoked_at: asNullableText(row.revoked_at),
        }),
        createdAt: asNullableText(row.created_at) ?? new Date().toISOString(),
        expiresAt: asNullableText(row.expires_at),
      };
    });
  }

  async revokeShare(userId: string, shareId: string): Promise<void> {
    const { error } = await writeWithOwnerOrService((client) =>
      client
        .from("selective_disclosure_presentations")
        .update({ revoked_at: new Date().toISOString() })
        .eq("id", shareId)
        .eq("learner_id", userId),
    );

    if (error) throwDbError(error, "Could not revoke share link");
  }

  /**
   * Email an existing public verification link. Does not create a new share.
   * Token must match the stored hash; URL is always built from FRONTEND_URL.
   */
  async emailPublicShare(
    userId: string,
    shareId: string,
    input: { recipientEmail: string; token: string },
  ): Promise<{ sent: true; recipientEmail: string }> {
    const { sendPublicShareEmail } = await import("../utils/publicShareEmail");
    const { isSmtpConfigured } = await import("../utils/mailer");

    const { data, error } = await getServiceSupabase()
      .from("selective_disclosure_presentations")
      .select("*")
      .eq("id", shareId)
      .maybeSingle();

    if (error) throw new AppError("Share could not be checked", 503);
    if (!data) throw new AppError("Share not found", 404);

    const presentation = mapPresentationRow(data as DbRow);
    if (presentation.learner_id !== userId) {
      throw new AppError("Not authorized to send this share", 403);
    }
    if (presentation.revoked_at) {
      throw new AppError("This share has been revoked and cannot be emailed", 409);
    }
    if (!isShareActive(presentation)) {
      throw new AppError("This share has expired and cannot be emailed", 409);
    }
    if (isAllRecruiterShare(presentation.disclosed_payload) || directRecipientId(presentation.disclosed_payload)) {
      throw new AppError("Only public verification links can be emailed", 400);
    }

    const tokenHash = generateSha256Hash(input.token);
    if (tokenHash !== presentation.share_token_hash) {
      throw new AppError("Share token does not match this link", 403);
    }

    const competency = asRecord(presentation.disclosed_payload.competency);
    const skillName = typeof competency?.name === "string" && competency.name.trim()
      ? competency.name.trim()
      : "Verified credential";

    const verifyUrl = `${env.FRONTEND_URL.replace(/\/$/, "")}/credential/${encodeURIComponent(input.token)}`;

    if (!isSmtpConfigured()) {
      throw new AppError(
        "Email is not configured. Set SMTP_USER and a Gmail App Password as SMTP_PASS in backend/.env, then restart the backend. You can still copy the link.",
        503,
      );
    }

    try {
      const result = await sendPublicShareEmail({
        recipientEmail: input.recipientEmail,
        skillName,
        verifyUrl,
      });
      if (!result.delivered) {
        throw new AppError("Unable to send email. You can still copy the link.", 503);
      }
    } catch (err) {
      if (err instanceof AppError) throw err;
      const detail = err instanceof Error ? err.message : "";
      // Do not echo provider payloads that might include sensitive material.
      if (/Invalid login|535|BadCredentials|Username and Password not accepted/i.test(detail)) {
        throw new AppError(
          "Email login was rejected by Gmail. Use SMTP_USER and a Google App Password (not your normal Gmail password) in backend/.env, then restart the backend. You can still copy the link.",
          503,
        );
      }
      throw new AppError("Unable to send email. You can still copy the link.", 503);
    }

    return { sent: true, recipientEmail: input.recipientEmail };
  }

  async getPublicPresentation(token: string): Promise<PublicPresentationView> {
    const row = await loadPublicShare(token);
    const verification = await withLedgerRevocation(row, buildVerificationResult({
      row,
      disclosedPayload: row.disclosed_payload,
    }));
    const access = shareLinkAccess({
      revoked: verification.revoked,
      expiresAt: row.expires_at,
    });
    const disclosedPayload = payloadVisibleToRecipient(
      access,
      access === "active" && verification.result === "Valid Proof"
        ? publicCredentialFields(row.disclosed_payload, row.selected_fields, row.competency_id)
        : {},
    );

    return {
      id: row.id,
      competencyId: access === "active" ? row.competency_id : "",
      selectedFields: access === "active" ? row.selected_fields : [],
      selectionMode: (row.selection_mode || "custom") as PublicPresentationView["selectionMode"],
      disclosedPayload,
      proofType: row.proof_type || "SignedSelectiveDisclosure",
      verificationMethod: row.verification_method,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      revokedAt: row.revoked_at,
      payloadHash: row.payload_hash,
      proofValue: access === "active" ? row.proof_value : null,
      verification,
    };
  }

  async resolveDirectShareForRecruiter(
    presentationId: string,
    recruiterUserId: string,
  ): Promise<{ learnerId: string; competencyId: string }> {
    const { data, error } = await getServiceSupabase()
      .from("selective_disclosure_presentations")
      .select("*")
      .eq("id", presentationId)
      .maybeSingle();
    if (error) throw new AppError("Share could not be checked", 503);
    if (!data) throw new AppError("Not authorized to verify this credential", 403);
    const row = mapPresentationRow(data as DbRow);
    const addressedToCaller = directRecipientId(row.disclosed_payload) === recruiterUserId;
    if (!isShareActive(row) || (!addressedToCaller && !isAllRecruiterShare(row.disclosed_payload))) {
      throw new AppError("Not authorized to verify this credential", 403);
    }
    return { learnerId: row.learner_id, competencyId: row.competency_id };
  }

  async resolveShareForZkp(token: string): Promise<{ learnerId: string; competencyId: string }> {
    const row = await loadPresentationByToken(token);
    if (!isShareActive(row) || row.disclosed_payload.publicCredentialRef) {
      throw new AppError("Not authorized to verify this credential", 403);
    }
    return { learnerId: row.learner_id, competencyId: row.competency_id };
  }

  async verifyPublicPresentation(
    token: string,
    disclosedPayload?: Record<string, unknown>,
  ): Promise<PublicPresentationView> {
    const row = await loadPublicShare(token);
    const redacted = publicCredentialFields(row.disclosed_payload, row.selected_fields, row.competency_id);
    // A recruiter echoing back the redacted view is checked against the signed original.
    const checked = !disclosedPayload || withoutDisclosureMeta(disclosedPayload) === withoutDisclosureMeta(redacted)
      ? row.disclosed_payload
      : disclosedPayload;
    const verification = await withLedgerRevocation(row, buildVerificationResult({
      row,
      disclosedPayload: checked,
    }));
    const access = shareLinkAccess({
      revoked: verification.revoked,
      expiresAt: row.expires_at,
    });

    return {
      id: row.id,
      competencyId: access === "active" ? row.competency_id : "",
      selectedFields: access === "active" ? row.selected_fields : [],
      selectionMode: (row.selection_mode || "custom") as PublicPresentationView["selectionMode"],
      disclosedPayload: payloadVisibleToRecipient(access, verification.result === "Valid Proof" ? redacted : {}),
      proofType: row.proof_type || "SignedSelectiveDisclosure",
      verificationMethod: row.verification_method,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      revokedAt: row.revoked_at,
      payloadHash: row.payload_hash,
      proofValue: access === "active" ? row.proof_value : null,
      verification,
    };
  }

  async getPublicCredential(token: string): Promise<PublicCredentialResponse> {
    const row = await loadPublicShare(token);
    return await this.toPublicCredential(token, row);
  }

  async getPublicResumePhoto(token: string): Promise<{ bytes: Uint8Array; contentType: string } | null> {
    const row = await loadPublicShare(token);
    if (row.disclosed_payload.publicCredentialRef || !isShareActive(row) || !row.selected_fields.includes("learner_photo")) return null;
    const verification = await withLedgerRevocation(row, buildVerificationResult({ row, disclosedPayload: row.disclosed_payload }));
    if (verification.result !== "Valid Proof" || learnerPhotoHidden(row.disclosed_payload)) return null;
    const learner = asRecord(row.disclosed_payload.learner);
    return downloadLearnerPhotoBytes(row.learner_id, asNullableText(learner?.photoUrl));
  }

  async getPublicCompetency(token: string, competencyId: string): Promise<PublicCompetencyResponse> {
    const row = await loadPublicShare(token);
    const result = await this.toPublicCredential(token, row);
    if (result.status !== "valid") {
      return { status: result.status, verified: false, verifiedAt: result.verifiedAt, competency: null, ledger: null };
    }
    if (competencyId !== row.competency_id) throw new AppError("This competency was not included in the share", 404);
    const payload = result.webView?.disclosedPayload ?? {};
    const competency = competencyFromSharePayload(payload, competencyId, row.competency_id);
    return { status: "valid", verified: result.verified, verifiedAt: result.verifiedAt,
      competency, ledger: [], ledgerStatus: result.ledgerStatus, ledgerDetail: result.ledgerDetail };
  }

  async getOwnerWalletResume(userId: string): Promise<{
    resume: PublicCredentialResponse["resume"];
    resumeText: string | null;
    competencyCount: number;
  }> {
    const records = await loadAggregatedWallet(userId);
    if (records.length === 0) {
      throw new AppError("No competency records to export", 404);
    }

    const learnerContext = await loadLearnerDisclosureContext(userId);
    const allFields = [...WALLET_SHARE_FIELD_IDS];
    const primary = records[0];
    const payload = buildDisclosedPayload(primary, allFields, learnerContext, records);

    const skills = records
      .filter((record) => record.competencyName.trim())
      .map((record) => ({
        competencyId: record.competencyId,
        name: record.competencyName,
        domain: record.domain,
        primary: record.competencyId === primary.competencyId,
        evidenceBacked: record.evidenceCount > 0,
        evidence: buildSkillEvidenceSlice(record, allFields),
      }));
    payload.skills = skills;

    const evidence = (payload.evidence && typeof payload.evidence === "object" && !Array.isArray(payload.evidence))
      ? payload.evidence as Record<string, unknown>
      : {};
    const githubRepos = records.flatMap((record) => record.evidencePackage.github.repos);
    const lmsCourses = records.flatMap((record) => record.evidencePackage.lms.courses);
    const lmsAssignments = records.flatMap((record) => record.evidencePackage.lms.assignments);
    const credentials = records.flatMap((record) => record.evidencePackage.credentialMetadata);
    evidence.github = {
      ...((evidence.github && typeof evidence.github === "object") ? evidence.github as Record<string, unknown> : {}),
      repos: githubRepos,
    };
    evidence.lms = {
      ...((evidence.lms && typeof evidence.lms === "object") ? evidence.lms as Record<string, unknown> : {}),
      courses: lmsCourses,
      assignments: lmsAssignments,
    };
    payload.evidence = evidence;
    if (credentials.length > 0) payload.credentialMetadata = credentials;
    if (learnerContext.photoUrl) {
      const learner = (payload.learner && typeof payload.learner === "object")
        ? payload.learner as Record<string, unknown>
        : {};
      learner.photoUrl = learnerContext.photoUrl;
      payload.learner = learner;
    }

    const resume = buildAtsResume(payload, "wallet", primary.competencyId);
    return {
      resume,
      resumeText: atsResumeToPlainText(resume),
      competencyCount: records.length,
    };
  }

  async getOwnerShareExport(userId: string, shareId: string): Promise<{
    status: PublicCredentialResponse["status"];
    resume: PublicCredentialResponse["resume"];
    resumeText: string | null;
    shareId: string;
  }> {
    const row = await loadPresentationByShareId(userId, shareId);
    const resolved = await this.toPublicCredential("owner", row);
    return {
      status: resolved.status,
      resume: resolved.resume,
      resumeText: resolved.resume ? atsResumeToPlainText(resolved.resume) : null,
      shareId: row.id,
    };
  }

  async getOwnerSharePresentation(userId: string, shareId: string): Promise<PresentationRow> {
    return loadPresentationByShareId(userId, shareId);
  }

  private async toPublicCredential(token: string, row: PresentationRow): Promise<PublicCredentialResponse> {
    const verification = await withLedgerRevocation(row, buildVerificationResult({
      row,
      disclosedPayload: row.disclosed_payload,
    }));
    const verifiedAt = new Date().toISOString();
    const walletExport = walletExportAvailability();
    const status = verification.revoked ? "revoked" : verification.expired ? "expired"
      : verification.result !== "Valid Proof" ? "invalid" : "valid";
    if (status !== "valid") {
      return { status, verified: false, verifiedAt, competencyId: null, selectedFields: [],
        selectionMode: row.selection_mode, resume: null, webView: null, walletExport: { apple: false, google: false } };
    }
    const ledgerInfo = await ledgerSnapshotForPresentation(row);
    if (ledgerInfo.ledgerStatus === "revoked" || (row.disclosed_payload.publicCredentialRef
      && ["tampered", "not_found"].includes(ledgerInfo.ledgerStatus))) {
      return { status: ledgerInfo.ledgerStatus === "revoked" ? "revoked" : "invalid",
        verified: false, verifiedAt, competencyId: null, selectedFields: [],
        selectionMode: row.selection_mode, resume: null, webView: null, walletExport: { apple: false, google: false } };
    }
    const ledgerVerified = ledgerInfo.ledgerStatus === "verified"
      && ledgerInfo.ledgerDetail !== "legacy_unverified_evidence";

    const resumeToken = token === "owner" ? row.id : token;
    // Frozen share only — never re-hydrate live wallet evidence into a presentation.
    const payload = token === "owner" ? await recruiterPayload(row, verifiedAt)
      : publicCredentialFields(row.disclosed_payload, row.selected_fields, row.competency_id);
    const resume = buildAtsResume(payload, resumeToken, row.competency_id, row.selected_fields);
    if (resume) {
      if (learnerPhotoHidden(payload)) {
        resume.photoUrl = undefined;
      } else {
        const photoUrl = await loadLearnerPhotoUrl(row.learner_id);
        if (photoUrl) resume.photoUrl = photoUrl;
      }
    }
    const shareValid = verification.result === "Valid Proof";
    return {
      status: "valid",
      verified: shareValid && ledgerVerified,
      verifiedAt,
      competencyId: row.competency_id,
      selectedFields: row.selected_fields,
      selectionMode: row.selection_mode,
      resume,
      webView: {
        disclosedPayload: token === "owner" ? payload : {
          ...payload,
          issuerSignatureStatus: ledgerInfo.signatureStatus ?? "unknown",
        },
        proofType: row.proof_type || "SignedSelectiveDisclosure",
        verificationMethod: row.verification_method,
        createdAt: row.created_at,
        expiresAt: row.expires_at,
        payloadHash: row.payload_hash,
      },
      walletExport,
      ledgerStatus: ledgerInfo.ledgerStatus,
      ledgerDetail: ledgerInfo.ledgerDetail,
      ledger: token === "owner" ? ledgerInfo.ledger : null,
    };
  }
}

async function loadPublicShare(token: string): Promise<PresentationRow> {
  const row = await loadPresentationByToken(token);
  if (directRecipientId(row.disclosed_payload) || isAllRecruiterShare(row.disclosed_payload)) {
    throw new AppError("Presentation not found", 404);
  }
  return row;
}

async function recruiterPayload(
  row: PresentationRow,
  asOf: string,
): Promise<Record<string, unknown>> {
  const prefs = await disclosurePreferencesStore().get(row.learner_id);
  const payload = await verifySharedPrivateResults(row, { bearerLink: true });
  return redactExactValues(payload, prefs, asOf, { omitRecruiterMetrics: true });
}

function withoutDisclosureMeta(payload: Record<string, unknown>): string {
  const { exactValueDisclosure: _meta, ...rest } = payload;
  return JSON.stringify(rest);
}

async function loadPresentationByShareId(userId: string, shareId: string): Promise<PresentationRow> {
  const row = await safeFetchSingle("selective_disclosure_presentations", () =>
    db()
      .from("selective_disclosure_presentations")
      .select("*")
      .eq("id", shareId)
      .eq("learner_id", userId)
      .maybeSingle(),
  );

  if (!row) throw new AppError("Presentation not found", 404);

  return mapPresentationRow(row);
}

export const walletService = new WalletService();
