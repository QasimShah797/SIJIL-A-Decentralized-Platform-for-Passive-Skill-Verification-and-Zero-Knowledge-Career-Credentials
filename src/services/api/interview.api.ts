/**
 * Recruiter interview scheduling API.
 */
import { apiRequest } from "./client";
import type { ScheduleInterviewInput, ScheduledInterviewView } from "@/lib/interview";

export type { ScheduleInterviewInput, ScheduledInterviewView };

const INTERVIEW_REQUEST_MS = 45_000;

function isAbortError(err: unknown): boolean {
  return (err instanceof DOMException && err.name === "AbortError")
    || (err instanceof Error && (/aborted|AbortError|The user aborted/i.test(err.message) || err.name === "AbortError"));
}

async function interviewRequest<T>(path: string, body: unknown): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), INTERVIEW_REQUEST_MS);
  try {
    return await apiRequest<T>(path, {
      method: "POST",
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (err) {
    if (controller.signal.aborted || isAbortError(err)) {
      throw new Error("The request timed out. Refresh Interviews before trying again so a saved interview is not created twice.");
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/** Prefer the closest scheduled match within ±2 minutes of the requested slot. */
export function findMatchingScheduledInterview(
  rows: ScheduledInterviewView[],
  candidateId: string,
  scheduledAtIso: string,
): ScheduledInterviewView | null {
  const target = Date.parse(scheduledAtIso);
  if (!Number.isFinite(target)) return null;
  const matches = rows
    .filter((row) => row.candidateUserId === candidateId && row.status === "scheduled")
    .map((row) => ({ row, delta: Math.abs(Date.parse(row.scheduledAt) - target) }))
    .filter((item) => Number.isFinite(item.delta) && item.delta <= 120_000)
    .sort((a, b) => a.delta - b.delta || Date.parse(b.row.createdAt) - Date.parse(a.row.createdAt));
  return matches[0]?.row ?? null;
}

export async function scheduleInterviewApi(
  input: ScheduleInterviewInput,
): Promise<ScheduledInterviewView> {
  try {
    return await interviewRequest<ScheduledInterviewView>("/recruiter/interviews", input);
  } catch (err) {
    const timedOut = err instanceof Error && /timed out/i.test(err.message);
    if (!timedOut) throw err;
    // Backend may have saved Meet + interview while SMTP was still running.
    try {
      const rows = await listInterviewsApi(input.candidateId);
      const recovered = findMatchingScheduledInterview(rows, input.candidateId, input.scheduledAt);
      if (recovered) return recovered;
    } catch {
      // Fall through to the original timeout error.
    }
    throw err;
  }
}

export async function listMyInterviewsApi(): Promise<ScheduledInterviewView[]> {
  return apiRequest<ScheduledInterviewView[]>("/learner/interviews");
}

export async function listInterviewsApi(candidateId?: string): Promise<ScheduledInterviewView[]> {
  const params = new URLSearchParams();
  if (candidateId) params.set("candidateId", candidateId);
  const qs = params.toString();
  return apiRequest<ScheduledInterviewView[]>(`/recruiter/interviews${qs ? `?${qs}` : ""}`);
}

export async function cancelInterviewApi(interviewId: string): Promise<ScheduledInterviewView> {
  return apiRequest<ScheduledInterviewView>(
    `/recruiter/interviews/${encodeURIComponent(interviewId)}/cancel`,
    { method: "POST" },
  );
}

export async function resendInterviewEmailApi(interviewId: string): Promise<ScheduledInterviewView> {
  return interviewRequest<ScheduledInterviewView>(
    `/recruiter/interviews/${encodeURIComponent(interviewId)}/resend-email`,
    {},
  );
}

export async function updateInterviewLocationApi(
  interviewId: string,
  locationOrLink: string,
): Promise<ScheduledInterviewView> {
  return apiRequest<ScheduledInterviewView>(
    `/recruiter/interviews/${encodeURIComponent(interviewId)}/location`,
    { method: "POST", body: JSON.stringify({ locationOrLink }) },
  );
}
