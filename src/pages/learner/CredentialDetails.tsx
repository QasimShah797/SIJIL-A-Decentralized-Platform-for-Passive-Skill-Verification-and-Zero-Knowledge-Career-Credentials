import { ZKP_UI_ENABLED } from "@/lib/zkp-ui";
import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { AppShell } from "@/components/sijil/AppShell";
import { PageHeader } from "@/components/sijil/PageHeader";
import { StatusBadge } from "@/components/sijil/StatusBadge";
import { FieldRow } from "@/components/sijil/FieldRow";
import { PageSkeleton } from "@/components/sijil/SkeletonLoader";
import { EmptyState } from "@/components/sijil/EmptyState";
import { StubControl } from "@/components/sijil/StubControl";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { ArrowLeft, Share2, ShieldCheck, FileText, Github, BookOpen, FileUp, MessageSquare, ExternalLink } from "lucide-react";
import { useCredentials } from "@/hooks/useLearnerData";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { mapWalletAnchorStatus, shareShowsVerified } from "@/lib/ledger-status";
import { displayCredentialIssuer } from "@/lib/display-credential-issuer";
import { fetchLedgerHistory, verifyCredentialLedgerApi, type LedgerHistoryEntry, type LedgerVerifyResult } from "@/services/api/ledger.api";

type RepoEvidence = {
  id: string;
  repo_name: string;
  full_name: string;
  github_url: string;
  primary_language: string | null;
  last_updated: string | null;
};

function tokensFromSkill(skill: string): string[] {
  return skill.split(/\s*[+&/]\s*/).map((s) => s.trim()).filter(Boolean);
}

function languageMatches(lang: string | null, skillTokens: string[]): boolean {
  if (!lang) return false;
  const l = lang.toLowerCase();
  return skillTokens.some((t) => {
    const n = t.toLowerCase();
    return n === l || n.includes(l) || l.includes(n.split(/[ .]/)[0]);
  });
}

export default function CredentialDetails() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const { credentials, loading, refresh } = useCredentials();
  const c = credentials.find((x) => x.id === decodeURIComponent(id || ""));
  const [repoEvidence, setRepoEvidence] = useState<RepoEvidence[]>([]);
  const [ledgerResult, setLedgerResult] = useState<LedgerVerifyResult | null>(null);
  const [history, setHistory] = useState<LedgerHistoryEntry[] | null>(null);
  const [historyAvailable, setHistoryAvailable] = useState<boolean | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const fabricPending = (c?.ledgerAnchorStatus ?? c?.anchorStatus) === "pending"
    || (c?.ledgerAnchorStatus ?? c?.anchorStatus) === "failed"
    || (c?.ledgerAnchorStatus ?? c?.anchorStatus) === "revocation_pending"
    || ledgerResult?.status === "pending_anchor";

  useEffect(() => {
    if (!user || !c) return;
    (async () => {
      const { data } = await supabase
        .from("github_repos")
        .select("id, repo_name, full_name, github_url, primary_language, last_updated")
        .eq("user_id", user.id);
      const tokens = tokensFromSkill(c.skill);
      setRepoEvidence((data ?? []).filter((r) => languageMatches(r.primary_language, tokens)));
    })();
  }, [user, c?.skill]);

  const refreshLedger = async () => {
    if (!c) return;
    setRefreshing(true);
    try {
      await refresh();
      const [verification, chainHistory] = await Promise.all([
        verifyCredentialLedgerApi(c.id),
        fetchLedgerHistory(c.id),
      ]);
      setLedgerResult(verification);
      setHistory(chainHistory?.entries ?? null);
      setHistoryAvailable(chainHistory?.available ?? false);
    } finally {
      setRefreshing(false);
    }
  };

  useEffect(() => {
    if (!c) return;
    void refreshLedger();
  }, [c?.id]);

  useEffect(() => {
    if (!c || !fabricPending) return;
    const timer = window.setInterval(() => {
      void refreshLedger();
    }, 12_000);
    return () => window.clearInterval(timer);
  }, [c?.id, fabricPending]);

  if (loading) {
    return (
      <AppShell role="learner">
        <PageSkeleton rows={4} />
      </AppShell>
    );
  }

  if (!c) {
    return (
      <AppShell role="learner">
        <EmptyState
          icon={FileText}
          title="Credential not found"
          description="This credential is not in your wallet."
          action={{ label: "Back to wallet", onClick: () => navigate("/learner/wallet") }}
        />
      </AppShell>
    );
  }

  const totalSupporting = repoEvidence.length;
  const anchorBadge = mapWalletAnchorStatus(
    ledgerResult?.status === "verified" || c.anchorStatus === "anchored" || c.ledgerAnchorStatus === "anchored"
      ? "anchored"
      : ledgerResult?.status === "revoked"
        ? "revoked"
        : ledgerResult?.status === "pending_anchor"
          ? "pending"
          : ledgerResult?.checks?.anchor === "hash_mismatch"
            ? "hash_mismatch"
            : ledgerResult?.status === "ledger_unavailable"
              ? "unavailable"
              : c.ledgerAnchorStatus ?? c.anchorStatus,
  );
  const blockchainConfirmed = shareShowsVerified({
    ledgerStatus: ledgerResult?.status ?? null,
    detail: ledgerResult?.detail,
    reason: ledgerResult?.reason,
    zkp: ledgerResult?.checks?.zkp,
  });

  return (
    <AppShell role="learner">
      <PageHeader
        title="Credential Details"
        description="Full record of why this credential exists, its supporting evidence, and its technical metadata."
        actions={
          <>
            <Button variant="outline" onClick={() => navigate("/learner/wallet")}><ArrowLeft className="h-4 w-4 mr-1.5" />Back to wallet</Button>
            <Button variant="outline" onClick={() => navigate(`/learner/credential/${encodeURIComponent(c.id)}/proof`)}><ShieldCheck className="h-4 w-4 mr-1.5" />View proof</Button>
            <Button onClick={() => navigate(`/learner/credential/${encodeURIComponent(c.id)}/share`)}><Share2 className="h-4 w-4 mr-1.5" />Share</Button>
          </>
        }
      />

      <Card className="overflow-hidden mb-6">
        <div className="credential-card text-primary-foreground p-6">
          <div className="flex items-start justify-between gap-6">
            <div className="min-w-0">
              <div className="text-xs opacity-70 mono truncate">{c.id}</div>
              <h2 className="text-2xl font-semibold mt-1">{c.name}</h2>
              <div className="text-sm opacity-80 mt-1">Issued by {displayCredentialIssuer({ issuerName: c.issuer, issuerDid: c.issuerDid })}</div>
              <div className="flex flex-wrap gap-1.5 mt-3">
                {c.type.map((t) => (
                  <span key={t} className="text-[11px] mono px-2 py-0.5 rounded bg-primary-foreground/10 border border-primary-foreground/15">{t}</span>
                ))}
              </div>
            </div>
            <div className="flex flex-col items-end gap-2">
              <StatusBadge variant={blockchainConfirmed ? "verified" : ledgerResult?.status === "verified" && ledgerResult.checks?.zkp === "not_checked" ? "warning" : "neutral"} icon={<ShieldCheck className="h-3 w-3" />}>
                {blockchainConfirmed
                  ? "Blockchain confirmed"
                  : ledgerResult?.status === "verified" && ledgerResult.checks?.zkp === "not_checked"
                    ? ZKP_UI_ENABLED ? "Record matches. Privacy proof not checked" : "Record matches. Verification incomplete"
                    : ledgerResult?.status === "ledger_unavailable"
                      ? "Blockchain not checked"
                      : "Not blockchain-verified"}
              </StatusBadge>
              <StatusBadge variant={c.attestation === "Approved" ? "verified" : "info"}>Attestation: {c.attestation}</StatusBadge>
              {anchorBadge ? (
                <StatusBadge variant={anchorBadge.variant}>
                  {anchorBadge.label}
                </StatusBadge>
              ) : null}
            </div>
          </div>
        </div>
      </Card>

      <div className="grid lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 space-y-6">
          <Section title="Credential overview">
            <FieldRow label="id" value={c.id} mono hint="Globally unique URN identifying this credential." />
            <FieldRow label="type" value={c.type.join(", ")} mono />
            <FieldRow label="issuer" value={c.issuer} />
            <FieldRow label="issuer DID" value={c.issuerDid} mono hint="Used to resolve and verify the issuer's signing key." />
            <FieldRow label="validFrom" value={c.validFrom} mono />
            <FieldRow
              label="learner DID"
              value={c.holderDid.length > 28 ? `${c.holderDid.slice(0, 18)}…${c.holderDid.slice(-8)}` : c.holderDid}
              mono
              hint="Privacy-safe display of the holder DID bound at issuance."
            />
            <FieldRow label="related skill" value={c.skill} />
            <FieldRow
              label="credential status"
              value={c.verification === "Revoked" || /revok/i.test(String(c.attestation)) ? "Revoked" : "Issued"}
            />
          </Section>

          <Section title="Supporting records">
            {repoEvidence.length === 0 ? (
              <EmptyState
                icon={Github}
                title="No linked evidence yet"
                description={`Sync GitHub to link repositories matching ${c.skill}.`}
                className="border-0 bg-transparent py-4"
              />
            ) : (
              <div>
                <div className="text-[11px] uppercase tracking-wider text-muted-foreground mb-1">
                  GitHub repositories matched to {c.skill} ({repoEvidence.length})
                </div>
                {repoEvidence.map((r) => (
                  <div key={r.id} className="flex items-center gap-3 py-2.5 border-b last:border-0 border-border/60">
                    <div className="h-9 w-9 rounded-md bg-secondary flex items-center justify-center">
                      <Github className="h-4 w-4" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <a href={r.github_url} target="_blank" rel="noreferrer" className="text-sm font-medium hover:underline inline-flex items-center gap-1 truncate">
                        {r.repo_name}
                        <ExternalLink className="h-3 w-3 opacity-60" />
                      </a>
                      <div className="text-xs text-muted-foreground truncate">
                        {r.full_name} · {r.primary_language ?? "Language not detected"}
                        {r.last_updated && ` · Updated ${new Date(r.last_updated).toLocaleDateString()}`}
                      </div>
                    </div>
                    <StatusBadge variant="verified">Evidence Linked</StatusBadge>
                  </div>
                ))}
              </div>
            )}
          </Section>

          <Section title="Reviews & endorsements">
            <div className="sample-preview-watermark space-y-0">
              <Endorsement who="Dr. S. Aslam" role="Mentor" text={`Demonstrated solid grasp of ${c.skill} concepts and applied practice.`} />
              <Endorsement who="A. Raza" role="Teacher" text="Consistently strong submissions across the module." />
            </div>
            <div className="text-xs text-muted-foreground pt-1">Review count = 3 · sample preview data</div>
          </Section>

          <Section title="Linked assessment records">
            <Assessment title={`${c.skill} Skill Check`} date="19 Apr 2026" />
            <Assessment title="Practical Task Quiz" date="14 Apr 2026" />
          </Section>
        </div>

        <div className="space-y-6">
          <Section title="Blockchain record">
            <FieldRow label="credential id" value={c.id} mono />
            <FieldRow label="issued" value={c.validFrom} mono />
            <FieldRow label="transaction id" value={ledgerResult?.anchorTxId ?? c.anchorTxId ?? "Not anchored yet"} mono />
            <FieldRow label="verification" value={ledgerResult?.reason ?? ledgerResult?.status ?? "Not checked yet"} mono />
            <FieldRow
              label="history"
              value={historyAvailable === false
                ? "Ledger history is unavailable"
                : history && history.length > 0
                  ? history.map((entry) => `${entry.timestamp} ${entry.status ?? "update"} ${entry.txId}`).join("\n")
                  : "No ledger history returned"}
              mono
            />
            <Button variant="outline" className="mt-3" disabled={refreshing} onClick={() => void refreshLedger()}>
              {refreshing ? "Checking ledger…" : "Refresh verification"}
            </Button>
          </Section>

          <Section title="Credential metadata">
            <FieldRow label="credentialSchema" value="https://schemas.sijil.dev/achievement/v2.json" mono />
            <FieldRow label="credentialStatus" value="StatusList2021Entry · index 142" mono hint="Revocation reference using a status list entry." />
            <FieldRow label="proof" value="DataIntegrityProof (eddsa-2022)" mono />
            <FieldRow label="evidence" value={`${totalSupporting} supporting records`} />
            <FieldRow label="alignment" value="Open Badges 3.0 → Achievement" mono />
            <FieldRow label="criteria" value="Pass practical + 3 supporting records + attestation" />
          </Section>

          <Card>
            <CardContent className="p-4 space-y-2">
              <StubControl
                label="Export as VC JSON-LD"
                reason="Verifiable Credential export will be available in a future wallet release."
                className="w-full justify-start"
              />
              <Button variant="outline" className="w-full justify-start" onClick={() => navigate(`/learner/credential/${encodeURIComponent(c.id)}/proof`)}>
                <ShieldCheck className="h-4 w-4 mr-2" />View proof
              </Button>
              <Button className="w-full justify-start" onClick={() => navigate(`/learner/credential/${encodeURIComponent(c.id)}/share`)}>
                <Share2 className="h-4 w-4 mr-2" />Share with selective disclosure
              </Button>
            </CardContent>
          </Card>
        </div>
      </div>
    </AppShell>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Card>
      <CardHeader><CardTitle className="text-base">{title}</CardTitle></CardHeader>
      <CardContent className="pt-0">{children}</CardContent>
    </Card>
  );
}

function Evidence({ icon: Icon, title, sub }: any) {
  return (
    <div className="flex items-center gap-3 py-2.5 border-b last:border-0 border-border/60">
      <div className="h-9 w-9 rounded-md bg-secondary flex items-center justify-center">
        <Icon className="h-4 w-4" />
      </div>
      <div className="flex-1">
        <div className="text-sm font-medium">{title}</div>
        <div className="text-xs text-muted-foreground">{sub}</div>
      </div>
      <StatusBadge variant="info">Linked</StatusBadge>
    </div>
  );
}

function Endorsement({ who, role, text }: { who: string; role: string; text: string }) {
  return (
    <div className="flex gap-3 py-2.5 border-b last:border-0 border-border/60">
      <MessageSquare className="h-4 w-4 mt-0.5 text-muted-foreground" />
      <div className="flex-1">
        <div className="text-sm"><span className="font-medium">{who}</span> · <span className="text-muted-foreground">{role}</span></div>
        <div className="text-xs text-muted-foreground mt-0.5">{text}</div>
      </div>
    </div>
  );
}

function Assessment({ title, date }: { title: string; date: string }) {
  return (
    <div className="flex items-center justify-between py-2.5 border-b last:border-0 border-border/60">
      <div>
        <div className="text-sm font-medium">{title}</div>
        <div className="text-xs text-muted-foreground">Supporting Assessment Record · {date}</div>
      </div>
      <StatusBadge variant="verified">Completed</StatusBadge>
    </div>
  );
}
