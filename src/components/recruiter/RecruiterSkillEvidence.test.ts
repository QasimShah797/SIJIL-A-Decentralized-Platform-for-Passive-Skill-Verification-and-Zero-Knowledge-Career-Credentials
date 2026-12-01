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

  it("shows Peer Review when a details summary was disclosed without snapshot rows", () => {
    const result = sharedEvidenceForSkill({
      id: "share:java",
      name: "Java",
      domain: null,
      createdAt: "2026-12-01T00:00:00.000Z",
      expiresAt: null,
      competencyId: "java",
      presentationId: "share-java",
      credentialId: "cred-java",
      selectedFields: ["github_evidence", "lms_evidence", "practical_task_result", "peer_reviews"],
      payload: {
        competency: { competencyId: "java" },
        evidenceModes: {
          github_evidence: "details",
          lms_evidence: "details",
          practical_task_result: "details",
          peer_reviews: "details",
        },
        evidence: {
          github: { repos: [{ full_name: "owner/java" }], summary: "GitHub activity" },
          lms: { courseCount: 1, summary: "Moodle learning overview" },
          practicalTask: { attemptCount: 1, status: "Completed" },
          peerReviews: { reviewCount: 2, feedbackShared: false, summary: "Peer reviews on file" },
        },
        recruiterEvidenceDetails: {
          version: 1,
          competencyId: "java",
          moodle: [{
            course: "Java Course",
            activity: "Lab",
            kind: "assignment",
            obtainedMarks: 18,
            maximumMarks: 20,
            percentage: 90,
            gradedOn: "2026-11-20T12:00:00Z",
          }],
          reviews: [],
        },
      },
    });

    expect(result.categories.map((row) => row.source)).toEqual([
      "github",
      "lms",
      "practical_task",
      "peer_review",
    ]);
    expect(result.categories).toHaveLength(4);
  });

  it("hides Peer Review when the learner omitted or privatized it", () => {
    const omitted = sharedEvidenceForSkill({
      id: "share:java",
      name: "Java",
      domain: null,
      createdAt: "",
      expiresAt: null,
      competencyId: "java",
      presentationId: "share-java",
      credentialId: null,
      selectedFields: ["peer_reviews"],
      payload: {
        competency: { competencyId: "java" },
        evidenceModes: { peer_reviews: "omit" },
        evidence: { peerReviews: { reviewCount: 2, summary: "Peer reviews on file" } },
      },
    });
    expect(omitted.categories.find((row) => row.source === "peer_review")).toBeUndefined();

    const privatized = sharedEvidenceForSkill({
      id: "share:java",
      name: "Java",
      domain: null,
      createdAt: "",
      expiresAt: null,
      competencyId: "java",
      presentationId: "share-java",
      credentialId: null,
      selectedFields: ["peer_reviews"],
      payload: {
        competency: { competencyId: "java" },
        evidenceModes: { peer_reviews: "private" },
        evidence: { peerReviews: { reviewCount: 2, summary: "Peer reviews on file" } },
      },
    });
    expect(privatized.categories.find((row) => row.source === "peer_review")).toBeUndefined();
  });

  it("keeps Peer Review unavailable when selected but no summary or eligible rows exist", () => {
    const result = sharedEvidenceForSkill({
      id: "share:java",
      name: "Java",
      domain: null,
      createdAt: "",
      expiresAt: null,
      competencyId: "java",
      presentationId: "share-java",
      credentialId: null,
      selectedFields: ["peer_reviews"],
      payload: {
        competency: { competencyId: "java" },
        evidenceModes: { peer_reviews: "details" },
        evidence: {},
        recruiterEvidenceDetails: { version: 1, competencyId: "java", reviews: [] },
      },
    });
    expect(result.categories.find((row) => row.source === "peer_review")).toBeUndefined();
  });

  it("does not treat a pending-only Peer Review placeholder as disclosed evidence", () => {
    const result = sharedEvidenceForSkill({
      id: "share:java",
      name: "Java",
      domain: null,
      createdAt: "",
      expiresAt: null,
      competencyId: "java",
      presentationId: "share-java",
      credentialId: null,
      selectedFields: ["peer_reviews"],
      payload: {
        competency: { competencyId: "java" },
        evidenceModes: { peer_reviews: "details" },
        evidence: {
          peerReviews: { reviewCount: 0, feedbackShared: false, summary: "Pending Review" },
        },
        recruiterEvidenceDetails: {
          version: 1,
          competencyId: "java",
          reviews: [{
            source: "GitHub Contributor",
            reviewer: "Alex Reviewer",
            project: "owner/java",
            competency: "Java",
            rating: null,
            recommendation: "",
            feedback: "Still waiting",
            submittedAt: "not-a-date",
          }],
        },
      },
    });
    expect(result.categories.find((row) => row.source === "peer_review")).toBeUndefined();
    expect(result.reviews).toEqual([]);
  });

  it("counts Shared Evidence Sources as four when Peer Review joins the other disclosed sources", () => {
    const result = sharedEvidenceForSkill({
      id: "share:java",
      name: "Java",
      domain: null,
      createdAt: "",
      expiresAt: null,
      competencyId: "java",
      presentationId: "share-java",
      credentialId: null,
      selectedFields: ["github_evidence", "lms_evidence", "practical_task_result", "peer_reviews"],
      payload: {
        competency: { competencyId: "java" },
        evidenceModes: {
          github_evidence: "details",
          lms_evidence: "details",
          practical_task_result: "details",
          peer_reviews: "details",
        },
        evidence: {
          github: { repos: [{ full_name: "owner/java" }], summary: "GitHub activity" },
          lms: { courseCount: 1, summary: "Moodle learning overview" },
          practicalTask: { attemptCount: 1, status: "Completed" },
          peerReviews: { reviewCount: 1, feedbackShared: false, summary: "Peer reviews on file" },
        },
        recruiterEvidenceDetails: {
          version: 1,
          competencyId: "java",
          moodle: [{
            course: "Java Course",
            activity: "Lab",
            kind: "assignment",
            obtainedMarks: 18,
            maximumMarks: 20,
            percentage: 90,
            gradedOn: "2026-11-20T12:00:00Z",
          }],
        },
      },
    });
    expect(result.categories).toHaveLength(4);
    expect(new Set(result.categories.map((row) => row.source)).size).toBe(4);
  });

  it("renders Peer Review summary without inventing reviewer identity", () => {
    render(createElement(RecruiterCompetencyDetail, {
      section: "evidence",
      card: {
        id: "share:java",
        name: "Java",
        domain: null,
        createdAt: "",
        expiresAt: null,
        competencyId: "java",
        presentationId: "share-java",
        credentialId: null,
        selectedFields: ["peer_reviews"],
        payload: {
          competency: { competencyId: "java" },
          evidenceModes: { peer_reviews: "details" },
          evidence: {
            peerReviews: { reviewCount: 1, feedbackShared: false, summary: "Peer reviews on file" },
          },
        },
      },
    }));
    expect(screen.getByText("Peer Reviews")).toBeVisible();
    expect(screen.getByText(/summary only/i)).toBeVisible();
    expect(screen.getByText(/Review details are private\. The learner has shared only the review summary\./i)).toBeVisible();
    expect(screen.getByRole("heading", { name: "Shared Evidence (1)" })).toBeVisible();
  });

  it("explains when detailed sharing was authorized but no eligible rows exist", () => {
    render(createElement(RecruiterCompetencyDetail, {
      section: "evidence",
      card: {
        id: "share:java",
        name: "Java",
        domain: null,
        createdAt: "",
        expiresAt: null,
        competencyId: "java",
        presentationId: "share-java",
        credentialId: null,
        selectedFields: ["peer_reviews"],
        payload: {
          competency: { competencyId: "java" },
          evidenceModes: { peer_reviews: "details" },
          peerReviewShareOptions: {
            includeCount: true,
            includeFeedback: true,
            includeReviewerIdentity: true,
          },
          evidence: {
            peerReviews: { reviewCount: 0, feedbackShared: false, summary: "Peer reviews on file" },
          },
          recruiterEvidenceDetails: { version: 1, competencyId: "java", reviews: [] },
        },
      },
    }));
    expect(screen.getByText(/Detailed peer-review sharing was authorized/i)).toBeVisible();
    expect(screen.queryByText(/summary only/i)).toBeNull();
  });

  it("renders each authorized peer review card with stored feedback only", () => {
    render(createElement(RecruiterCompetencyDetail, {
      section: "evidence",
      card: {
        id: "share:java",
        name: "Java",
        domain: null,
        createdAt: "",
        expiresAt: null,
        competencyId: "java",
        presentationId: "share-java",
        credentialId: null,
        selectedFields: ["peer_reviews"],
        payload: {
          competency: { competencyId: "java" },
          evidenceModes: { peer_reviews: "details" },
          peerReviewShareOptions: {
            includeCount: true,
            includeFeedback: true,
            includeReviewerIdentity: true,
          },
          evidence: {
            peerReviews: { reviewCount: 3, feedbackShared: true, summary: "Peer reviews on file" },
          },
          recruiterEvidenceDetails: {
            version: 1,
            competencyId: "java",
            reviews: [
              {
                source: "GitHub Contributor",
                reviewer: "aaizaislammm",
                role: "Project Collaborator",
                project: "Course-Registration-System",
                competency: "Java",
                rating: 4,
                recommendation: "support",
                feedback: "Good",
                submittedAt: "2026-12-01T17:46:13.552Z",
                status: "Submitted",
              },
              {
                source: "Moodle Teacher",
                reviewer: "Teacher",
                role: "Grader / Instructor",
                project: "Java",
                competency: "Java",
                rating: null,
                recommendation: "",
                feedback: "Excellent work! You have successfully implemented all the required functionalities of the Smart ATM Banking System.",
                submittedAt: "2026-11-24T15:42:59.000Z",
                status: "Completed",
              },
              {
                source: "Moodle Teacher",
                reviewer: "Teacher",
                role: "Grader / Instructor",
                project: "Java",
                competency: "Java",
                rating: null,
                recommendation: "",
                feedback: "Good Understanding",
                submittedAt: "2026-11-05T21:45:06.000Z",
                status: "Completed",
              },
            ],
          },
        },
      },
    }));
    expect(screen.getByRole("heading", { name: "Shared Evidence (1)" })).toBeVisible();
    expect(screen.getByText("3 shared reviews")).toBeVisible();
    expect(screen.getByText("aaizaislammm")).toBeVisible();
    expect(screen.getAllByText("Teacher")).toHaveLength(2);
    expect(screen.getByText("Good")).toBeVisible();
    expect(screen.getByText(/Smart ATM Banking System/)).toBeVisible();
    expect(screen.getByText("Good Understanding")).toBeVisible();
    expect(screen.getByText("4 / 5")).toBeVisible();
    expect(screen.queryByText("5 / 5")).toBeNull();
  });

  it("hides Peer Review after the learner revokes disclosure", () => {
    const result = sharedEvidenceForSkill({
      id: "share:java",
      name: "Java",
      domain: null,
      createdAt: "",
      expiresAt: null,
      competencyId: "java",
      presentationId: "share-java",
      credentialId: null,
      selectedFields: [],
      payload: {
        competency: { competencyId: "java" },
        evidenceModes: { peer_reviews: "omit" },
        evidence: {
          peerReviews: { reviewCount: 3, feedbackShared: true, summary: "Peer reviews on file" },
        },
        recruiterEvidenceDetails: {
          version: 1,
          competencyId: "java",
          reviews: [{
            source: "SIJIL Peer Review",
            reviewer: "Sam Mentor",
            project: "Java Capstone",
            competency: "Java",
            rating: 5,
            recommendation: "support",
            feedback: "Should stay private after revoke",
            submittedAt: "2026-11-18T12:00:00Z",
            status: "Completed",
          }],
        },
      },
    });
    expect(result.categories.find((row) => row.source === "peer_review")).toBeUndefined();
  });

  it("renders restricted reviewer identity only when the snapshot discloses it", () => {
    render(createElement(RecruiterCompetencyDetail, {
      section: "evidence",
      card: {
        id: "share:java",
        name: "Java",
        domain: null,
        createdAt: "",
        expiresAt: null,
        competencyId: "java",
        presentationId: "share-java",
        credentialId: null,
        selectedFields: ["peer_reviews"],
        payload: {
          competency: { competencyId: "java" },
          evidenceModes: { peer_reviews: "details" },
          evidence: {
            peerReviews: { reviewCount: 1, feedbackShared: true, summary: "Peer reviews on file" },
          },
          recruiterEvidenceDetails: {
            version: 1,
            competencyId: "java",
            reviews: [{
              source: "GitHub Contributor",
              reviewer: "Alex Reviewer",
              project: "owner/java",
              competency: "Java",
              rating: 4,
              recommendation: "support",
              feedback: "Solid contribution",
              submittedAt: "2026-11-20T12:00:00Z",
              status: "Completed",
            }],
          },
        },
      },
    }));
    expect(screen.getByText("Alex Reviewer")).toBeVisible();
    expect(screen.getByText("Solid contribution")).toBeVisible();
    expect(screen.getByText("4 / 5")).toBeVisible();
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
