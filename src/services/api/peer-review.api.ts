/**
 * Peer review API — projects, contributors, invites, stats.
 */
import { tryApiRequest, apiRequest, isApiEnabled } from "./client";
import type { PeerReview, ProjectContributor } from "@/lib/sijil-data";
import type { PeerReviewProject } from "@/lib/db/peer-review-page";
import { resolvePeerReviewDate } from "@/lib/peer-review-date";

export interface PeerReviewStatsApi {
  totalReviews: number;
  contextVerified: number;
  imported: number;
  fromSIJILForm: number;
  highTrust: number;
  pendingInvites: number;
}

export interface PeerReviewContributorApi extends ProjectContributor {
  verified: boolean;
  reviewStatus: string;
  reviewId?: string;
  inviteId?: string;
}

function mapReview(row: Record<string, unknown>): PeerReview {
  return {
    id: row.id as string,
    reviewerName: row.reviewerName as string,
    reviewerRole: row.reviewerRole as PeerReview["reviewerRole"],
    source: row.source as PeerReview["source"],
    origin: row.origin as PeerReview["origin"],
    skill: row.skill as string,
    projectId: row.projectId as string | undefined,
    projectName: row.projectName as string | undefined,
    evidenceLabel: row.evidenceLabel as string,
    evidenceUrl: row.evidenceUrl as string | undefined,
    rating: row.rating as PeerReview["rating"],
    comment: row.comment as string,
    recommendation: row.recommendation as PeerReview["recommendation"],
    date: resolvePeerReviewDate(row),
    contextStatus: row.contextStatus as PeerReview["contextStatus"],
    contributorVerification: row.contributorVerification as PeerReview["contributorVerification"],
    trustWeight: row.trustWeight as PeerReview["trustWeight"],
    imported: row.imported as boolean,
  };
}

export async function getPeerReviewProjectsApi(): Promise<PeerReviewProject[] | null> {
  return tryApiRequest<PeerReviewProject[]>("/peer-review/projects");
}

export async function getPeerReviewContributorsApi(
  projectId: string,
): Promise<PeerReviewContributorApi[] | null> {
  return tryApiRequest<PeerReviewContributorApi[]>(`/peer-review/project/${encodeURIComponent(projectId)}/contributors`);
}

export async function createPeerReviewInviteApi(
  input: {
    projectId: string;
    contributorId: string;
    skillId: string;
    contributorEmail: string;
    resend?: boolean;
    inviteId?: string;
  },
  onError?: (message: string) => void,
): Promise<{
  inviteId: string;
  token: string;
  reviewLink: string;
  status: string;
  emailDeliveryStatus?: "pending" | "sent" | "failed" | "not_sent" | "unknown";
  importedReviewId?: string;
  alreadyReviewed?: boolean;
} | null> {
  if (isApiEnabled()) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30_000);
    try {
      return await apiRequest("/peer-review/invite", {
        method: "POST",
        body: JSON.stringify(input),
        signal: controller.signal,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not create review invitation";
      const timedOut = err instanceof Error && (err.name === "AbortError" || /aborted|timeout/i.test(message));
      if (onError) {
        onError(timedOut
          ? "The request timed out. Refresh this page before trying again so an existing invitation is not emailed twice."
          : message);
      }
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  if (onError) onError("Contributor invitations require the backend so the public GitHub profile email can be confirmed.");
  return null;
}

export async function resendPeerReviewInvitationApi(
  invitationId: string,
  source: "peer" | "request" | "legacy",
  onError?: (message: string) => void,
): Promise<{
  inviteId: string;
  token: string;
  reviewLink: string;
  status: string;
  emailDeliveryStatus?: "pending" | "sent" | "failed" | "not_sent" | "unknown";
  viaFallback?: boolean;
} | null> {
  if (!isApiEnabled()) {
    if (onError) onError("Resend requires the backend so the public GitHub profile email can be confirmed.");
    return null;
  }
  try {
    return await apiRequest(`/peer-review/invitations/${encodeURIComponent(invitationId)}/resend`, {
      method: "POST",
      body: JSON.stringify({ source }),
    });
  } catch (err) {
    if (onError && err instanceof Error) onError(err.message);
    return null;
  }
}

export async function submitPeerReviewApi(input: {
  token: string;
  rating?: number;
  feedback: string;
  recommendation: string;
}): Promise<PeerReview> {
  const row = await apiRequest<Record<string, unknown>>("/peer-review/submit", {
    method: "POST",
    body: JSON.stringify(input),
  });
  return mapReview(row);
}

export async function getPeerReviewStatsApi(): Promise<PeerReviewStatsApi | null> {
  return tryApiRequest<PeerReviewStatsApi>("/peer-review/stats");
}

export async function getPeerReviewInviteByTokenApi(
  token: string,
): Promise<Record<string, unknown> | null> {
  return tryApiRequest<Record<string, unknown>>(`/peer-review/invite/${encodeURIComponent(token)}`);
}

export async function getPeerReviewsApi(): Promise<PeerReview[] | null> {
  const rows = await tryApiRequest<Record<string, unknown>[]>("/peer-review/reviews");
  if (!rows) return null;
  return rows.map(mapReview);
}
