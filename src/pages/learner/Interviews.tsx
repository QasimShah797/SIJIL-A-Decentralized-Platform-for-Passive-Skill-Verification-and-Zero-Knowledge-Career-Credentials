import { useEffect, useState } from "react";
import { CalendarClock, MapPin, Video } from "lucide-react";
import { LearnerWorkspaceShell } from "@/components/sijil/LearnerWorkspaceShell";
import { EmptyState } from "@/components/sijil/EmptyState";
import { PageSkeleton } from "@/components/sijil/SkeletonLoader";
import { StatusBadge } from "@/components/sijil/StatusBadge";
import { listMyInterviewsApi } from "@/services/api/interview.api";
import {
  INTERVIEW_MODE,
  INTERVIEW_MODE_LABELS,
  formatInterviewDateTime,
  formatInterviewDuration,
  interviewDisplayStatusBadgeVariant,
  interviewDisplayStatusLabel,
  interviewMeetingHref,
  interviewMeetingLinkPresentation,
  resolveInterviewDisplayStatus,
  type ScheduledInterviewView,
} from "@/lib/interview";

function MeetingLink({ interview }: { interview: ScheduledInterviewView }) {
  const displayStatus = resolveInterviewDisplayStatus(interview);
  const presentation = interviewMeetingLinkPresentation(displayStatus);
  if (presentation === "hide") {
    return <span className="text-[#64748b]">{interview.locationOrLink || "—"}</span>;
  }

  let href = interviewMeetingHref(interview.locationOrLink);
  if (!href) {
    try {
      const url = new URL(interview.locationOrLink.trim());
      if (url.protocol === "https:" || url.protocol === "http:") href = url.href;
    } catch {
      // In-person interviews have a location instead of a URL.
    }
  }
  if (!href) return <span>{interview.locationOrLink}</span>;

  const isMeet = (() => {
    try {
      return new URL(href).hostname === "meet.google.com";
    } catch {
      return false;
    }
  })();

  if (presentation === "archive") {
    return (
      <a
        href={href}
        target="_blank"
        rel="noreferrer"
        className="text-sm font-medium text-[#64748b] underline-offset-2 hover:text-[#334155] hover:underline"
      >
        Meeting Link
      </a>
    );
  }

  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="font-medium text-sijil-blue underline underline-offset-2"
    >
      {isMeet ? "Join Google Meet" : "Open meeting link"}
    </a>
  );
}

export default function LearnerInterviews() {
  const [interviews, setInterviews] = useState<ScheduledInterviewView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [, setTick] = useState(0);

  useEffect(() => {
    let cancelled = false;
    listMyInterviewsApi()
      .then((rows) => {
        if (!cancelled) setInterviews(rows);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "Could not load interviews");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Refresh display status when an interview window starts or ends without a full reload.
  useEffect(() => {
    if (interviews.length === 0) return;
    const id = window.setInterval(() => setTick((value) => value + 1), 30_000);
    return () => window.clearInterval(id);
  }, [interviews.length]);

  return (
    <LearnerWorkspaceShell variant="dashboard">
      <div className="mb-4">
        <h1 className="text-xl font-semibold text-sijil-blue">Interview invitations</h1>
        <p className="mt-1 text-sm text-[#64748b]">
          Invitations sent to your verified SIJIL account stay here, including ones whose email did not go out.
        </p>
      </div>
      {loading ? (
        <PageSkeleton />
      ) : error ? (
        <EmptyState
          icon={CalendarClock}
          title="Interviews could not be loaded"
          description={error}
        />
      ) : interviews.length === 0 ? (
        <EmptyState
          icon={CalendarClock}
          title="No interview invitations yet"
          description="When a recruiter schedules an interview, it appears here even if the email does not arrive."
        />
      ) : (
        <div className="space-y-3">
          {interviews.map((interview) => {
            const ModeIcon = interview.mode === INTERVIEW_MODE.VIDEO_CALL ? Video : MapPin;
            const displayStatus = resolveInterviewDisplayStatus(interview);
            return (
              <article key={interview.id} className="learner-stat-card p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="text-base font-semibold text-sijil-blue">
                      {interview.recruiterName}
                      {interview.recruiterCompany ? ` · ${interview.recruiterCompany}` : ""}
                    </p>
                    <p className="mt-1 text-sm text-[#334155]">
                      {formatInterviewDateTime(interview.scheduledAt, interview.timeZone)} · {formatInterviewDuration(interview.durationMinutes)}
                    </p>
                  </div>
                  <StatusBadge variant={interviewDisplayStatusBadgeVariant(displayStatus)}>
                    {interviewDisplayStatusLabel(displayStatus)}
                  </StatusBadge>
                </div>
                <p className="mt-3 flex flex-wrap items-center gap-2 text-sm text-[#334155]">
                  <ModeIcon className="h-4 w-4 text-sijil-blue" />
                  <span>{INTERVIEW_MODE_LABELS[interview.mode]}</span>
                  <span>·</span>
                  <MeetingLink interview={interview} />
                </p>
                {interview.notes ? (
                  <p className="mt-2 text-sm text-[#64748b]">{interview.notes}</p>
                ) : null}
                <p className="mt-3 text-xs text-[#94a3b8]">
                  Email: {interview.emailStatus === "sent" ? "sent" : interview.emailStatus === "failed" ? "not delivered" : "not sent"}
                </p>
              </article>
            );
          })}
        </div>
      )}
    </LearnerWorkspaceShell>
  );
}
