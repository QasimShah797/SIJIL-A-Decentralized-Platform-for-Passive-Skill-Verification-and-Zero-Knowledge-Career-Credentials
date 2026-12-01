import { describe, expect, it } from "vitest";
import {
  buildCompareSections,
  competencySupportCell,
  pruneUndisclosedRows,
  sharedCompetenciesForCompare,
  type CompareCandidateBundle,
} from "@/lib/recruiter-compare";
import type { CandidateDetailView, SharedCredentialView } from "@/lib/shared-presentation";

function share(partial: Partial<SharedCredentialView> & Pick<SharedCredentialView, "disclosedPayload">): SharedCredentialView {
  return {
    presentationId: partial.presentationId ?? "p1",
    source: partial.source ?? "wallet_share",
    title: partial.title ?? "Java",
    subtitle: partial.subtitle ?? null,
    skill: partial.skill ?? "Java",
    status: "Active",
    selectedFields: partial.selectedFields ?? ["practical_task_result", "github_evidence"],
    disclosedFields: partial.disclosedFields ?? [],
    disclosedPayload: partial.disclosedPayload,
    hiddenFieldCount: partial.hiddenFieldCount ?? 0,
    createdAt: partial.createdAt ?? "2026-01-10T00:00:00.000Z",
    expiresAt: partial.expiresAt ?? null,
    token: partial.token ?? null,
    proofType: partial.proofType ?? null,
    credentialId: partial.credentialId ?? "cred-1",
  };
}

function detail(shares: SharedCredentialView[]): CandidateDetailView {
  return {
    id: "learner-1",
    name: "Ada",
    topSkill: "Java",
    evidence: 0,
    reviews: 0,
    attestation: "Pending",
    institution: "—",
    credentialCount: shares.length,
    sharedCredentials: shares,
  };
}

function bundle(id: string, name: string, shares: SharedCredentialView[]): CompareCandidateBundle {
  return {
    id,
    name,
    detail: detail(shares),
    versions: [],
    versionsAvailable: true,
  };
}

describe("recruiter compare privacy", () => {
  it("does not treat an undisclosed competency as zero or absent skill", () => {
    const cell = competencySupportCell(detail([]), "TypeScript");
    expect(cell.kind).toBe("not_disclosed");
    expect(cell.label).not.toMatch(/0/);
  });

  it("hides rows where no candidate disclosed the metric", () => {
    const sections = buildCompareSections([
      bundle("a", "Ada", [share({
        disclosedPayload: {
          competency: { competencyId: "c1", name: "Java" },
          skills: [{ competencyId: "c1", name: "Java", primary: true }],
          evidenceModes: { practical_task_result: "details" },
          evidence: {
            practicalTask: {
              status: "Completed",
              scoreHidden: true,
              attemptCount: 2,
            },
          },
        },
        selectedFields: ["practical_task_result"],
      })],
      ),
      bundle("b", "Grace", [share({
        presentationId: "p2",
        disclosedPayload: {
          competency: { competencyId: "c1", name: "Java" },
          skills: [{ competencyId: "c1", name: "Java", primary: true }],
          evidenceModes: { practical_task_result: "details" },
          evidence: {
            practicalTask: {
              status: "Completed",
              scoreHidden: true,
            },
          },
        },
        selectedFields: ["practical_task_result"],
      })],
      ),
    ]);

    const java = sections.find((section) => section.id === "competency:java");
    expect(java?.rows.find((row) => row.id === "java:practical-score")).toBeUndefined();
    expect(JSON.stringify(sections)).not.toMatch(/Not disclosed|N\/A|No data available/i);
  });

  it("keeps disclosed GitHub ZKP thresholds and uses a dash for peers without data", () => {
    const sections = buildCompareSections([
      bundle("a", "Ada", [share({
        disclosedPayload: {
          competency: { competencyId: "c1", name: "Java" },
          skills: [{ competencyId: "c1", name: "Java", primary: true }],
          evidenceModes: { github_evidence: "private" },
          privateResults: [{
            claimType: "github_activity",
            status: "confirmed",
            label: "VERIFIED",
            detailHidden: "Exact commit count hidden",
            threshold: "100",
            proofType: "Groth16",
          }],
        },
        selectedFields: ["github_evidence"],
      })],
      ),
      bundle("b", "Grace", [share({
        presentationId: "p2",
        disclosedPayload: {
          competency: { competencyId: "c1", name: "Java" },
          skills: [{ competencyId: "c1", name: "Java", primary: true }],
          evidenceModes: { github_evidence: "omit" },
        },
        selectedFields: [],
      })],
      ),
    ]);

    const commits = sections
      .find((section) => section.id === "competency:java")
      ?.rows.find((row) => row.id === "java:gh-commits");
    expect(commits?.cells[0].label).toMatch(/≥100 commits/);
    expect(commits?.cells[0].label).not.toMatch(/\b150\b|\b200\b/);
    expect(commits?.cells[1].kind).toBe("dash");
    expect(commits?.cells[1].label).toBe("—");
  });

  it("groups comparison by each disclosed competency", () => {
    const sections = buildCompareSections([
      bundle("a", "Ada", [
        share({
          skill: "Dart",
          title: "Dart",
          disclosedPayload: {
            competency: { competencyId: "c1", name: "Dart" },
            skills: [{ competencyId: "c1", name: "Dart", primary: true }],
            evidenceModes: { practical_task_result: "details" },
            evidence: {
              practicalTask: {
                recruiterMetrics: { assessmentScorePercent: 88 },
                latestAttempt: { title: "Dart Lab", difficulty: "Medium", passed: true },
              },
            },
          },
          selectedFields: ["practical_task_result"],
        }),
        share({
          presentationId: "p-java",
          skill: "Java",
          title: "Java",
          credentialId: "cred-java",
          disclosedPayload: {
            competency: { competencyId: "c2", name: "Java" },
            skills: [{ competencyId: "c2", name: "Java", primary: true }],
            evidenceModes: { practical_task_result: "details" },
            evidence: {
              practicalTask: {
                recruiterMetrics: { assessmentScorePercent: 70 },
                latestAttempt: { title: "Java Lab", difficulty: "Hard", passed: true },
              },
            },
          },
          selectedFields: ["practical_task_result"],
        }),
      ]),
      bundle("b", "Grace", [share({
        presentationId: "p2",
        skill: "Dart",
        title: "Dart",
        disclosedPayload: {
          competency: { competencyId: "c1", name: "Dart" },
          skills: [{ competencyId: "c1", name: "Dart", primary: true }],
          evidenceModes: { practical_task_result: "details" },
          evidence: {
            practicalTask: {
              recruiterMetrics: { assessmentScorePercent: 75 },
              latestAttempt: { title: "Dart Lab", difficulty: "Medium", passed: true },
            },
          },
        },
        selectedFields: ["practical_task_result"],
      })],
      ),
    ]);

    expect(sharedCompetenciesForCompare([
      bundle("a", "Ada", [share({ skill: "Dart", title: "Dart", disclosedPayload: { competency: { name: "Dart" }, skills: [{ name: "Dart" }], evidenceModes: {}, evidence: {} }, selectedFields: [] })]),
    ])).toContain("Dart");
    expect(sections.map((section) => section.title)).toEqual(expect.arrayContaining(["Dart", "Java"]));
    expect(sections.some((section) => /Java support/i.test(section.title))).toBe(false);
    const dartScore = sections.find((section) => section.id === "competency:dart")?.rows.find((row) => row.id === "dart:practical-score");
    expect(dartScore?.cells[0].label).toBe("88%");
    expect(dartScore?.cells[1].label).toBe("75%");
  });

  it("pruneUndisclosedRows removes fully empty sections", () => {
    const pruned = pruneUndisclosedRows([{
      id: "empty",
      title: "Empty",
      rows: [{
        id: "r1",
        label: "Hidden",
        cells: [
          { kind: "not_disclosed", label: "Not disclosed", comparableKey: "not_disclosed" },
          { kind: "not_assessed", label: "Not assessed", comparableKey: "not_assessed" },
        ],
      }],
    }]);
    expect(pruned).toEqual([]);
  });

  it("shows longitudinal version history and honest mixed anchors for Compare", () => {
    const withHistory: CompareCandidateBundle = {
      ...bundle("a", "Ada", [share({
        skill: "Java",
        title: "Java",
        disclosedPayload: {
          competency: { competencyId: "c2", name: "Java" },
          skills: [{ competencyId: "c2", name: "Java", primary: true }],
          evidenceModes: {},
          evidence: {},
        },
        selectedFields: [],
      })]),
      versionsAvailable: true,
      versions: [
        {
          id: "v1",
          skillName: "Java",
          versionNumber: 1,
          status: "issued",
          anchorStatus: "confirmed",
          createdAt: "2026-01-01T00:00:00.000Z",
          credentialId: "cred-v1",
          hasCredential: true,
          evidenceSource: "github",
          previousVersionId: null,
        },
        {
          id: "v2",
          skillName: "Java",
          versionNumber: 2,
          status: "issued",
          anchorStatus: "failed",
          createdAt: "2026-02-01T00:00:00.000Z",
          credentialId: "cred-v2",
          hasCredential: true,
          evidenceSource: "practical",
          previousVersionId: "v1",
        },
      ],
    };
    const unavailable: CompareCandidateBundle = {
      ...bundle("b", "Grace", []),
      versionsAvailable: false,
      versions: [],
    };

    const sections = buildCompareSections([withHistory, unavailable]);
    const java = sections.find((section) => section.id === "competency:java");
    const first = java?.rows.find((row) => row.id === "java:growth-first");
    const latest = java?.rows.find((row) => row.id === "java:growth-latest");
    const history = java?.rows.find((row) => row.id === "java:growth-evidence");
    const anchors = java?.rows.find((row) => row.id === "java:growth-anchors");

    expect(first?.cells[0].label).toBe("v1");
    expect(latest?.cells[0].label).toBe("v2");
    expect(history?.cells[0].label).toBe("2 versions");
    expect(history?.cells[0].detail).toMatch(/github|practical/i);
    expect(anchors?.cells[0].label).toMatch(/confirmed/i);
    expect(anchors?.cells[0].label).toMatch(/failed/i);
    // Peer without a Java share must not look like "0 versions".
    expect(first?.cells[1].label).not.toMatch(/^0/);
    expect(["unavailable", "dash", "not_disclosed"]).toContain(first?.cells[1].kind);
  });
});
