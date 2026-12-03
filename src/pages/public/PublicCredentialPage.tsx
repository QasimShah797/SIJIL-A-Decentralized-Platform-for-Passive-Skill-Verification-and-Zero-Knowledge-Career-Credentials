import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { PublicLinkDisclosure } from "@/components/wallet/ShareDisclosureScreens";
import type { PublicEvidenceCategory } from "@/services/api/wallet.api";
import { ShareRevokedState, ShareUnavailableState } from "@/components/public/ShareRevokedState";
import { PublicSurfaceLayout } from "@/components/sijil/PublicSurfaceLayout";
import { PageSkeleton } from "@/components/sijil/SkeletonLoader";
import type { PublicCredentialResponse } from "@/lib/public-credential";
import { getPublicCredentialApi } from "@/services/api/public-credential.api";

export default function PublicCredentialPage() {
  const { shareToken } = useParams();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [credential, setCredential] = useState<PublicCredentialResponse | null>(null);

  useEffect(() => {
    if (!shareToken) {
      setLoading(false);
      setError("missing");
      return;
    }
    let active = true;
    setLoading(true);
    setError(null);
    setCredential(null);
    getPublicCredentialApi(shareToken)
      .then((next) => {
        if (active) setCredential(next);
      })
      .catch(() => {
        if (active) setError("missing");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [shareToken]);

  const payload = credential?.webView?.disclosedPayload;
  const summary = payload?.publicCredential as {
    title?: string; issuedAt?: string; credentialId?: string; evidence?: PublicEvidenceCategory[];
  } | undefined;
  const signature = payload?.issuerSignatureStatus;
  const evidence = summary?.evidence ?? [];
  const anchorStatus = credential?.ledgerStatus === "verified" ? "anchored"
    : credential?.ledgerStatus === "pending_anchor" ? "pending"
    : credential?.ledgerStatus === "ledger_missing" ? "not_on_ledger"
    : credential?.ledgerStatus === "ledger_unavailable" ? "unavailable"
    : null;

  return (
    <PublicSurfaceLayout accent="strong">
      <div className="mx-auto max-w-[92rem] px-4 py-8 sm:px-6 lg:px-8">
        {loading ? (
          <PageSkeleton rows={4} />
        ) : error === "missing" || !credential ? (
          <ShareUnavailableState status="missing" />
        ) : credential.status === "revoked" ? (
          <ShareRevokedState />
        ) : credential.status === "expired" ? (
          <ShareUnavailableState status="expired" />
        ) : credential.status === "invalid" ? (
          <ShareUnavailableState status="invalid" />
        ) : credential.webView ? (
          <PublicLinkDisclosure
            readOnly
            skillName={summary?.title ?? "Competency Credential"}
            learnerName={(payload?.learner as { name?: string } | undefined)?.name ?? ""}
            issuedAt={summary?.issuedAt}
            credentialId={summary?.credentialId}
            credentialStatus={credential.ledgerStatus === "tampered" ? "Invalid" : signature === "valid" ? "Active" : "Unconfirmed"}
            issuerSignatureStatus={signature === "valid" || signature === "invalid" ? signature : "unknown"}
            anchorStatus={anchorStatus}
            credentialVerified={credential.verified}
            selectedFields={credential.selectedFields}
            issuedEvidence={evidence}
            publicEvidence={evidence}
          />
        ) : (
          <ShareUnavailableState status="invalid" />
        )}
      </div>
    </PublicSurfaceLayout>
  );
}
