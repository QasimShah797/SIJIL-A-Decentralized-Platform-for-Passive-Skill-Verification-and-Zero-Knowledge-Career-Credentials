import { describe, expect, it } from "vitest";
import { interviewMeetingHref, isInvalidMeetingUrl } from "@/lib/interview";

describe("interview meeting link validation", () => {
  it("rejects localhost candidate profile URLs", () => {
    const url = "http://localhost:8080/recruiter/candidate/abc-123";
    expect(isInvalidMeetingUrl(url)).toBe(true);
    expect(interviewMeetingHref(url)).toBeNull();
  });

  it("accepts real meeting links", () => {
    const url = "https://meet.google.com/abc-defg-hij";
    expect(isInvalidMeetingUrl(url)).toBe(false);
    expect(interviewMeetingHref(url)).toBe(url);
  });

  it("rejects learner interview portal URLs", () => {
    const url = "https://app.sijil.example/learner/interviews";
    expect(isInvalidMeetingUrl(url)).toBe(true);
    expect(interviewMeetingHref(url)).toBeNull();
  });
});
