import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { enforcePrivateGithubDisclosure, redactExactValues } from "../utils/exact-value-redaction";
import { buildAtsResume, buildEvidenceLedger } from "../utils/public-credential-map";
import { DEFAULT_DISCLOSURE_PREFERENCES } from "./disclosure-preferences.service";
import { disclosurePreferencesPatchSchema } from "../validators/disclosure-preferences.validator";
import {
  runCompetencyAutomation,
  scanLinkedGitHubRepositories,
  type CompetencyAutomationDeps,
} from "./competency-automation.service";
import { processZkpAutomationBatch } from "./zkp-automation-worker.service";
import { githubEvidenceRef } from "./github-zkp-automation.service";
import { ASSESSMENT_POLICY_THRESHOLD, GITHUB_POLICY_THRESHOLD } from "./zkp-policy";
import type { ZkpPolicyStore } from "./zkp-policy-store";

const LEARNER = "123e4567-e89b-42d3-a456-426614174000";
const SKILL = "223e4567-e89b-42d3-a456-426614174000";

function payload(): Record<string, unknown> {
  return {
    competency: { competencyId: SKILL, name: "TypeScript" },
    evidence: {
      github: {
        repos: [{ full_name: "octo/demo", primary_language: "TypeScript", commit_count: 83 }],
        activities: [
          { activity_type: "commit", commit_hash: "abc", repo_name: "octo/demo" },
          { activity_type: "pull_request", activity_title: "Add parser" },
        ],
      },
      lms: { assignments: [{ assignment_name: "Quiz", course_name: "TS", grade: 47, grade_max: 50, grade_formatted: "47/50" }] },
      completeEvidencePackage: {
        practicalTask: { latestAttempt: { title: "Task", scorePercent: 91, status: "Passed", score: 91 } },
      },
    },
  };
}

describe("GitHub exact counts in wallet shares", () => {
  for (const mode of ["details", "private", "omit"]) {
    for (const complete of [false, true]) {
      for (const globalExact of [false, true]) {
        it(`enforces ${mode} with complete package=${complete} and global exact=${globalExact}`, () => {
          const github = {
            repos: [{ commit_count: 83, contributionCount: 83 }],
            activities: [{ activity_type: "commit", commit_hash: "test-sha" }],
          };
          const share = {
            evidenceModes: { github_evidence: mode },
            evidence: complete ? { completeEvidencePackage: { github, practicalTask: { score: 97 } } } : { github },
            privateResults: [{ claimType: "github_activity", threshold: "50" }],
          };
          const stored = enforcePrivateGithubDisclosure(share);
          const read = redactExactValues(share, {
            ...DEFAULT_DISCLOSURE_PREFERENCES, shareExactGithubCommitCount: globalExact, shareExactAssessmentMarks: true,
          }, "test");
          assert.equal(JSON.stringify(stored).includes('"commit_count"'), mode !== "private");
          assert.equal(JSON.stringify(read).includes('"commit_count"'), mode !== "private" && globalExact);
          assert.equal(JSON.stringify(read).includes("test-sha"), mode !== "private" && globalExact);
          if (mode === "private") {
            for (const view of [stored, read]) {
              assert.doesNotMatch(JSON.stringify(view), /contributionCount|test-sha|commit_count/);
              assert.deepEqual(view.privateResults, share.privateResults);
            }
            if (complete) assert.match(JSON.stringify(read), /"score":97/);
          }
        });
      }
    }
  }
});

const FIELDS = ["github_evidence", "lms_evidence", "practical_task_result"];

describe("exact value disclosure", () => {
  it("never returns a private score opening", () => {
    const out = redactExactValues({
      ...payload(),
      opening: "secret-opening",
      evidence: { practicalTask: { scorePercent: 91, blinding: "secret-blinding", status: "Passed" } },
    }, { ...DEFAULT_DISCLOSURE_PREFERENCES, shareExactAssessmentMarks: true }, "t");
    assert.equal(JSON.stringify(out).includes("secret-opening"), false);
    assert.equal(JSON.stringify(out).includes("secret-blinding"), false);
    assert.equal(JSON.stringify(out).includes("blinding"), false);
  });

  it("defaults both permissions to OFF", () => {
    assert.equal(DEFAULT_DISCLOSURE_PREFERENCES.shareExactAssessmentMarks, false);
    assert.equal(DEFAULT_DISCLOSURE_PREFERENCES.shareExactGithubCommitCount, false);
  });

  it("withholds marks, grades, commit counts and commit rows when OFF", () => {
    const out = redactExactValues({ ...payload(), scoreThresholdSignals: { latestVsReference: "above" } }, DEFAULT_DISCLOSURE_PREFERENCES, "2026-10-31T00:00:00.000Z");
    const text = JSON.stringify(out);
    for (const leak of ["83", "91", "47", "grade", "scorePercent", "commit_count", "abc"]) {
      assert.equal(text.includes(leak), false, `leaked ${leak}`);
    }
    assert.match(text, /Add parser/);
    assert.equal("exactValueDisclosure" in out, false);
    const ledger = JSON.stringify(buildEvidenceLedger(out, SKILL, FIELDS));
    assert.equal(ledger.includes("91%"), false);
    assert.equal(ledger.includes("83 commits"), false);
    assert.equal(/Grade \d/.test(ledger), false);
    assert.doesNotMatch(ledger, /threshold/i);
    assert.equal("scoreThresholdSignals" in out, false);
    const resume = JSON.stringify(buildAtsResume(out, "tok", SKILL, FIELDS));
    assert.equal(resume.includes("83 commits"), false);
  });

  it("discloses only the permitted category when ON", () => {
    const marksOnly = redactExactValues(payload(), { ...DEFAULT_DISCLOSURE_PREFERENCES, shareExactAssessmentMarks: true }, "t");
    const marksText = JSON.stringify(marksOnly);
    assert.match(marksText, /"scorePercent":91/);
    assert.match(marksText, /"grade":47/);
    assert.equal(marksText.includes("commit_count"), false);
    assert.equal("exactValueDisclosure" in marksOnly, false);

    const both = redactExactValues(payload(), {
      shareExactAssessmentMarks: true,
      shareExactGithubCommitCount: true,
      updatedAt: null,
    }, "t");
    assert.match(JSON.stringify(both), /"commit_count":83/);
    assert.match(JSON.stringify(buildAtsResume(both, "tok", SKILL, FIELDS)), /83 commits/);
    assert.equal("exactValueDisclosure" in both, false);
  });

  it("ignores a client-forged disclosure marker", () => {
    const forged = { ...payload(), exactValueDisclosure: { assessmentMarks: "disclosed" } };
    const out = redactExactValues(forged, DEFAULT_DISCLOSURE_PREFERENCES, "t");
    assert.equal("exactValueDisclosure" in out, false);
    assert.equal(JSON.stringify(out).includes("83"), false);
  });

  it("accepts only the two boolean permissions from learners", () => {
    assert.equal(disclosurePreferencesPatchSchema.safeParse({ shareExactAssessmentMarks: true }).success, true);
    for (const body of [
      {},
      { shareExactAssessmentMarks: "yes" },
      { shareExactAssessmentMarks: true, threshold: 10 },
      { shareExactGithubCommitCount: true, commitCount: 500 },
      { shareExactGithubCommitCount: true, outcome: "MEETS_THRESHOLD" },
      { shareExactAssessmentMarks: true, scorePercent: 100 },
    ]) {
      assert.equal(disclosurePreferencesPatchSchema.safeParse(body).success, false, JSON.stringify(body));
    }
  });

  it("keeps the backend policy thresholds fixed", () => {
    assert.equal(ASSESSMENT_POLICY_THRESHOLD, 60);
    assert.equal(GITHUB_POLICY_THRESHOLD, 70);
  });
});

function deps(overrides: Partial<CompetencyAutomationDeps> = {}) {
  const calls = { evaluated: [] as string[], linkedQueries: [] as Array<string | undefined> };
  const base: CompetencyAutomationDeps = {
    linkedRepositories: async (_userId, skillId) => {
      calls.linkedQueries.push(skillId);
      return skillId === SKILL ? [{ userId: LEARNER, repo: "octo/demo" }] : [
        { userId: LEARNER, repo: "octo/demo" },
        { userId: LEARNER, repo: "octo/other" },
      ];
    },
    evaluateGitHub: async (_userId, repo) => {
      calls.evaluated.push(repo);
    },
    ...overrides,
  };
  return { deps: base, calls };
}

function store(existingRefs: string[] = []): ZkpPolicyStore {
  return {
    checkAvailability: async () => ({ available: true }),
    getByEvidence: async (_l: string, _t: string, _v: string, ref: string) =>
      (existingRefs.includes(ref) ? ({ evidenceRef: ref } as never) : null),
    listRetryCandidates: async () => [],
    listStaleGitHub: async () => [],
  } as unknown as ZkpPolicyStore;
}

describe("competency automation", () => {
  it("evaluates only repositories linked to the declared competency without an issuance step", async () => {
    const { deps: d, calls } = deps();
    const result = await runCompetencyAutomation(LEARNER, SKILL, d);
    assert.deepEqual(calls.linkedQueries, [SKILL]);
    assert.deepEqual(calls.evaluated, ["octo/demo"]);
    assert.deepEqual(result, { evaluated: 1 });
  });

  it("tolerates repository proof errors", async () => {
    const { deps: d } = deps({
      evaluateGitHub: async () => { throw new Error("github_oauth_expired"); },
    });
    assert.deepEqual(await runCompetencyAutomation(LEARNER, SKILL, d), { evaluated: 0 });
  });

  it("scans linked repositories without an outcome and skips evaluated ones", async () => {
    const { deps: d, calls } = deps();
    const processed = await scanLinkedGitHubRepositories(store([githubEvidenceRef("octo/demo")]), 5, d);
    assert.equal(processed, 1);
    assert.deepEqual(calls.evaluated, ["octo/other"]);
  });

  it("worker tick runs GitHub scan and assessment scan", async () => {
    const order: string[] = [];
    await processZkpAutomationBatch({
      store: store(),
      batchSize: 3,
      handlers: {
        retryGitHub: async () => undefined,
        retryAssessment: async () => undefined,
        scanLinkedGitHub: async () => { order.push("github"); return 1; },
        scanNewAssessments: async () => { order.push("assessment"); return 1; },
      },
    });
    assert.deepEqual(order, ["github", "assessment"]);
  });
});
