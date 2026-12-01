import type { CandidateView } from "@/lib/db/candidates";

export type RecruiterVerificationStatus =
  | "verified"
  | "partially_verified"
  | "pending"
  | "not_verified"
  | "unavailable";

export type RecruiterVerificationDisplay = {
  key: RecruiterVerificationStatus;
  label: string;
  tooltip: string;
  tone: "success" | "warning" | "muted" | "danger";
};

/**
 * Maps directory attestation (from disclosed verification fields) to recruiter-facing labels.
 * Never upgrades to Verified without an Approved attestation (or confirmed private ZKP when enabled).
 */
export function recruiterVerificationDisplay(
  candidate: Pick<CandidateView, "attestation" | "credentialCount">,
  options?: { treatConfirmedZkpAsVerified?: boolean; confirmedPrivateResults?: number },
): RecruiterVerificationDisplay {
  const credentials = candidate.credentialCount ?? 0;
  if (options?.treatConfirmedZkpAsVerified && (options.confirmedPrivateResults ?? 0) > 0) {
    return {
      key: "verified",
      label: "Verified",
      tooltip: "Private zero-knowledge proofs were confirmed for disclosed claims on this share.",
      tone: "success",
    };
  }

  if (credentials <= 0) {
    return {
      key: "not_verified",
      label: "Not Verified",
      tooltip: "No shared credentials are available to assess verification status.",
      tone: "muted",
    };
  }

  switch (candidate.attestation) {
    case "Approved":
      return {
        key: "verified",
        label: "Verified",
        tooltip: "Disclosed credential verification fields report an approved or verified status.",
        tone: "success",
      };
    case "Partial":
      return {
        key: "partially_verified",
        label: "Partial",
        tooltip: "Some shared credentials show verified status while others are pending or incomplete.",
        tone: "warning",
      };
    case "Pending":
      return {
        key: "pending",
        label: "Verification Pending",
        tooltip: "Shared credentials are present, but disclosed verification has not completed yet.",
        tone: "warning",
      };
    default:
      return {
        key: "unavailable",
        label: "Verification Unavailable",
        tooltip: "Verification status could not be determined from the disclosed share data.",
        tone: "muted",
      };
  }
}

export function formatSharedDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(date);
}
