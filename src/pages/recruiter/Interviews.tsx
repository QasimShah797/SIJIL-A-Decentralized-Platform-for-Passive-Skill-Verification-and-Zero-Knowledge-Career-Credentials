import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import {
  AlertTriangle,
  CalendarClock,
  Copy,
  Mail,
  MoreHorizontal,
  Search,
  Video,
} from "lucide-react";
import { RecruiterWorkspaceShell } from "@/components/sijil/RecruiterWorkspaceShell";
import { EmptyState } from "@/components/sijil/EmptyState";
import { SkeletonBlock } from "@/components/sijil/SkeletonLoader";
import { ConfirmDestructiveDialog } from "@/components/sijil/ConfirmDestructiveDialog";
import { ScheduleInterviewDialog } from "@/components/recruiter/ScheduleInterviewDialog";
import { CandidateAvatar } from "@/components/recruiter/CandidateAvatar";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  cancelInterviewApi,
  listInterviewsApi,
  resendInterviewEmailApi,
  updateInterviewLocationApi,
} from "@/services/api/interview.api";
import { useCandidates } from "@/hooks/useCandidates";
import {
  INTERVIEW_MODE,
  INTERVIEW_MODE_LABELS,
  formatInterviewDateTime,
  formatInterviewDuration,
  interviewDisplayStatusChipTone,
  interviewDisplayStatusLabel,
  interviewListPhase,
  interviewMeetingHref,
  interviewMeetingLinkPresentation,
  isInvalidMeetingUrl,
  resolveInterviewDisplayStatus,
  type InterviewListPhase,
  type ScheduledInterviewView,
} from "@/lib/interview";
import { toast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";

const TABS = [
  { id: "upcoming", label: "Upcoming" },
  { id: "past", label: "Past" },
  { id: "cancelled", label: "Cancelled" },
  { id: "email", label: "Email Pending" },
] as const;

type FilterId = (typeof TABS)[number]["id"];
type ModeFilter = "all" | ScheduledInterviewView["mode"];
type DateFilter = "all" | "today" | "week" | "custom";

function interviewPhase(row: ScheduledInterviewView): InterviewListPhase {
  return interviewListPhase(resolveInterviewDisplayStatus(row));
}

function emailLabel(status: string): string | null {
  if (status === "sent") return "Email sent";
  if (status === "failed") return "Email failed";
  if (status === "not_sent") return "Email pending";
  return null;
}

function matchesDateFilter(row: ScheduledInterviewView, dateFilter: DateFilter, customDate: string): boolean {
  if (dateFilter === "all") return true;
  const scheduled = new Date(row.scheduledAt);
  if (Number.isNaN(scheduled.getTime())) return false;
  const startOfDay = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const day = startOfDay(scheduled);
  const now = new Date();
  if (dateFilter === "today") return day === startOfDay(now);
  if (dateFilter === "week") {
    const weekStart = startOfDay(now) - now.getDay() * 86_400_000;
    const weekEnd = weekStart + 7 * 86_400_000;
    return day >= weekStart && day < weekEnd;
  }
  if (!customDate) return true;
  const picked = new Date(`${customDate}T00:00:00`);
  return day === startOfDay(picked);
}

function InterviewsLoadingSkeleton() {
  return (
    <div className="space-y-4 pb-6" aria-busy="true" aria-label="Loading interviews">
      <SkeletonBlock className="h-7 w-36" />
      <SkeletonBlock className="h-10 w-full rounded-lg" />
      <SkeletonBlock className="h-10 w-full rounded-lg" />
      <SkeletonBlock className="h-64 w-full rounded-xl" />
    </div>
  );
}

function StatusChip({
  children,
  tone = "neutral",
}: {
  children: ReactNode;
  tone?: "neutral" | "success" | "warning" | "danger" | "info";
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-md border px-1.5 py-0.5 text-[10px] font-semibold",
        tone === "success" && "border-teal-500/25 bg-teal-500/10 text-teal-700 dark:text-teal-300",
        tone === "warning" && "border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300",
        tone === "danger" && "border-destructive/30 bg-destructive/10 text-destructive",
        tone === "info" && "border-primary/20 bg-primary/5 text-primary",
        tone === "neutral" && "border-border bg-muted/50 text-muted-foreground",
      )}
    >
      {children}
    </span>
  );
}

export default function RecruiterInterviews() {
  const navigate = useNavigate();
  const { candidates } = useCandidates();
  const [interviews, setInterviews] = useState<ScheduledInterviewView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<FilterId>("upcoming");
  const [mode, setMode] = useState<ModeFilter>("all");
  const [dateFilter, setDateFilter] = useState<DateFilter>("all");
  const [customDate, setCustomDate] = useState("");
  const [query, setQuery] = useState("");
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [pickerId, setPickerId] = useState("");
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [detailsId, setDetailsId] = useState<string | null>(null);
  const [correctingId, setCorrectingId] = useState<string | null>(null);
  const [correctionValue, setCorrectionValue] = useState("");

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const rows = await listInterviewsApi();
      setInterviews(rows);
    } catch (err) {
      setInterviews([]);
      setError(err instanceof Error ? err.message : "Could not load interviews.");
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const avatarByCandidate = useMemo(() => {
    const map = new Map<string, string | null | undefined>();
    for (const candidate of candidates) map.set(candidate.id, candidate.avatarUrl);
    return map;
  }, [candidates]);

  const counts = useMemo(() => ({
    upcoming: interviews.filter((row) => interviewPhase(row) === "upcoming").length,
    past: interviews.filter((row) => interviewPhase(row) === "past").length,
    cancelled: interviews.filter((row) => interviewPhase(row) === "cancelled").length,
    email: interviews.filter((row) => row.status === "scheduled" && row.emailStatus !== "sent").length,
  }), [interviews]);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const rows = interviews.filter((row) => {
      const phase = interviewPhase(row);
      if (filter === "upcoming" && phase !== "upcoming") return false;
      if (filter === "past" && phase !== "past") return false;
      if (filter === "cancelled" && phase !== "cancelled") return false;
      if (filter === "email" && (row.status !== "scheduled" || row.emailStatus === "sent")) return false;
      if (mode !== "all" && row.mode !== mode) return false;
      if (!matchesDateFilter(row, dateFilter, customDate)) return false;
      if (!needle) return true;
      return `${row.candidateName} ${row.candidateEmail} ${INTERVIEW_MODE_LABELS[row.mode]}`.toLowerCase().includes(needle);
    });
    const rank: Record<InterviewListPhase, number> = { upcoming: 0, past: 1, cancelled: 2 };
    return rows.sort((left, right) => {
      const phaseOrder = rank[interviewPhase(left)] - rank[interviewPhase(right)];
      if (phaseOrder !== 0) return phaseOrder;
      const direction = interviewPhase(left) === "upcoming" ? 1 : -1;
      return left.scheduledAt.localeCompare(right.scheduledAt) * direction;
    });
  }, [customDate, dateFilter, filter, interviews, mode, query]);

  const pickerCandidate = candidates.find((candidate) => candidate.id === pickerId) ?? null;
  const sortedCandidates = useMemo(
    () => [...candidates].sort((left, right) => left.name.localeCompare(right.name)),
    [candidates],
  );
  const detailsInterview = interviews.find((row) => row.id === detailsId) ?? null;
  const correctingInterview = interviews.find((row) => row.id === correctingId) ?? null;

  const sendEmail = async (interviewId: string) => {
    setBusyId(interviewId);
    try {
      const updated = await resendInterviewEmailApi(interviewId);
      setInterviews((rows) => rows.map((row) => (row.id === updated.id ? updated : row)));
      toast({
        title: "Email sent",
        description: `Invitation emailed to ${updated.candidateEmail}.`,
      });
    } catch (err) {
      toast({
        title: "Could not send email",
        description: err instanceof Error ? err.message : "Configure Gmail SMTP in backend/.env first.",
        variant: "destructive",
      });
    } finally {
      setBusyId(null);
    }
  };

  const copyMeetingLink = async (interview: ScheduledInterviewView) => {
    const href = interviewMeetingHref(interview.locationOrLink);
    const value = href ?? interview.locationOrLink.trim();
    if (!value) {
      toast({ title: "Nothing to copy", description: "No meeting details are stored for this interview.", variant: "destructive" });
      return;
    }
    if (!href && isInvalidMeetingUrl(interview.locationOrLink)) {
      toast({
        title: "Invalid meeting link",
        description: "This value is not a usable meeting URL. Correct it before sharing.",
        variant: "destructive",
      });
      return;
    }
    try {
      await navigator.clipboard.writeText(value);
      toast({ title: "Copied", description: "Meeting details copied to clipboard." });
    } catch {
      toast({ title: "Could not copy", description: "Clipboard access was denied.", variant: "destructive" });
    }
  };

  const confirmCancel = async () => {
    if (!cancellingId) return;
    setBusyId(cancellingId);
    try {
      const updated = await cancelInterviewApi(cancellingId);
      setInterviews((rows) => rows.map((row) => (row.id === updated.id ? updated : row)));
      toast({
        title: "Interview cancelled",
        description:
          updated.emailStatus === "sent"
            ? `${updated.candidateName} has been emailed about the cancellation.`
            : updated.emailStatus === "failed"
              ? "The interview is cancelled, but the email provider did not accept the notice."
              : "The interview is cancelled. The learner was not emailed because email delivery is not configured.",
        variant: updated.emailStatus === "sent" ? "default" : "destructive",
      });
      setCancellingId(null);
      if (detailsId === updated.id) setDetailsId(null);
    } catch (err) {
      toast({
        title: "Could not cancel interview",
        description: err instanceof Error ? err.message : "Please try again.",
        variant: "destructive",
      });
    } finally {
      setBusyId(null);
    }
  };

  const saveCorrection = async () => {
    if (!correctingId) return;
    setBusyId(correctingId);
    try {
      const updated = await updateInterviewLocationApi(correctingId, correctionValue);
      setInterviews((rows) => rows.map((row) => (row.id === updated.id ? updated : row)));
      toast({ title: "Meeting link updated", description: "The interview meeting details were corrected." });
      setCorrectingId(null);
      setCorrectionValue("");
    } catch (err) {
      toast({
        title: "Could not update meeting link",
        description: err instanceof Error ? err.message : "Please try again.",
        variant: "destructive",
      });
    } finally {
      setBusyId(null);
    }
  };

  if (loading) {
    return (
      <RecruiterWorkspaceShell>
        <InterviewsLoadingSkeleton />
      </RecruiterWorkspaceShell>
    );
  }

  return (
    <RecruiterWorkspaceShell>
      <div className="space-y-4 pb-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="scroll-mt-20 text-xl font-semibold tracking-tight text-foreground sm:text-2xl">
            Interviews
          </h1>
          <div className="flex flex-wrap items-center gap-2">
            <Select value={pickerId || undefined} onValueChange={setPickerId} disabled={sortedCandidates.length === 0}>
              <SelectTrigger className="h-9 w-[200px] rounded-lg sm:w-56">
                <SelectValue placeholder={sortedCandidates.length === 0 ? "No shared learners" : "Choose a learner"} />
              </SelectTrigger>
              <SelectContent>
                {sortedCandidates.map((candidate) => (
                  <SelectItem key={candidate.id} value={candidate.id}>
                    {candidate.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              size="sm"
              className="h-9 rounded-lg bg-primary px-3 text-xs font-medium hover:bg-primary/90"
              disabled={!pickerCandidate}
              onClick={() => setScheduleOpen(true)}
            >
              <CalendarClock className="mr-1.5 h-3.5 w-3.5" />
              Schedule
            </Button>
          </div>
        </div>

        <div className="flex flex-wrap gap-1 border-b border-border/80">
          {TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              aria-pressed={filter === tab.id}
              onClick={() => setFilter(tab.id)}
              className={cn(
                "inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-semibold transition",
                filter === tab.id
                  ? "border-primary text-primary"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              {tab.label}
              <span
                className={cn(
                  "rounded-md px-1.5 py-0.5 text-[10px] tabular-nums",
                  filter === tab.id ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground",
                )}
              >
                {counts[tab.id]}
              </span>
            </button>
          ))}
        </div>

        <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search interviews"
              className="h-9 w-full rounded-lg border border-border bg-card pl-9 pr-3 text-sm outline-none transition focus-visible:ring-2 focus-visible:ring-primary"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Select value={mode} onValueChange={(value) => setMode(value as ModeFilter)}>
              <SelectTrigger className="h-9 w-[140px] rounded-lg">
                <SelectValue placeholder="Mode" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All modes</SelectItem>
                <SelectItem value={INTERVIEW_MODE.VIDEO_CALL}>Video</SelectItem>
                <SelectItem value={INTERVIEW_MODE.PHONE}>Phone</SelectItem>
                <SelectItem value={INTERVIEW_MODE.IN_PERSON}>In person</SelectItem>
              </SelectContent>
            </Select>
            <Select
              value={dateFilter}
              onValueChange={(value) => {
                setDateFilter(value as DateFilter);
                if (value !== "custom") setCustomDate("");
              }}
            >
              <SelectTrigger className="h-9 w-[140px] rounded-lg">
                <SelectValue placeholder="Date" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All dates</SelectItem>
                <SelectItem value="today">Today</SelectItem>
                <SelectItem value="week">This week</SelectItem>
                <SelectItem value="custom">Custom date</SelectItem>
              </SelectContent>
            </Select>
            {dateFilter === "custom" ? (
              <input
                type="date"
                value={customDate}
                onChange={(event) => setCustomDate(event.target.value)}
                className="h-9 rounded-lg border border-border bg-card px-2.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-primary"
              />
            ) : null}
          </div>
        </div>

        <p className="text-xs text-muted-foreground">
          <span className="font-semibold text-foreground">{visible.length}</span>
          {" "}
          {visible.length === 1 ? "interview" : "interviews"}
        </p>

        {error ? (
          <EmptyState
            icon={CalendarClock}
            title="Could not load interviews"
            description={error}
            action={{ label: "Try again", onClick: () => void load() }}
          />
        ) : visible.length === 0 ? (
          <EmptyState
            icon={CalendarClock}
            title={interviews.length === 0 ? "No interviews scheduled" : "No matches"}
            description={
              interviews.length === 0
                ? "Choose a learner above to schedule the first interview."
                : "Try another status, mode, date, or search."
            }
            action={interviews.length > 0
              ? {
                label: "Clear filters",
                onClick: () => {
                  setFilter("upcoming");
                  setMode("all");
                  setDateFilter("all");
                  setCustomDate("");
                  setQuery("");
                },
              }
              : undefined}
          />
        ) : (
          <div className="overflow-x-auto rounded-xl border border-border/80 bg-card">
            <table className="min-w-[860px] w-full text-left text-sm">
              <thead>
                <tr className="border-b border-border/80 bg-muted/30 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                  <th className="px-3 py-2.5 font-semibold">Candidate</th>
                  <th className="px-3 py-2.5 font-semibold">Date & Time</th>
                  <th className="px-3 py-2.5 font-semibold">Duration</th>
                  <th className="px-3 py-2.5 font-semibold">Interview Mode</th>
                  <th className="px-3 py-2.5 font-semibold">Status</th>
                  <th className="px-3 py-2.5 text-right font-semibold">Actions</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((interview) => {
                  const displayStatus = resolveInterviewDisplayStatus(interview);
                  const phase = interviewListPhase(displayStatus);
                  const href = interviewMeetingHref(interview.locationOrLink);
                  const linkPresentation = interviewMeetingLinkPresentation(displayStatus);
                  const invalidLink =
                    interview.mode === INTERVIEW_MODE.VIDEO_CALL
                    && Boolean(interview.locationOrLink.trim())
                    && !href
                    && isInvalidMeetingUrl(interview.locationOrLink);
                  const canManage = phase === "upcoming";
                  const mail = emailLabel(interview.emailStatus);
                  const showEmail =
                    Boolean(mail)
                    && (
                      filter === "email"
                      || interview.emailStatus === "failed"
                      || (phase === "upcoming" && interview.emailStatus !== "sent")
                    );

                  return (
                    <tr key={interview.id} className="border-b border-border/60 last:border-0 hover:bg-muted/20">
                      <td className="px-3 py-2.5">
                        <button
                          type="button"
                          onClick={() => navigate(`/recruiter/candidate/${interview.candidateUserId}`)}
                          className="flex min-w-0 items-center gap-2.5 text-left"
                        >
                          <CandidateAvatar
                            name={interview.candidateName}
                            avatarUrl={avatarByCandidate.get(interview.candidateUserId)}
                            className="h-8 w-8 ring-1 ring-border/70"
                          />
                          <span className="text-sm font-semibold text-foreground hover:text-primary hover:underline">
                            {interview.candidateName}
                          </span>
                        </button>
                      </td>
                      <td className="px-3 py-2.5 text-xs text-muted-foreground">
                        {formatInterviewDateTime(interview.scheduledAt, interview.timeZone)}
                      </td>
                      <td className="px-3 py-2.5 text-xs text-muted-foreground">
                        {formatInterviewDuration(interview.durationMinutes)}
                      </td>
                      <td className="px-3 py-2.5 text-xs text-muted-foreground">
                        {INTERVIEW_MODE_LABELS[interview.mode]}
                        {invalidLink ? (
                          <span className="mt-1 flex items-center gap-1 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                            <AlertTriangle className="h-3 w-3" />
                            Invalid meeting URL
                          </span>
                        ) : null}
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex flex-wrap gap-1">
                          <StatusChip tone={interviewDisplayStatusChipTone(displayStatus)}>
                            {interviewDisplayStatusLabel(displayStatus)}
                          </StatusChip>
                          {showEmail ? (
                            <StatusChip
                              tone={
                                interview.emailStatus === "sent"
                                  ? "success"
                                  : interview.emailStatus === "failed"
                                    ? "danger"
                                    : "warning"
                              }
                            >
                              {mail}
                            </StatusChip>
                          ) : null}
                        </div>
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex items-center justify-end gap-1.5">
                          {href && linkPresentation === "join" ? (
                            <Button size="sm" variant="outline" className="h-8 rounded-lg px-2.5 text-xs" asChild>
                              <a href={href} target="_blank" rel="noreferrer">
                                <Video className="mr-1 h-3.5 w-3.5" />
                                Join Meeting
                              </a>
                            </Button>
                          ) : null}
                          {href && linkPresentation === "archive" ? (
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-8 rounded-lg px-2.5 text-xs text-muted-foreground"
                              asChild
                            >
                              <a href={href} target="_blank" rel="noreferrer">
                                Meeting Link
                              </a>
                            </Button>
                          ) : null}
                          {invalidLink && canManage ? (
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-8 rounded-lg px-2.5 text-xs"
                              onClick={() => {
                                setCorrectingId(interview.id);
                                setCorrectionValue("");
                              }}
                            >
                              Fix link
                            </Button>
                          ) : null}
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button
                                size="sm"
                                variant="ghost"
                                className="h-8 w-8 rounded-lg p-0"
                                aria-label="Interview actions"
                                disabled={busyId === interview.id}
                              >
                                <MoreHorizontal className="h-4 w-4" />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className="w-48">
                              <DropdownMenuItem onClick={() => setDetailsId(interview.id)}>
                                View details
                              </DropdownMenuItem>
                              <DropdownMenuItem onClick={() => void copyMeetingLink(interview)}>
                                <Copy className="mr-2 h-3.5 w-3.5" />
                                Copy meeting link
                              </DropdownMenuItem>
                              {canManage ? (
                                <DropdownMenuItem
                                  disabled={busyId === interview.id}
                                  onClick={() => void sendEmail(interview.id)}
                                >
                                  <Mail className="mr-2 h-3.5 w-3.5" />
                                  {interview.emailStatus === "sent" ? "Resend invitation" : "Send invitation email"}
                                </DropdownMenuItem>
                              ) : null}
                              {invalidLink && canManage ? (
                                <DropdownMenuItem
                                  onClick={() => {
                                    setCorrectingId(interview.id);
                                    setCorrectionValue("");
                                  }}
                                >
                                  Correct meeting link
                                </DropdownMenuItem>
                              ) : null}
                              {canManage ? (
                                <>
                                  <DropdownMenuSeparator />
                                  <DropdownMenuItem
                                    className="text-destructive focus:text-destructive"
                                    onClick={() => setCancellingId(interview.id)}
                                  >
                                    Cancel interview
                                  </DropdownMenuItem>
                                </>
                              ) : null}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {pickerCandidate ? (
        <ScheduleInterviewDialog
          open={scheduleOpen}
          onOpenChange={setScheduleOpen}
          candidateId={pickerCandidate.id}
          candidateName={pickerCandidate.name}
          onScheduled={() => void load(true)}
        />
      ) : null}

      <Dialog open={Boolean(detailsInterview)} onOpenChange={(open) => { if (!open) setDetailsId(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Interview details</DialogTitle>
            <DialogDescription>
              {detailsInterview ? formatInterviewDateTime(detailsInterview.scheduledAt, detailsInterview.timeZone) : null}
            </DialogDescription>
          </DialogHeader>
          {detailsInterview ? (
            <div className="space-y-3 text-sm">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Candidate</p>
                <button
                  type="button"
                  className="mt-0.5 font-semibold text-primary hover:underline"
                  onClick={() => {
                    setDetailsId(null);
                    navigate(`/recruiter/candidate/${detailsInterview.candidateUserId}`);
                  }}
                >
                  {detailsInterview.candidateName}
                </button>
                <p className="text-xs text-muted-foreground">{detailsInterview.candidateEmail}</p>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Mode</p>
                  <p className="mt-0.5">{INTERVIEW_MODE_LABELS[detailsInterview.mode]}</p>
                </div>
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Duration</p>
                  <p className="mt-0.5">{formatInterviewDuration(detailsInterview.durationMinutes)}</p>
                </div>
              </div>
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                  {detailsInterview.mode === INTERVIEW_MODE.VIDEO_CALL ? "Meeting link" : "Location / dial-in"}
                </p>
                {interviewMeetingHref(detailsInterview.locationOrLink) ? (
                  <a
                    href={interviewMeetingHref(detailsInterview.locationOrLink)!}
                    target="_blank"
                    rel="noreferrer"
                    className="mt-0.5 break-all text-xs font-medium text-primary hover:underline"
                  >
                    {detailsInterview.locationOrLink}
                  </a>
                ) : isInvalidMeetingUrl(detailsInterview.locationOrLink) ? (
                  <p className="mt-0.5 flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-300">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    Invalid meeting URL stored. Correct it before joining.
                  </p>
                ) : (
                  <p className="mt-0.5 break-all text-xs text-muted-foreground">{detailsInterview.locationOrLink || "—"}</p>
                )}
              </div>
              {detailsInterview.notes ? (
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Notes</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">{detailsInterview.notes}</p>
                </div>
              ) : null}
              <div className="flex flex-wrap gap-1.5">
                {(() => {
                  const detailsStatus = resolveInterviewDisplayStatus(detailsInterview);
                  return (
                    <StatusChip tone={interviewDisplayStatusChipTone(detailsStatus)}>
                      {interviewDisplayStatusLabel(detailsStatus)}
                    </StatusChip>
                  );
                })()}
                {emailLabel(detailsInterview.emailStatus) ? (
                  <StatusChip
                    tone={
                      detailsInterview.emailStatus === "sent"
                        ? "success"
                        : detailsInterview.emailStatus === "failed"
                          ? "danger"
                          : "warning"
                    }
                  >
                    {emailLabel(detailsInterview.emailStatus)}
                  </StatusChip>
                ) : null}
              </div>
            </div>
          ) : null}
          <DialogFooter className="gap-2 sm:gap-0">
            {detailsInterview && interviewMeetingHref(detailsInterview.locationOrLink) ? (
              (() => {
                const detailsStatus = resolveInterviewDisplayStatus(detailsInterview);
                const presentation = interviewMeetingLinkPresentation(detailsStatus);
                const href = interviewMeetingHref(detailsInterview.locationOrLink)!;
                if (presentation === "hide") return null;
                if (presentation === "archive") {
                  return (
                    <Button variant="ghost" className="rounded-lg text-muted-foreground" asChild>
                      <a href={href} target="_blank" rel="noreferrer">
                        Meeting Link
                      </a>
                    </Button>
                  );
                }
                return (
                  <Button variant="outline" className="rounded-lg" asChild>
                    <a href={href} target="_blank" rel="noreferrer">
                      Join Meeting
                    </a>
                  </Button>
                );
              })()
            ) : null}
            {detailsInterview
              && interviewPhase(detailsInterview) === "upcoming"
              && isInvalidMeetingUrl(detailsInterview.locationOrLink) ? (
              <Button
                className="rounded-lg"
                onClick={() => {
                  setCorrectingId(detailsInterview.id);
                  setCorrectionValue("");
                  setDetailsId(null);
                }}
              >
                Correct meeting link
              </Button>
            ) : null}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(correctingInterview)}
        onOpenChange={(open) => {
          if (!open && !busyId) {
            setCorrectingId(null);
            setCorrectionValue("");
          }
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Correct meeting link</DialogTitle>
            <DialogDescription>
              Replace the invalid URL with a real video meeting link for {correctingInterview?.candidateName}.
            </DialogDescription>
          </DialogHeader>
          <input
            value={correctionValue}
            onChange={(event) => setCorrectionValue(event.target.value)}
            placeholder="https://meet.google.com/..."
            className="h-10 w-full rounded-lg border border-border bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-primary"
          />
          <DialogFooter>
            <Button
              variant="outline"
              className="rounded-lg"
              disabled={Boolean(busyId)}
              onClick={() => {
                setCorrectingId(null);
                setCorrectionValue("");
              }}
            >
              Cancel
            </Button>
            <Button
              className="rounded-lg"
              disabled={!correctionValue.trim() || Boolean(busyId)}
              onClick={() => void saveCorrection()}
            >
              {busyId === correctingId ? "Saving…" : "Save link"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDestructiveDialog
        open={Boolean(cancellingId)}
        onOpenChange={(open) => {
          if (!open && !busyId) setCancellingId(null);
        }}
        title="Cancel this interview?"
        description="The learner will receive an email that this interview has been cancelled."
        confirmLabel="Cancel interview"
        cancelLabel="Keep interview"
        loading={Boolean(busyId)}
        onConfirm={confirmCancel}
      />
    </RecruiterWorkspaceShell>
  );
}
