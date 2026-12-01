import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { MoodleAssignmentActivity } from "@/lib/moodle-integration";
import { readMoodleAssignmentGrade } from "../../../supabase/functions/_shared/moodle-assignment-grade";
import { IntegrationsEvidenceTabs } from "./IntegrationsEvidenceTabs";

function assignment(id: string, overrides: Partial<MoodleAssignmentActivity> = {}): MoodleAssignmentActivity {
  return {
    id,
    moodleAssignmentId: Number(id),
    name: `Assignment ${id}`,
    moduleType: "assign",
    activityType: "Assignment",
    submissionStatus: "Submitted",
    grade: null,
    gradeMax: null,
    gradeFormatted: null,
    feedback: "Teacher feedback",
    submissionText: null,
    submissionFiles: null,
    gradedAt: null,
    submittedAt: null,
    dueDate: null,
    gradeReleased: false,
    competencyTags: [],
    importedAt: "2026-11-24T10:00:00Z",
    source: "LMS",
    ...overrides,
  };
}

describe("Moodle assignment grades in Learning Records", () => {
  it("reads Moodle's displayed points and maximum when the raw grade is unavailable", () => {
    expect(readMoodleAssignmentGrade({
      grade: -1,
      gradefordisplay: "<span>95.00&nbsp;/&nbsp;100.00</span>",
    })).toEqual({ grade: 95, gradeMax: 100 });
    expect(readMoodleAssignmentGrade({ grade: "0", gradefordisplay: "0 / 100" }))
      .toEqual({ grade: 0, gradeMax: 100 });
    expect(readMoodleAssignmentGrade({ grade: -1, gradefordisplay: "-" }))
      .toEqual({ grade: null, gradeMax: null });
    // Real Moodle submission_status feedback.grade is a scalar string.
    expect(readMoodleAssignmentGrade("95.00000")).toEqual({ grade: 95, gradeMax: null });
    expect(readMoodleAssignmentGrade({
      grade: "18.00000",
      gradefordisplay: "18.00 / 20.00",
    })).toEqual({ grade: 18, gradeMax: 20 });
  });

  it("shows a formatted grade, missing synced grade, or ungraded result as appropriate", () => {
    render(<IntegrationsEvidenceTabs
      activities={[{
        courseId: 2,
        courseName: "Java",
        shortname: null,
        completionStatus: null,
        progress: null,
        assignments: [
          assignment("1", { name: "Smart ATM Banking System", gradeFormatted: "95.00 / 100.00" }),
          assignment("2", { gradeReleased: true }),
          assignment("3"),
          assignment("4", { grade: "0", gradeMax: "100", submissionStatus: "Graded" }),
          assignment("5", { grade: "95", gradeMax: "100", submissionStatus: "Grade not released" }),
          assignment("6", { submissionStatus: "Grade access denied" }),
          assignment("7", { grade: "95", gradeMax: "100", submissionStatus: "Graded" }),
        ],
      }]}
      projects={[]}
      declaredSkills={[]}
      onOpenSkill={vi.fn()}
      onLinkSkill={vi.fn()}
    />);

    const resultRow = (name: string) => within(screen.getByText(name).closest("tr")!);
    expect(resultRow("Smart ATM Banking System").getByText("95.00 / 100.00")).toBeTruthy();
    expect(resultRow("Assignment 2").getByText(/Grade not synced/)).toBeTruthy();
    expect(resultRow("Assignment 3").getByText("Not Graded")).toBeTruthy();
    expect(resultRow("Assignment 4").getByText("0 / 100")).toBeTruthy();
    expect(resultRow("Assignment 5").getByText("Grade not released")).toBeTruthy();
    expect(resultRow("Assignment 5").queryByText("95 / 100")).toBeNull();
    expect(resultRow("Assignment 6").getByText("Grade access denied")).toBeTruthy();
    expect(resultRow("Assignment 7").getByText("95 / 100")).toBeTruthy();
  });
});
