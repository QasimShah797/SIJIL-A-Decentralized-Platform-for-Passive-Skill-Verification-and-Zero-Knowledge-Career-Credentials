import { describe, expect, it } from "vitest";
import { findMatchingScheduledInterview } from "@/services/api/interview.api";
import type { ScheduledInterviewView } from "@/lib/interview";

function row(partial: Partial<ScheduledInterviewView> & Pick<ScheduledInterviewView, "id" | "candidateUserId" | "scheduledAt" | "createdAt">): ScheduledInterviewView {
  return {
    recruiterUserId: "recruiter-1",
    candidateName: "Learner",
    candidateEmail: "learner@example.com",
    recruiterName: "Recruiter",
    recruiterCompany: null,
    durationMinutes: 30,
    mode: "video_call",
    locationOrLink: "https://meet.google.com/abc-defg-hij",
    notes: null,
    status: "scheduled",
    cancelledAt: null,
    emailStatus: "sent",
    ...partial,
  };
}

describe("findMatchingScheduledInterview", () => {
  it("recovers the saved interview after a client timeout", () => {
    const matched = findMatchingScheduledInterview(
      [
        row({
          id: "other",
          candidateUserId: "learner-2",
          scheduledAt: "2026-12-01T10:00:00.000Z",
          createdAt: "2026-11-29T18:00:00.000Z",
        }),
        row({
          id: "hit",
          candidateUserId: "learner-1",
          scheduledAt: "2026-12-01T10:00:30.000Z",
          createdAt: "2026-11-29T18:01:00.000Z",
          emailStatus: "not_sent",
        }),
      ],
      "learner-1",
      "2026-12-01T10:00:00.000Z",
    );
    expect(matched?.id).toBe("hit");
  });

  it("ignores slots outside the recovery window", () => {
    expect(findMatchingScheduledInterview(
      [
        row({
          id: "far",
          candidateUserId: "learner-1",
          scheduledAt: "2026-12-01T11:00:00.000Z",
          createdAt: "2026-11-29T18:00:00.000Z",
        }),
      ],
      "learner-1",
      "2026-12-01T10:00:00.000Z",
    )).toBeNull();
  });
});
