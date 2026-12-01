import { describe, expect, it } from "vitest";
import {
  interviewDisplayStatusLabel,
  interviewListPhase,
  interviewMeetingLinkPresentation,
  interviewWindowEndMs,
  isUpcomingInterview,
  resolveInterviewDisplayStatus,
  type ScheduledInterviewView,
} from "@/lib/interview";

function interview(
  partial: Partial<ScheduledInterviewView> & Pick<ScheduledInterviewView, "scheduledAt" | "durationMinutes" | "status">,
): Pick<ScheduledInterviewView, "status" | "scheduledAt" | "durationMinutes"> {
  return {
    status: partial.status,
    scheduledAt: partial.scheduledAt,
    durationMinutes: partial.durationMinutes,
  };
}

describe("interview display status", () => {
  // 21 Nov 2026 10:00 GMT+5 = 05:00 UTC
  const startIso = "2026-11-21T05:00:00.000Z";
  const durationMinutes = 30;

  it("keeps Scheduled before the start time", () => {
    const before = Date.parse("2026-11-21T04:59:59.000Z");
    const status = resolveInterviewDisplayStatus(
      interview({ status: "scheduled", scheduledAt: startIso, durationMinutes }),
      before,
    );
    expect(status).toBe("scheduled");
    expect(interviewDisplayStatusLabel(status)).toBe("Scheduled");
    expect(interviewListPhase(status)).toBe("upcoming");
    expect(interviewMeetingLinkPresentation(status)).toBe("join");
  });

  it("shows In Progress inside the scheduled window", () => {
    const during = Date.parse("2026-11-21T05:15:00.000Z");
    const status = resolveInterviewDisplayStatus(
      interview({ status: "scheduled", scheduledAt: startIso, durationMinutes }),
      during,
    );
    expect(status).toBe("in_progress");
    expect(interviewDisplayStatusLabel(status)).toBe("In Progress");
    expect(interviewListPhase(status)).toBe("upcoming");
    expect(interviewMeetingLinkPresentation(status)).toBe("join");
  });

  it("shows Past after the end time for a GMT+5 30-minute slot", () => {
    const end = interviewWindowEndMs(startIso, durationMinutes);
    expect(end).toBe(Date.parse("2026-11-21T05:30:00.000Z"));

    const after = Date.parse("2026-11-21T05:30:00.000Z");
    const status = resolveInterviewDisplayStatus(
      interview({ status: "scheduled", scheduledAt: startIso, durationMinutes }),
      after,
    );
    expect(status).toBe("past");
    expect(interviewDisplayStatusLabel(status)).toBe("Past");
    expect(interviewListPhase(status)).toBe("past");
    expect(interviewMeetingLinkPresentation(status)).toBe("archive");
  });

  it("preserves Cancelled over schedule windows", () => {
    const during = Date.parse("2026-11-21T05:15:00.000Z");
    const status = resolveInterviewDisplayStatus(
      interview({ status: "cancelled", scheduledAt: startIso, durationMinutes }),
      during,
    );
    expect(status).toBe("cancelled");
    expect(interviewListPhase(status)).toBe("cancelled");
    expect(interviewMeetingLinkPresentation(status)).toBe("hide");
  });

  it("preserves Completed over schedule windows", () => {
    const before = Date.parse("2026-11-20T00:00:00.000Z");
    const status = resolveInterviewDisplayStatus(
      interview({ status: "completed", scheduledAt: startIso, durationMinutes }),
      before,
    );
    expect(status).toBe("completed");
    expect(interviewDisplayStatusLabel(status)).toBe("Completed");
    expect(interviewListPhase(status)).toBe("past");
    expect(interviewMeetingLinkPresentation(status)).toBe("archive");
  });

  it("treats scheduled interviews still in window as upcoming for dashboard buckets", () => {
    const futureStart = new Date(Date.now() + 60 * 60_000).toISOString();
    expect(isUpcomingInterview(interview({
      status: "scheduled",
      scheduledAt: futureStart,
      durationMinutes: 30,
    }))).toBe(true);

    const liveStart = new Date(Date.now() - 5 * 60_000).toISOString();
    expect(isUpcomingInterview(interview({
      status: "scheduled",
      scheduledAt: liveStart,
      durationMinutes: 30,
    }))).toBe(true);

    expect(isUpcomingInterview(interview({
      status: "scheduled",
      scheduledAt: startIso,
      durationMinutes,
    }))).toBe(false);
  });
});
