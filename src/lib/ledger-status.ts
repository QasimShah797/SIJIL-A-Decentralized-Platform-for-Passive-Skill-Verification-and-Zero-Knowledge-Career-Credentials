import type { StatusVariant } from "@/components/sijil/StatusBadge";

export type LedgerVerifyStatus =
  | "verified"
  | "tampered"
  | "revoked"
  | "pending_anchor"
  | "ledger_missing"
  | "ledger_unavailable"
  | "evidence_unavailable"
  | "not_found";

export type LedgerVerifyDetail = "legacy_unverified_evidence";

export type LedgerDisplayLabel = LedgerVerifyStatus | LedgerVerifyDetail;

/** Wallet presentation states for live ledger results and recorded anchor metadata. */
export type WalletAnchorStatus =
  | "pending"
  | "anchored"
  | "previously_anchored"
  | "failed"
  | "not_on_ledger"
  | "hash_mismatch"
  | "unavailable"
  | "revocation_pending"
  | "revoked";

export interface LedgerStatusBadge {
  variant: StatusVariant;
  label: LedgerDisplayLabel;
}

export interface WalletAnchorBadge {
  variant: StatusVariant;
  label: string;
}

const LEDGER_STATUS_BADGE: Record<LedgerVerifyStatus, LedgerStatusBadge> = {
  verified: { variant: "verified", label: "verified" },
  tampered: { variant: "destructive", label: "tampered" },
  revoked: { variant: "destructive", label: "revoked" },
  pending_anchor: { variant: "pending", label: "pending_anchor" },
  ledger_missing: { variant: "warning", label: "ledger_missing" },
  ledger_unavailable: { variant: "warning", label: "ledger_unavailable" },
  evidence_unavailable: { variant: "warning", label: "evidence_unavailable" },
  not_found: { variant: "neutral", label: "not_found" },
};

const LEGACY_UNVERIFIED_BADGE: LedgerStatusBadge = {
  variant: "warning",
  label: "legacy_unverified_evidence",
};

const WALLET_ANCHOR_BADGE: Record<WalletAnchorStatus, WalletAnchorBadge> = {
  pending: { variant: "pending", label: "Fabric: anchor pending" },
  anchored: { variant: "verified", label: "Fabric: anchored" },
  previously_anchored: { variant: "warning", label: "Fabric: anchor recorded, live check unavailable" },
  failed: { variant: "destructive", label: "Fabric: anchor failed" },
  not_on_ledger: { variant: "warning", label: "Fabric: not found on ledger" },
  hash_mismatch: { variant: "destructive", label: "Fabric: hash mismatch" },
  unavailable: { variant: "warning", label: "Fabric verification unavailable" },
  revocation_pending: { variant: "pending", label: "Fabric: revocation pending" },
  revoked: { variant: "destructive", label: "Fabric: revoked" },
};

export function isLedgerVerifyStatus(value: string | null | undefined): value is LedgerVerifyStatus {
  return Boolean(value && value in LEDGER_STATUS_BADGE);
}

/** Ledger-backed "Verified" is only true for status `verified` with no legacy-evidence detail. */
export function isLedgerVerified(status: string | null | undefined, detail?: string | null): boolean {
  return status === "verified" && detail !== "legacy_unverified_evidence";
}

/**
 * Public/recruiter "Verified" flag. The API `verified` boolean is ignored so
 * `ledger_unavailable`, `evidence_unavailable`, and `legacy_unverified_evidence`
 * can never render as verified.
 */
export function shareShowsVerified(input: {
  ledgerStatus?: string | null;
  verified?: boolean;
  detail?: string | null;
  reason?: string | null;
  zkp?: string | null;
}): boolean {
  if (input.reason && input.reason !== "valid") return false;
  if (input.zkp === "invalid" || input.zkp === "not_checked") return false;
  return isLedgerVerified(input.ledgerStatus, input.detail);
}

export function mapLedgerStatusToBadge(
  status: string | null | undefined,
  detail?: string | null,
): LedgerStatusBadge {
  if (detail === "legacy_unverified_evidence") {
    return LEGACY_UNVERIFIED_BADGE;
  }
  if (isLedgerVerifyStatus(status)) {
    return LEDGER_STATUS_BADGE[status];
  }
  return LEDGER_STATUS_BADGE.ledger_unavailable;
}

export function mapWalletAnchorStatus(status: string | null | undefined): WalletAnchorBadge | null {
  if (status && status in WALLET_ANCHOR_BADGE) {
    return WALLET_ANCHOR_BADGE[status as WalletAnchorStatus];
  }
  return null;
}

export function walletAnchorDisplayStatus(
  live?: string | null,
  stored?: string | null,
): string | null {
  if (stored === "anchored" && (!live || live === "unavailable" || live === "pending")) {
    return "previously_anchored";
  }
  return live ?? stored ?? null;
}
