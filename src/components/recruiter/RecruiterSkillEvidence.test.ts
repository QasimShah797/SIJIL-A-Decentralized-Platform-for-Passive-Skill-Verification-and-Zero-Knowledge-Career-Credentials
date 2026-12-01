import { createElement } from "react";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { RecruiterCompetencyDetail, sharedEvidenceForSkill, type RecruiterSkillCard } from "./RecruiterSkillEvidence";

const card: RecruiterSkillCard = {
  id: "share:python", name: "Python", domain: null, createdAt: "", expiresAt: null,
  competencyId: "python", presentationId: "share", credentialId: null,
  selectedFields: ["github_evidence", "lms_evidence", "practical_task_result", "peer_reviews"],
  payload: {
    competency: { competencyId: "typescript" },
    skills: [{ competencyId: "python", evidence: { lms: { courseCount: 1 } } }],
    evidence: { github: { repos: [{ full_name: "owner/typescript" }] } },
  },
};

describe("candidate shared evidence rows", () => {
  it("hides legacy Moodle counts and another skill's evidence", () => {
    const result = sharedEvidenceForSkill(card);
    expect(result.categories).toEqual([]);
    expect(result.ledger).toEqual([]);
  });

  it("excludes private or omitted evidence even if it appears in the snapshot", () => {
    const result = sharedEvidenceForSkill({
      ...card,
      payload: { ...card.payload, evidenceModes: { lms_evidence: "private" } },
    });
    expect(result.categories).toEqual([]);
  });
});

describe("recruiter competency detail panels", () => {
  it("renders released zero marks and unrated review feedback from the authorized snapshot", () => {
    render(createElement(RecruiterCompetencyDetail, {
      section: "evidence",
      card: { ...card, payload: {
        ...card.payload,
        evidenceModes: { lms_evidence: "details", peer_reviews: "details" },
        recruiterEvidenceDetails: {
          version: 1, competencyId: "python",
          moodle: [{ course: "Fixture course", activity: "Graded activity", kind: "assignment",
            obtainedMarks: 0, maximumMarks: 100, percentage: 0, gradedOn: "2026-11-20T12:00:00Z" },
          { course: "Fixture course", activity: "Pending activity" }],
          reviews: [{ source: "Moodle Teacher", project: "Fixture course", competency: "Python",
            rating: null, recommendation: "", feedback: "Teacher feedback fixture", submittedAt: "2026-11-20T12:00:00Z" }],
        },
      } },
    }));
    const table = screen.getByRole("table", { name: "Shared Moodle grades for Fixture course" });
    expect(within(table).getByText("0 / 100")).toBeVisible();
    expect(within(table).getByText("0%")).toBeVisible();
    expect(screen.queryByText("Pending activity")).toBeNull();
    expect(screen.getByText("1 course · 1 graded assignment")).toBeVisible();
    expect(screen.getByText("Teacher feedback fixture")).toBeVisible();
    expect(screen.queryByText(/\/ 5$/)).toBeNull();
  });

  it("renders only disclosed commit and assessment values in the expanded panels", () => {
    render(createElement(RecruiterCompetencyDetail, {
      section: "evidence",
      card: {
        ...card,
        payload: {
          competency: { competencyId: "python" },
          evidence: {
            github: { repos: [
              { full_name: "owner/python", primary_language: "Python", recruiterMetrics: { syncedCommitCount: 12, lastCommitAt: "2026-11-22T09:00:00Z" } },
              { full_name: "owner/old", commit_count: 99 },
              { full_name: "owner/missing", recruiterMetrics: { syncedCommitCount: null, lastCommitAt: null } },
              { full_name: "owner/withheld", recruiterMetrics: {} },
            ] },
            practicalTask: {
              attemptCount: 3, status: "Passed",
              recruiterMetrics: { correctCount: 17, totalQuestions: 20, assessmentScorePercent: 85 },
            },
          },
        },
      },
    }));
    const table = screen.getByRole("table", { name: "Shared GitHub repositories" });
    expect(within(table).getByText("12")).toBeVisible();
    expect(within(table).queryByText("99")).toBeNull();
    expect(within(table).getAllByText("Not shared").length).toBeGreaterThan(0);
    expect(within(table).getAllByText("Not included in this share")).toHaveLength(2);
    expect(within(table).getAllByText("Unavailable").length).toBeGreaterThan(1);
    expect(screen.queryByText("Passed")).toBeNull();
    expect(screen.getByText("17 / 20")).toBeVisible();
    expect(screen.getByText("85%")).toBeVisible();
    expect(screen.getByText("3")).toBeVisible();
  });
});
