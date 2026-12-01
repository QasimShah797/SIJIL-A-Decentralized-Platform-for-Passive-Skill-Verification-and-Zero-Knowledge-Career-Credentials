import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DeclaredSkill } from "@/lib/sijil-data";
import { buildValidationSummary } from "./validation";

const { records, request } = vi.hoisted(() => ({
  records: {} as Record<string, Record<string, unknown>[]>,
  request: vi.fn(),
}));

vi.mock("@/services/api/client", () => ({ apiRequest: request }));
vi.mock("@/lib/db/credentials", () => ({ fetchCredentials: vi.fn() }));
vi.mock("@/lib/db/practical-attempts", () => ({
  attemptTaskLabel: () => "",
  fetchAttempt: async () => null,
  fetchLatestCompletedMcqAttemptResult: async () => null,
  isAttemptSubmitted: () => false,
}));
vi.mock("@/lib/moodle-integration", () => ({
  MOODLE_SITE_URL: "https://moodle.example.test",
  normalizeMoodleSiteUrl: (url: string) => url,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from(table: string) {
      const filters = new Map<string, unknown>();
      const query = {
        select: () => query,
        eq: (field: string, value: unknown) => { filters.set(field, value); return query; },
        is: (field: string, value: unknown) => query.eq(field, value),
        order: () => query,
        limit: () => query,
        then: (resolve: (result: unknown) => void) => resolve({
          data: (records[table] ?? []).filter((row) => [...filters].every(([field, value]) => row[field] === value)),
          error: null,
        }),
      };
      return query;
    },
  },
}));

const learner = "learner-7";
const skill = { id: "skill-java", name: "Java", pipelineStage: "in_wallet" } as DeclaredSkill;
const site = "https://moodle.example.test";
const at = "2026-11-24T15:04:28.384Z";
const context = { user_id: learner, moodle_site_url: site };
const summary = () => buildValidationSummary(learner, skill, { includeAssessmentProgress: true });
const githubReview = {
  learner_user_id: learner, skill_id: skill.id, source: "GitHub", reviewed_at: at, comment: "Written review", rating: null,
  context_status: "Context Verified", contributor_verification: "Contributor Verified", status: "reviewed",
};

beforeEach(() => {
  for (const name of Object.keys(records)) delete records[name];
  request.mockReset().mockResolvedValue({ ready: false, eligible: false, credentialId: null, versionId: "pending-version" });
  records.moodle_assignments = [{ ...context, moodle_assignment_id: 2, name: "Smart ATM",
    submission_status: "Pending", grade_released: false }];
  records.lms_evidence = [{ ...context, id: "moodle-2", linked_skill_id: skill.id, fetched_at: at,
    raw: { assignmentId: 2, feedback: "Reviewer feedback." } }];
  records.moodle_feedback = [{ ...context, moodle_assignment_id: 2, grader_id: 3, synced_at: at,
    feedback_text: "Reviewer feedback.", raw: { source: "mod_assign_get_submission_status.feedback.plugins" } }];
});

describe("competency progress data", () => {
  it("recognizes matching Moodle plugin feedback when Moodle omits the grader ID", async () => {
    Object.assign(records.moodle_feedback[0], {
      grader_id: null, raw: { source: "mod_assign_get_submission_status.lastattempt.feedbackplugins" },
    });
    expect((await summary()).hasEligiblePeerReview).toBe(true);
  });

  it("uses the completed invitation to recognize a received GitHub review with legacy pending metadata", async () => {
    records.moodle_feedback = [];
    records.github_repos = [{ user_id: learner, repo_id: 42, linked_skill_id: skill.id }];
    records.peer_reviews = [{
      ...githubReview, id: "review", project_id: "gh-42", external_reference: "sijil-invite:invite",
      status: "pending", context_status: "Context Pending", contributor_verification: "Contributor Pending Verification",
    }];
    records.peer_review_invites = [{
      id: "invite", completed_review_id: "review", learner_user_id: learner,
      skill_id: skill.id, project_id: "gh-42", status: "completed",
    }];
    request.mockResolvedValue({ credentialId: "signed-credential", anchorStatus: "pending" });
    expect(await summary()).toMatchObject({
      hasEligiblePeerReview: true, credentialId: "signed-credential", anchorStatus: "pending",
    });
    records.peer_review_invites[0].project_id = "gh-43";
    expect(await summary()).toMatchObject({
      hasEligiblePeerReview: false, credentialId: "signed-credential", anchorStatus: "pending",
    });
  });

  it("recognizes current Moodle reviewer feedback independently of grade release", async () => {
    const result = await summary();
    expect(result.hasEligiblePeerReview).toBe(true);
    expect(result.credentialId).toBeNull();
    expect(result.pipelineStage).not.toBe("in_wallet");
  });

  it.each([
    ["wrong learner", "moodle_feedback", { user_id: "another-learner" }],
    ["wrong competency", "lms_evidence", { linked_skill_id: "another-skill" }],
    ["missing grader", "moodle_feedback", { grader_id: null }],
    ["untrusted source", "moodle_feedback", { raw: { source: "unverified" } }],
    ["stale feedback", "lms_evidence", { fetched_at: "2026-12-01T00:00:00.000Z" }],
  ])("keeps the Moodle branch incomplete with %s", async (_label, table, patch) => {
    Object.assign(records[table as string][0], patch);
    expect((await summary()).hasEligiblePeerReview).toBe(false);
  });

  it.each([
    ["Moodle only", true, false, true],
    ["GitHub only", false, true, true],
    ["both sources", true, true, true],
    ["neither source", false, false, false],
  ] as const)("calculates the optional path with %s", async (_label, moodle, github, expected) => {
    if (!moodle) records.moodle_feedback = [];
    records.peer_reviews = github ? [githubReview] : [];
    expect((await summary()).hasEligiblePeerReview).toBe(expected);
  });

  it.each(["pending", "rejected", "stale", "unverified"])("does not complete a %s GitHub review", async (status) => {
    records.moodle_feedback = [];
    records.peer_reviews = [{ ...githubReview, review_status: status }];
    expect((await summary()).hasEligiblePeerReview).toBe(false);
  });

  it("maps historical casing to a competency only through the learner's linked repository", async () => {
    records.moodle_feedback = [];
    records.peer_reviews = [{
      ...githubReview, skill_id: null, skill: " Typescript ", project_id: "gh-42",
    }];
    records.github_repos = [{ user_id: learner, repo_id: 42, linked_skill_id: skill.id }];
    const typescript = { ...skill, name: "TypeScript" };
    const progress = () => buildValidationSummary(learner, typescript, { includeAssessmentProgress: true });
    expect((await progress()).hasEligiblePeerReview).toBe(true);

    records.peer_reviews[0].status = "pending";
    expect((await progress()).hasEligiblePeerReview).toBe(false);
    records.peer_reviews[0].status = "completed";
    records.github_repos[0].repo_id = 43;
    expect((await progress()).hasEligiblePeerReview).toBe(false);
    records.github_repos[0].repo_id = 42;
    records.github_repos[0].user_id = "another-learner";
    expect((await progress()).hasEligiblePeerReview).toBe(false);
  });

  it("keeps credential identity and failed anchor status when a review becomes validated", async () => {
    records.moodle_feedback = [];
    request.mockResolvedValue({ credentialId: "signed-credential", anchorStatus: "failed" });
    records.peer_reviews = [{ ...githubReview, context_status: "Context Pending" }];
    expect(await summary()).toMatchObject({
      hasEligiblePeerReview: false, credentialId: "signed-credential", anchorStatus: "failed",
    });
    records.peer_reviews[0].context_status = "Context Verified";
    expect(await summary()).toMatchObject({
      hasEligiblePeerReview: true, credentialId: "signed-credential", anchorStatus: "failed",
    });
  });

  it.each([
    { learner_user_id: "another-learner" },
    { user_id: "another-learner" },
    { skill_id: "another-skill" },
    { contributor_verification: "Contributor Pending" },
    { context_status: "Context Pending" },
    { verification_status: "unverified" },
    { status: "pending" },
    { source: "Other" },
    { reviewed_at: "" },
  ])("rejects a GitHub review with invalid context %j", async (patch) => {
    records.moodle_feedback = [];
    records.peer_reviews = [{ ...githubReview, ...patch }];
    expect((await summary()).hasEligiblePeerReview).toBe(false);
  });
});
