import { fetchLearnerCommitMetrics } from "./github-sync.service";
import { buildSelectiveDisclosureProof, hashDisclosurePayload } from "./proof.service";
import { hasValidSharedPayloadSignature } from "./shared-zkp-verification";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  assertEvidenceModesAllowed,
  assessEvidenceShareAvailability,
  resolveShareFieldsForModes,
  sanitizeEvidenceModesForRecord,
  summarizeGithubDetails,
  summarizePeerDetails,
  type EvidenceModes,
} from "./share-evidence-summary";
import type { WalletCompetencyRecordView } from "../types/wallet.types";
import { lmsEvidenceMatchesSkill, matchesCompetency } from "../utils/moodle-evidence-matching";
import { assertNoPrivateWitnessLeak } from "./share-zkp.service";
import { redactExactValues, recruiterShareExactPreferences } from "../utils/exact-value-redaction";
import { DEFAULT_DISCLOSURE_PREFERENCES } from "./disclosure-preferences.service";
import { buildAttemptHistoryItem, buildDisclosedPayload, fetchWalletGithubRepositories } from "./wallet.service";
import { AppError } from "../utils/AppError";
import { buildRecruiterEvidenceDetails, recruiterEvidenceForPresentation } from "./recruiter-evidence-details";

function emptyPackage(): WalletCompetencyRecordView["evidencePackage"] {
  return {
    competency: { id: "c1", name: "Typescript", domain: "General", description: "" },
    learner: { id: "u1", did: null, identityReference: null },
    github: { repos: [], activities: [], evidenceRecords: [], reviews: [] },
    lms: { evidence: [], courses: [], assignments: [], grades: [], importedEvidence: [] },
    practicalTask: { latestAttempt: null, attemptHistory: [] },
    peerReviews: [],
    teacherFeedback: [],
    externalEvidence: [],
    institutionReview: { status: null, feedback: null, reviewedAt: null },
    credentialMetadata: [],
    evidenceTimestamps: {
      github: [],
      lms: [],
      practicalTask: [],
      peerReviews: [],
      teacherFeedback: [],
      externalEvidence: [],
    },
    sourceBadges: [],
    evidenceCount: 0,
    status: {
      taskStatus: null,
      reviewStatus: "Pending Review",
      verificationStatus: "Unverified",
      walletStatus: "Evidence Collected",
    },
    metadata: {
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      evidenceCount: 0,
      sourceMetadata: [],
      evidenceHashes: [],
    },
  };
}

function recordFor(
  name: string,
  packageOverrides: Partial<WalletCompetencyRecordView["evidencePackage"]>,
): WalletCompetencyRecordView {
  const evidencePackage = { ...emptyPackage(), ...packageOverrides };
  return {
    id: "w1",
    learnerId: "u1",
    competencyId: "c1",
    competencyName: name,
    domain: "General",
    description: "",
    learnerDid: null,
    learnerIdentityReference: null,
    status: "In Wallet",
    practicalTaskStatus: null,
    taskResult: null,
    verificationStatus: "Credential Issued",
    walletRecordStatus: "In Wallet",
    evidenceCount: 0,
    sourceBadges: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    evidencePackage,
  } as WalletCompetencyRecordView;
}

describe("resolveShareFieldsForModes", () => {
  const base = ["learner_name", "competency_name", "timestamps"];

  it("adds github_evidence when mode is details even if not selected", () => {
    const modes: EvidenceModes = {
      practical_task_result: "private",
      github_evidence: "details",
      lms_evidence: "omit",
      peer_reviews: "omit",
    };
    assert.deepEqual(resolveShareFieldsForModes(base, modes), [
      ...base,
      "github_evidence",
    ]);
  });

  it("never includes private or omit evidence fields", () => {
    const modes: EvidenceModes = {
      practical_task_result: "private",
      github_evidence: "omit",
      lms_evidence: "private",
      peer_reviews: "omit",
    };
    assert.deepEqual(resolveShareFieldsForModes([...base, "github_evidence", "lms_evidence"], modes), base);
  });
});

describe("evidence share availability", () => {
  it("snapshots only released grades and completed contextual reviews with separate feedback consent", () => {
    const pkg = emptyPackage();
    const gradedAt = "2026-11-20T12:00:00Z";
    const assignment = {
      moodle_assignment_id: 1, moodle_course_id: 3, name: "Assignment fixture",
      submission_status: "Graded", grade: 0, grade_max: 100, grade_released: true,
      graded_at: gradedAt, synced_at: gradedAt, feedback: "Feedback fixture",
    };
    const imported = {
      learner_user_id: "u1", skill_id: "c1", context_status: "Context Verified",
      contributor_verification: "Contributor Verified", status: "completed", source: "GitHub",
      imported: true, reviewer_name: "Fixture reviewer", project_name: "Fixture project",
      reviewed_at: gradedAt, comment: "Contact fixture@example.test or /review/request/test-invitation-token", rating: 5,
      recommendation: "Support",
    };
    const record = recordFor("Java", {
      lms: {
        ...pkg.lms,
        courses: [{ moodle_course_id: 3, fullname: "Course fixture" }],
        assignments: [assignment, { ...assignment, moodle_assignment_id: 2, grade_released: false }, {
          ...assignment, moodle_assignment_id: 3, submission_status: "Pending",
        }],
        grades: [
          { moodle_course_id: 3, item_type: "quiz", item_name: "Quiz fixture", grade: 5, grade_max: 10,
            raw: { itemtype: "mod", itemmodule: "quiz", gradedategraded: 1795176000 } },
          { moodle_course_id: 3, item_type: "quiz", item_name: "Hidden quiz", grade: 5, grade_max: 10,
            raw: { itemtype: "mod", itemmodule: "quiz", gradehidden: true, gradedategraded: 1795176000 } },
        ],
      },
      teacherFeedback: [{
        moodle_assignment_id: 1, grader_id: 7, feedback_source: "mod_assign_get_grades",
        reviewed_at: gradedAt, feedback_text: "Feedback fixture",
      }],
      peerReviews: [imported, { ...imported, status: "draft", comment: "" }, { ...imported, learner_user_id: "other" }],
    });
    const modes = sanitizeEvidenceModesForRecord({ lms_evidence: "details", peer_reviews: "details" }, record);
    const details = buildRecruiterEvidenceDetails(record, modes, true);
    assert.deepEqual(details.moodle?.map((row) => [row.activity, row.obtainedMarks, row.feedback]), [
      ["Assignment fixture", 0, "Feedback fixture"], ["Quiz fixture", 5, undefined],
    ]);
    assert.equal(details.reviews?.length, 2);
    assert.equal(details.reviews?.[0]?.source, "Moodle Teacher");
    assert.equal(details.reviews?.[1]?.rating, null);
    assert.equal(details.reviews?.[1]?.recommendation, "");
    assert.doesNotMatch(JSON.stringify(details), /fixture@example|test-invitation-token|grader_id/);
    const payload = { recruiterEvidenceDetails: details, evidenceModes: modes };
    assert.equal(recruiterEvidenceForPresentation(payload, "different-skill", ["lms_evidence"]), null);
    assert.equal(recruiterEvidenceForPresentation(payload, "c1", ["lms_evidence"])?.moodle[0]?.feedback, undefined);
    assert.deepEqual(recruiterEvidenceForPresentation(payload, "c1", ["lms_evidence"])?.reviews, []);
    assert.equal(redactExactValues(payload, DEFAULT_DISCLOSURE_PREFERENCES, gradedAt).recruiterEvidenceDetails, undefined);
    const gradesOnly = buildRecruiterEvidenceDetails(record, { ...modes, peer_reviews: "omit" }, false);
    assert.equal(gradesOnly.reviews, undefined);
    assert.equal(gradesOnly.moodle?.[0]?.feedback, undefined);
  });

  it("allows sharing the count of linked Moodle feedback without exposing its text", () => {
    const record = recordFor("Java", { teacherFeedback: [{ id: "feedback-1", feedback_text: "Private feedback" }] });
    const availability = assessEvidenceShareAvailability(record).peer_reviews;
    assert.equal(availability.present, true);
    assert.equal(availability.privateAllowed, false);
    assert.deepEqual(summarizePeerDetails(record), {
      reviewCount: 1, feedbackShared: false, summary: "Peer reviews on file",
    });
  });

  it("includes eligible SIJIL peer reviews in the recruiter snapshot", () => {
    const gradedAt = "2026-11-20T12:00:00Z";
    const sijil = {
      learner_user_id: "u1", skill_id: "c1", context_status: "Context Verified",
      contributor_verification: "Contributor Verified", status: "completed", source: "SIJIL",
      origin: "SIJIL", imported: false, reviewer_name: "Sam Mentor", project_name: "Java Capstone",
      reviewed_at: gradedAt, comment: "Clear ownership of the module.", rating: 5,
      recommendation: "support",
    };
    const draft = { ...sijil, status: "draft", reviewer_name: "Draft Peer", comment: "" };
    const record = recordFor("Java", { peerReviews: [sijil, draft] });
    const modes = sanitizeEvidenceModesForRecord({ peer_reviews: "details" }, record);
    const details = buildRecruiterEvidenceDetails(record, modes, true);
    assert.equal(details.reviews?.length, 1);
    assert.equal(details.reviews?.[0]?.source, "SIJIL Peer Review");
    assert.equal(details.reviews?.[0]?.reviewer, "Sam Mentor");
    assert.equal(details.reviews?.[0]?.feedback, "Clear ownership of the module.");
    assert.equal(details.reviews?.[0]?.rating, 5);
    assert.equal(details.reviews?.[0]?.status, "Completed");
  });

  it("shares Qasim-style GitHub + two Moodle reviews including stale lastAttempt.submission=new", () => {
    const gradedAt = "2026-11-05T21:45:06.000Z";
    const gradedAt2 = "2026-11-24T15:42:59.000Z";
    const pendingAt = "2026-12-01T17:46:13.552Z";
    const pending = {
      id: "4186006a-41ed-40d4-95d0-5426fac3535f",
      learner_user_id: "u1", skill_id: "c1", context_status: "Context Pending",
      contributor_verification: "Contributor Pending Verification", status: "pending", source: "GitHub",
      origin: "SIJIL", imported: false, reviewer_name: "aaizaislammm", reviewer_role: "Project Collaborator",
      project_name: "Course-Registration-System",
      reviewed_at: pendingAt, comment: "Good", rating: "4", recommendation: "support",
    };
    const record = recordFor("Java", {
      lms: {
        ...emptyPackage().lms,
        courses: [{ moodle_course_id: 2, fullname: "Java", moodle_site_url: "https://sijil-lms.duckdns.org" }],
        assignments: [{
          moodle_assignment_id: 1, moodle_course_id: 2, moodle_site_url: "https://sijil-lms.duckdns.org",
          name: "Java Programming Fundamentals",
          submission_status: "Graded", grade: 85, grade_max: 100, grade_released: true,
          graded_at: gradedAt, synced_at: gradedAt, feedback: "Good Understanding", raw: {},
        }, {
          moodle_assignment_id: 2, moodle_course_id: 2, moodle_site_url: "https://sijil-lms.duckdns.org",
          name: "Java Programming Assignment: Smart ATM Banking System",
          submission_status: "Graded", grade: 96, grade_max: 100, grade_released: true,
          graded_at: gradedAt2, synced_at: gradedAt2,
          feedback: "Excellent work! You have successfully implemented all the required functionalities of the Smart ATM Banking System.",
          raw: { lastAttempt: { submission: { status: "new" }, graded: true, gradingstatus: "graded" } },
        }],
        grades: [],
      },
      teacherFeedback: [{
        moodle_assignment_id: 1, grader_id: null, feedback_text: "Good Understanding",
        reviewed_at: gradedAt, feedback_source: "mod_assign_get_submission_status.lastattempt.feedbackplugins",
      }, {
        moodle_assignment_id: 2, grader_id: null,
        feedback_text: "Excellent work! You have successfully implemented all the required functionalities of the Smart ATM Banking System.",
        reviewed_at: gradedAt2, feedback_source: "mod_assign_get_submission_status.lastattempt.feedbackplugins",
      }],
      github: { repos: [], activities: [], evidenceRecords: [], reviews: [pending] },
      peerReviews: [pending],
    });
    const modes = sanitizeEvidenceModesForRecord({ lms_evidence: "details", peer_reviews: "details" }, record);
    const details = buildRecruiterEvidenceDetails(record, modes, true, {
      includeCount: true, includeFeedback: true, includeReviewerIdentity: true,
    });
    assert.equal(details.reviews?.length, 3);
    assert.deepEqual(details.reviews?.map((row) => row.source), [
      "Moodle Teacher", "Moodle Teacher", "GitHub Contributor",
    ]);
    assert.equal(details.reviews?.[0]?.feedback, "Good Understanding");
    assert.match(details.reviews?.[1]?.feedback ?? "", /Smart ATM Banking System/);
    assert.equal(details.reviews?.[2]?.reviewer, "aaizaislammm");
    assert.equal(details.reviews?.[2]?.role, "Project Collaborator");
    assert.equal(details.reviews?.[2]?.feedback, "Good");
    assert.equal(details.reviews?.[2]?.rating, 4);

    const summaryOnly = buildRecruiterEvidenceDetails(record, modes, true, {
      includeCount: true, includeFeedback: false, includeReviewerIdentity: false,
    });
    assert.equal(summaryOnly.reviews, undefined);
  });

  it("can share peer review feedback without reviewer identity", () => {
    const gradedAt = "2026-11-20T12:00:00Z";
    const sijil = {
      learner_user_id: "u1", skill_id: "c1", context_status: "Context Verified",
      contributor_verification: "Contributor Verified", status: "completed", source: "SIJIL",
      origin: "SIJIL", imported: false, reviewer_name: "Sam Mentor", project_name: "Java Capstone",
      reviewed_at: gradedAt, comment: "Clear ownership of the module.", rating: 4,
      recommendation: "support",
    };
    const record = recordFor("Java", { peerReviews: [sijil] });
    const modes = sanitizeEvidenceModesForRecord({ peer_reviews: "details" }, record);
    const details = buildRecruiterEvidenceDetails(record, modes, true, {
      includeCount: true, includeFeedback: true, includeReviewerIdentity: false,
    });
    assert.equal(details.reviews?.length, 1);
    assert.equal(details.reviews?.[0]?.reviewer, "");
    assert.equal(details.reviews?.[0]?.feedback, "Clear ownership of the module.");
    assert.equal(details.reviews?.[0]?.rating, 4);
  });

  it("keeps summary-only peer shares without review rows when feedback is not consented", () => {
    const gradedAt = "2026-11-20T12:00:00Z";
    const sijil = {
      learner_user_id: "u1", skill_id: "c1", context_status: "Context Verified",
      contributor_verification: "Contributor Verified", status: "completed", source: "SIJIL",
      origin: "SIJIL", imported: false, reviewer_name: "Sam Mentor", project_name: "Java Capstone",
      reviewed_at: gradedAt, comment: "Clear ownership of the module.", rating: 5,
      recommendation: "support",
    };
    const record = recordFor("Java", { peerReviews: [sijil] });
    const modes = sanitizeEvidenceModesForRecord({ peer_reviews: "details" }, record);
    const details = buildRecruiterEvidenceDetails(record, modes, true, {
      includeCount: true, includeFeedback: false, includeReviewerIdentity: false,
    });
    assert.equal(details.reviews, undefined);
    assert.equal(recruiterEvidenceForPresentation({
      recruiterEvidenceDetails: details,
      evidenceModes: modes,
    }, "c1", ["peer_reviews"])?.reviews.length ?? 0, 0);
  });

  it("marks Typescript without Moodle/Peer as absent", () => {
    const typescript = recordFor("Typescript", {
      github: {
        repos: [{ full_name: "org/ts", repo_name: "ts" }],
        activities: [],
        evidenceRecords: [],
        reviews: [],
      },
      practicalTask: {
        latestAttempt: {
          attemptId: "a1",
          title: "TS task",
          status: "Passed",
          submittedAt: "2026-11-01T00:00:00Z",
          scorePercent: 90,
          correctCount: 9,
          totalQuestions: 10,
          passed: true,
        },
        attemptHistory: [],
      },
    });
    const avail = assessEvidenceShareAvailability(typescript);
    assert.equal(avail.lms_evidence.present, false);
    assert.equal(avail.peer_reviews.present, false);
    assert.equal(avail.github_evidence.present, true);
    assert.equal(avail.practical_task_result.present, true);
    assert.equal(avail.practical_task_result.privateAllowed, true);
  });

  it("marks Java with Moodle assignments as present and private-capable", () => {
    const java = recordFor("Java", {
      lms: {
        evidence: [],
        courses: [{ fullname: "Java" }],
        assignments: [{ name: "Smart ATM", submission_status: "Graded" }],
        grades: [],
        importedEvidence: [],
      },
    });
    const avail = assessEvidenceShareAvailability(java);
    assert.equal(avail.lms_evidence.present, true);
    assert.equal(avail.lms_evidence.privateAllowed, true);
  });

  it("forces omit for missing evidence and rejects cross-skill share attempts", () => {
    const typescript = recordFor("Typescript", {
      github: {
        repos: [{ full_name: "org/ts", repo_name: "ts" }],
        activities: [],
        evidenceRecords: [],
        reviews: [],
      },
    });
    const sanitized = sanitizeEvidenceModesForRecord({
      practical_task_result: "private",
      github_evidence: "private",
      lms_evidence: "private",
      peer_reviews: "private",
    }, typescript);
    assert.equal(sanitized.lms_evidence, "omit");
    assert.equal(sanitized.peer_reviews, "omit");
    assert.equal(sanitized.github_evidence, "private");
    assert.equal(sanitized.practical_task_result, "omit");

    assert.throws(
      () => assertEvidenceModesAllowed({ lms_evidence: "private" }, typescript),
      (err: unknown) => err instanceof AppError && err.statusCode === 400,
    );
  });

  it("disables private when Moodle courses exist without assignments", () => {
    const record = recordFor("Java", {
      lms: {
        evidence: [],
        courses: [{ fullname: "Java" }],
        assignments: [],
        grades: [],
        importedEvidence: [],
      },
    });
    const avail = assessEvidenceShareAvailability(record);
    assert.equal(avail.lms_evidence.present, true);
    assert.equal(avail.lms_evidence.privateAllowed, false);
    const sanitized = sanitizeEvidenceModesForRecord({ lms_evidence: "private" }, record);
    assert.equal(sanitized.lms_evidence, "details");
  });
});

describe("summarizeGithubDetails", () => {
  it("includes safe repo identities without commit counts", () => {
    const record = {
      evidencePackage: {
        github: {
          repos: [
            {
              full_name: "org/demo",
              repo_name: "demo",
              primary_language: "TypeScript",
              commit_count: 99,
              github_url: "https://github.com/org/demo",
            },
          ],
          activities: [],
        },
      },
    } as unknown as WalletCompetencyRecordView;
    const summary = summarizeGithubDetails(record);
    assert.ok(summary);
    assert.equal(summary.repositoryCount, 1);
    assert.equal(summary.activityCount, 1);
    const repos = summary.repos as Array<Record<string, unknown>>;
    assert.equal(repos[0]?.full_name, "org/demo");
    assert.equal("commit_count" in repos[0]!, false);
    assert.equal(JSON.stringify(summary).includes("99"), false);
  });
});

it("refuses a conflicting Moodle skill link and avoids partial skill names", () => {
  assert.equal(lmsEvidenceMatchesSkill({ linked_skill_id: "python-id", course_name: "TypeScript" }, "typescript-id", "TypeScript"), false);
  assert.equal(matchesCompetency("JavaScript Fundamentals", "Java"), false);
  assert.equal(matchesCompetency("Introduction to Python", "Python"), true);
});

it("shares the credential issue date without exposing evidence timestamps or omitted categories", () => {
  const pkg = emptyPackage();
  const record = recordFor("TypeScript", {
    evidenceTimestamps: { ...pkg.evidenceTimestamps, github: ["2026-11-01T00:00:00Z"] },
    github: { ...pkg.github, repos: [{ full_name: "example/private-repo" }] },
  });
  const issuedAt = "2026-11-24T08:00:00Z";
  const payload = buildDisclosedPayload(record, ["competency_name", "timestamps"], undefined, [], issuedAt);
  assert.deepEqual(payload.timestamps, { credentialIssuedAt: issuedAt });
  assert.equal("evidence" in payload, false);
  assert.equal(JSON.stringify(payload).includes("private-repo"), false);
});

it("snapshots only scoped authored metrics and stored marks, and redacts them at read time", () => {
  const pkg = emptyPackage();
  const latest = buildAttemptHistoryItem({ id: "latest", title: "Assessment", status: "completed", percentage: 85, correct_count: 17, total_questions: 20 });
  assert.ok(latest);
  const repo = { full_name: "owner/python", commit_count: 99, learner_commit_count: 12, learner_last_commit_at: "2026-11-22T09:00:00Z" };
  const commit = { activity_type: "commit", repo_name: "owner/python", commit_hash: "one", occurred_at: "2026-11-22T09:00:00Z" };
  const record = recordFor("Python", {
    github: { ...pkg.github, repos: [repo], activities: [commit, commit, { ...commit, repo_name: "owner/typescript", commit_hash: "two" }] },
    practicalTask: { latestAttempt: latest, attemptHistory: [latest, { ...latest, attemptId: "previous" }] },
  });
  const prefs = { ...DEFAULT_DISCLOSURE_PREFERENCES, shareExactAssessmentMarks: true, shareExactGithubCommitCount: true };
  const snapshot = buildDisclosedPayload(record, ["github_evidence", "practical_task_result"], undefined, [], null, prefs);
  assert.deepEqual(snapshot.evidence, {
    github: { repositoryCount: 1, activityCount: 1, activityRecordsShared: false, summary: "1 linked repository",
      repos: [{ full_name: "owner/python", repo_name: null, primary_language: null, github_url: null,
        recruiterMetrics: { syncedCommitCount: 12, lastCommitAt: repo.learner_last_commit_at } }] },
    practicalTask: { status: "Completed", submittedAt: null, attemptCount: 2,
      recruiterMetrics: { assessmentScorePercent: 85, correctCount: 17, totalQuestions: 20 } },
  });
  assert.doesNotThrow(() => assertNoPrivateWitnessLeak(snapshot));
  const identity = { learnerId: "learner", competencyId: record.competencyId, learnerDid: null, createdAt: "2026-11-23T13:00:00Z", expiresAt: null };
  const payloadHash = hashDisclosurePayload(snapshot);
  const proof = buildSelectiveDisclosureProof({ ...identity, payloadHash });
  const stored = {
    learner_id: identity.learnerId, competency_id: identity.competencyId, created_at: "2026-11-23T13:00:00+00:00",
    proof_value: proof.proofValue, verification_method: proof.verificationMethod, payload_hash: payloadHash,
    expires_at: null, disclosed_payload: JSON.parse(JSON.stringify(snapshot)),
  };
  assert.equal(hasValidSharedPayloadSignature(stored), true);
  assert.equal(hasValidSharedPayloadSignature({ ...stored, disclosed_payload: { ...snapshot, evidence: {} } }), false);
  assert.deepEqual(redactExactValues(stored.disclosed_payload, prefs, "now"), snapshot);
  const olderShare = buildDisclosedPayload(record, ["github_evidence", "practical_task_result"]);
  const reenabled = JSON.stringify(redactExactValues(olderShare, prefs, "now"));
  assert.equal(reenabled.includes("syncedCommitCount"), false);
  assert.equal(reenabled.includes("assessmentScorePercent"), false);
  assert.deepEqual(redactExactValues(snapshot, prefs, "now"), snapshot);
  const withheld = JSON.stringify(redactExactValues(snapshot, DEFAULT_DISCLOSURE_PREFERENCES, "now"));
  for (const key of ["correctCount", "totalQuestions", "assessmentScorePercent", "syncedCommitCount", "lastCommitAt"]) {
    assert.equal(withheld.includes(key), false);
  }
  assert.equal(JSON.stringify(redactExactValues(snapshot, prefs, "now", { omitRecruiterMetrics: true })).includes("recruiterMetrics"), false);
});

it("shares scoped Moodle and peer summaries only when available and selected", () => {
  const pkg = emptyPackage();
  const fields = ["lms_evidence", "peer_reviews"] as const;
  const empty = recordFor("TypeScript", {});
  const python = recordFor("Python", {
    lms: { ...pkg.lms, courses: [{ fullname: "Python Fundamentals" }], assignments: [{ id: "assignment", grade: 82 }] },
    peerReviews: [{ id: "review", review_text: "private feedback" }],
  });
  assert.equal("evidence" in buildDisclosedPayload(empty, [...fields]), false);
  assert.deepEqual(buildDisclosedPayload(python, ["lms_evidence"]).evidence, {
    lms: { courseCount: 1, assignmentCount: 1, gradesShared: false, summary: "Moodle learning overview" },
  });
  assert.deepEqual(buildDisclosedPayload(python, ["peer_reviews"]).evidence, {
    peerReviews: { reviewCount: 1, feedbackShared: false, summary: "Peer reviews on file" },
  });
});

it("uses confirmed per-share evidence choices independently of legacy defaults", () => {
  const evidenceModes = { github_evidence: "details", practical_task_result: "omit" };
  const consent = { evidenceModes, recruiterEvidenceConsent: "selected-details-v1" };
  const payload = {
    ...consent,
    evidence: {
      github: { repos: [{ recruiterMetrics: { syncedCommitCount: 3, lastCommitAt: "2026-11-22T09:00:00Z" } }] },
      practicalTask: { recruiterMetrics: { assessmentScorePercent: 75 } },
    },
  };
  const recruiter = JSON.stringify(redactExactValues(payload, recruiterShareExactPreferences(consent), "now"));
  assert.match(recruiter, /"syncedCommitCount":3/);
  assert.doesNotMatch(recruiter, /assessmentScorePercent|recruiterEvidenceConsent/);
  const assessment = recruiterShareExactPreferences({ evidenceModes: { practical_task_result: "details", github_evidence: "omit" } });
  assert.match(JSON.stringify(redactExactValues(payload, assessment, "now")), /"assessmentScorePercent":75/);
  const bearer = redactExactValues(payload, DEFAULT_DISCLOSURE_PREFERENCES, "now", { omitRecruiterMetrics: true });
  assert.doesNotMatch(JSON.stringify(bearer), /recruiterMetrics|recruiterEvidenceConsent/);
});

it("keeps linked GitHub repositories shareable on a schema without authored metrics", async () => {
  const repo = { id: "repo-id", linked_skill_id: "typescript", full_name: "owner/typescript", commit_count: 99 };
  const queries: string[] = [];
  const result = await fetchWalletGithubRepositories(async (columns) => {
    queries.push(columns);
    return columns.includes("learner_commit_count")
      ? { data: null, error: { code: "42703" } }
      : { data: [repo], error: null };
  });
  assert.equal(queries.length, 2);
  assert.deepEqual(result.data, [repo]);

  const pkg = emptyPackage();
  const record = recordFor("TypeScript", { github: { ...pkg.github, repos: result.data as typeof pkg.github.repos } });
  assert.equal(assessEvidenceShareAvailability(record).github_evidence.present, true);
  const details = summarizeGithubDetails(record, true);
  assert.deepEqual((details?.repos as Array<Record<string, unknown>>)[0]?.recruiterMetrics,
    { syncedCommitCount: null, lastCommitAt: null });
});

it("never treats a GitHub repository permission error as an older schema", async () => {
  const denied = { data: null, error: { code: "42501", message: "permission denied" } };
  let queries = 0;
  assert.equal(await fetchWalletGithubRepositories(async () => { queries++; return denied; }), denied);
  assert.equal(queries, 1);
});

it("uses author-filtered GitHub data in the new share when the repo has no cached metrics", async () => {
  const date = "2026-11-22T09:00:00Z";
  const metrics = await fetchLearnerCommitMetrics("owner/typescript", "learner", {}, async (input) => {
    const url = new URL(String(input));
    assert.equal(url.pathname, "/repos/owner/typescript/commits");
    assert.equal(url.searchParams.get("author"), "learner");
    assert.equal(url.searchParams.get("per_page"), "1");
    return Response.json([{ commit: { author: { date } } }], {
      headers: { link: '<https://api.github.com/repositories/42/commits?page=6>; rel="last"' },
    });
  });
  const pkg = emptyPackage();
  const record = recordFor("TypeScript", {
    github: { ...pkg.github, repos: [{ full_name: "owner/typescript", commit_count: 99, ...metrics }] },
  });
  const modes = { github_evidence: "details" };
  const exact = recruiterShareExactPreferences({ evidenceModes: modes });
  const payload = buildDisclosedPayload(record, ["github_evidence"], undefined, [], null, exact);
  const recruiter = JSON.stringify(redactExactValues(payload, exact, "now"));
  assert.match(recruiter, /"syncedCommitCount":6/);
  assert.ok(recruiter.includes(date));
  assert.doesNotMatch(recruiter, /commit_count|99/);
});

it("keeps unavailable metrics distinct from a verified zero authored commits", async () => {
  const unavailable = await fetchLearnerCommitMetrics("owner/repo", "learner", {}, async () => new Response(null, { status: 403 }));
  assert.deepEqual(unavailable, { learner_commit_count: null, learner_last_commit_at: null });
  const zero = await fetchLearnerCommitMetrics("owner/repo", "learner", {}, async () => Response.json([]));
  assert.deepEqual(zero, { learner_commit_count: 0, learner_last_commit_at: null });
});
