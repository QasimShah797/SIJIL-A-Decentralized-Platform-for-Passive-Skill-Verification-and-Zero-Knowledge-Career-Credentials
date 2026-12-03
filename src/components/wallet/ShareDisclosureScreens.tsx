import { ZKP_UI_ENABLED } from "@/lib/zkp-ui";
import { useId, type ReactNode } from "react";
import { Switch } from "@/components/ui/switch";
import {
  Award,
  ArrowRight,
  CalendarDays,
  Check,
  ClipboardList,
  CodeXml,
  Landmark,
  Eye,
  Github,
  GraduationCap,
  Info,
  Link2,
  Lock,
  Send,
  ShieldCheck,
  UserRound,
  Users,
} from "lucide-react";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import "./share-disclosure.css";
import "./public-link-preview.css";

export type DisclosureFieldId =
  | "learner_name"
  | "competency_name"
  | "timestamps"
  | "github_evidence"
  | "lms_evidence"
  | "practical_task_result"
  | "peer_reviews"
  | "verification_status"
  | "credential_metadata";

export type EvidenceShareMode = "details" | "private" | "omit";

export type EvidenceModes = {
  practical_task_result: EvidenceShareMode;
  github_evidence: EvidenceShareMode;
  lms_evidence: EvidenceShareMode;
  peer_reviews: EvidenceShareMode;
};

export type PrivateResultPreview = {
  claimType: "practical_assessment" | "github_activity" | "moodle_learning" | "peer_review";
  status: "preparing" | "confirmed" | "failed" | "unmet" | "unavailable";
  label: string;
  detailHidden: string;
};

export type DisclosureField = {
  id: DisclosureFieldId;
  label: string;
  description: string;
  icon: ReactNode;
};

export const RECRUITER_DISCLOSURE_FIELDS: DisclosureField[] = [
  { id: "learner_name", label: "Learner Name", description: "Share your name with the recruiter.", icon: <UserRound className="h-4 w-4" /> },
  { id: "competency_name", label: "Competency Title", description: "Share the credential title (e.g., Java Programming).", icon: <Award className="h-4 w-4" /> },
  { id: "timestamps", label: "Issue Date", description: "Share when the credential was issued.", icon: <CalendarDays className="h-4 w-4" /> },
];

export const PUBLIC_DISCLOSURE_FIELDS: DisclosureField[] = [
  { id: "learner_name", label: "Learner Name", description: "", icon: <UserRound className="h-4 w-4" /> },
  { id: "competency_name", label: "Competency Title (e.g., Java Programming)", description: "", icon: <Award className="h-4 w-4" /> },
  { id: "timestamps", label: "Issue Date", description: "", icon: <CalendarDays className="h-4 w-4" /> },
  { id: "verification_status", label: "Digital Signature (Verified)", description: "", icon: <ShieldCheck className="h-4 w-4" /> },
  { id: "credential_metadata", label: "Credential Metadata", description: "", icon: <Link2 className="h-4 w-4" /> },
  { id: "github_evidence", label: "GitHub Evidence (Summary only)", description: "", icon: <Github className="h-4 w-4" /> },
  { id: "lms_evidence", label: "Moodle Learning (Summary only)", description: "", icon: <GraduationCap className="h-4 w-4" /> },
  { id: "practical_task_result", label: "Practical Assessment (Summary only)", description: "", icon: <ClipboardList className="h-4 w-4" /> },
  { id: "peer_reviews", label: "Peer Review (Summary only)", description: "", icon: <Users className="h-4 w-4" /> },
];

export const DEFAULT_RECRUITER_FIELDS: DisclosureFieldId[] = [
  "learner_name",
  "competency_name",
  "timestamps",
];

export const DEFAULT_PUBLIC_FIELDS: DisclosureFieldId[] = [
  "learner_name",
  "competency_name",
  "timestamps",
  "verification_status",
];

export const DEFAULT_EVIDENCE_MODES: EvidenceModes = {
  practical_task_result: "omit",
  github_evidence: "omit",
  lms_evidence: "omit",
  peer_reviews: "omit",
};

export type PeerReviewShareOptions = {
  includeCount: boolean;
  includeFeedback: boolean;
  includeReviewerIdentity: boolean;
};

export const DEFAULT_PEER_REVIEW_SHARE_OPTIONS: PeerReviewShareOptions = {
  includeCount: true,
  includeFeedback: true,
  includeReviewerIdentity: true,
};

export type EvidenceFieldAvailability = {
  present: boolean;
  privateAllowed: boolean;
  privateBlockedReason: string | null;
};

export type EvidenceShareAvailability = Record<keyof EvidenceModes, EvidenceFieldAvailability>;

const ALL_PRESENT_AVAILABILITY: EvidenceShareAvailability = {
  practical_task_result: { present: true, privateAllowed: true, privateBlockedReason: null },
  github_evidence: { present: true, privateAllowed: true, privateBlockedReason: null },
  lms_evidence: { present: true, privateAllowed: true, privateBlockedReason: null },
  peer_reviews: { present: true, privateAllowed: true, privateBlockedReason: null },
};

const EVIDENCE_CARDS: Array<{
  id: keyof EvidenceModes;
  title: string;
  description: string;
  tooltip: string;
  detailsLabel: string;
  icon: ReactNode;
  claimType: PrivateResultPreview["claimType"];
}> = [
  {
    id: "practical_task_result",
    title: "Practical Assessment",
    description: "Hands-on task result",
    tooltip: "Confirm your result without showing your score.",
    detailsLabel: "Share my score",
    icon: <ClipboardList className="h-5 w-5" />,
    claimType: "practical_assessment",
  },
  {
    id: "github_evidence",
    title: "GitHub Activity",
    description: "Coding and project activity",
    tooltip: "Confirm your activity without showing the count.",
    detailsLabel: "Share activity count",
    icon: <Github className="h-5 w-5" />,
    claimType: "github_activity",
  },
  {
    id: "lms_evidence",
    title: "Moodle Learning",
    description: "Course learning and completion",
    tooltip: "Confirm progress without showing details.",
    detailsLabel: "Share completion %",
    icon: <GraduationCap className="h-5 w-5" />,
    claimType: "moodle_learning",
  },
  {
    id: "peer_reviews",
    title: "Peer Review",
    description: "Feedback from peers on your work",
    tooltip: "Confirm reviews without sharing feedback.",
    detailsLabel: "Share reviews",
    icon: <Users className="h-5 w-5" />,
    claimType: "peer_review",
  },
];

function formatDate(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function toggleField(current: string[], id: string): string[] {
  return current.includes(id) ? current.filter((item) => item !== id) : [...current, id];
}

function InfoTip({ text }: { text: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button type="button" className="sd-info-btn" aria-label="More information">
          <Info className="h-3.5 w-3.5" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" className="max-w-[220px] text-xs leading-snug">
        {text}
      </TooltipContent>
    </Tooltip>
  );
}

export function RecruiterShareDisclosure({
  skillName, learnerName, issuer, issuedAt, verified, selectedFields, onChangeFields, evidenceModes, onChangeEvidenceModes,
  peerReviewShareOptions = DEFAULT_PEER_REVIEW_SHARE_OPTIONS, onChangePeerReviewShareOptions,
  evidenceAvailability, evidencePreview, evidenceStatus, onRefreshEvidence, credentials, activeId, onChooseCredential,
  onCancel, onConfirm, confirming, canContinue, step,
}: {
  skillName: string;
  learnerName: string;
  issuer: string;
  issuedAt?: string | null;
  verified: boolean;
  selectedFields: string[];
  onChangeFields: (next: string[]) => void;
  evidenceModes: EvidenceModes;
  onChangeEvidenceModes: (next: EvidenceModes) => void;
  peerReviewShareOptions?: PeerReviewShareOptions;
  onChangePeerReviewShareOptions?: (next: PeerReviewShareOptions) => void;
  evidenceAvailability?: EvidenceShareAvailability;
  evidencePreview?: Partial<Record<keyof EvidenceModes, string>>;
  evidenceStatus: "loading" | "ready" | "error";
  onRefreshEvidence?: () => void;
  credentials: { id: string; title: string }[];
  activeId: string;
  onChooseCredential: (id: string) => void;
  onCancel: () => void;
  onConfirm: () => void;
  confirming?: boolean;
  canContinue: boolean;
  step: "choose" | "preview";
}) {
  const selected = new Set(selectedFields);
  const editing = step === "choose";
  const cards = EVIDENCE_CARDS.filter((card) => evidenceStatus === "ready" && evidenceAvailability?.[card.id]?.present);
  const included = cards.filter((card) => evidenceModes[card.id] !== "omit");
  const labels: Record<keyof EvidenceModes, { title: string; preview?: string; description: string }> = {
    practical_task_result: { title: "Assessment (Practical Task)", preview: "Assessment (Practical)", description: "Share hands-on task result and score." },
    github_evidence: { title: "GitHub Activity", description: "Share repository details and your contributor activity." },
    lms_evidence: { title: "Moodle Activity", description: "Share released Moodle grades, including exact marks." },
    peer_reviews: {
      title: "Peer Review",
      description: "Share eligible completed peer reviews linked to this credential.",
      preview: peerReviewShareOptions.includeFeedback
        ? "Individual reviews"
        : "Review count only",
    },
  };
  const identityPreview = [
    { label: "Learner", value: learnerName },
    { label: "Competency", value: skillName },
    { label: "Issued On", value: formatDate(issuedAt) },
  ];
  const verifiedBadge = verified && <span className="sd-verified"><Check className="size-3" aria-hidden="true" />Verified</span>;

  return (
    <div className="sd-page sd-recruiter">
      <nav className="sd-crumb" aria-label="Breadcrumb">
        <span>My Wallet</span><span aria-hidden="true">›</span>
        <span>{skillName} Credential</span><span aria-hidden="true">›</span>
        <strong>Share with Recruiters</strong>
      </nav>
      <ol className="sd-steps" aria-label="Share steps">
        <li className={editing ? "is-active" : "is-done"} aria-current={editing ? "step" : undefined}><ClipboardList size={15} aria-hidden="true" />Choose Information</li>
        <li className={editing ? "" : "is-active"} aria-current={editing ? undefined : "step"}><Eye size={15} aria-hidden="true" />Preview &amp; Confirm</li>
        <li><Send size={15} aria-hidden="true" />Share</li>
      </ol>
      <header className="sd-header">
        <div className="sd-header-main">
          <div className="sd-header-icon"><Users className="size-6" aria-hidden="true" /></div>
          <div>
            <h1 className="sd-title">Share with Recruiters</h1>
            <p className="sd-sub">Choose what SIJIL recruiters can see from your {skillName} credential.</p>
          </div>
        </div>
        <div className="sd-cred-chip">
          <span className="sd-cred-chip-icon" aria-hidden="true">{"</>"}</span>
          <div><strong>{skillName} Credential</strong><span>Issued by {issuer}</span></div>
          {verifiedBadge}
        </div>
      </header>
      {credentials.length > 1 && (
        <label className="sd-credential-select">
          Credential
          <select className="rounded-lg border border-slate-200 bg-white px-3 py-2" value={activeId}
            onChange={(event) => onChooseCredential(event.target.value)}>
            {credentials.map(({ id, title }) => <option key={id} value={id}>{title}</option>)}
          </select>
        </label>
      )}
      <div className="sd-grid">
        <section className="sd-card" aria-labelledby="sd-recruiter-options">
          <h2 id="sd-recruiter-options" className="sd-card-title">{editing ? "Select Information to Share" : "Confirm Sharing"}</h2>
          {editing ? (
            <div className="sd-options">
              <p className="sd-card-sub">Turn on the details you want to make visible to recruiters.</p>
              {credentials.length > 1 && <p className="sd-card-sub">Identity and issue date settings apply to all selected credentials.</p>}
              {RECRUITER_DISCLOSURE_FIELDS.map((field) => (
                <DisclosureSwitch key={field.id} label={field.label} description={field.description}
                  icon={field.icon} checked={selected.has(field.id)}
                  onChange={() => onChangeFields(toggleField(selectedFields, field.id))} />
              ))}
              {EVIDENCE_CARDS.map((card) => (
                <div key={card.id}>
                  <DisclosureSwitch label={labels[card.id].title}
                    description={evidenceStatus === "ready" && !evidenceAvailability?.[card.id]?.present
                      ? (card.id === "peer_reviews"
                        ? "No completed peer review is linked to this credential yet, so it cannot be shared with recruiters."
                        : "No evidence linked to this credential.")
                      : labels[card.id].description}
                    icon={card.icon} checked={evidenceModes[card.id] !== "omit"}
                    disabled={!cards.includes(card)}
                    onChange={(checked) => onChangeEvidenceModes({ ...evidenceModes, [card.id]: checked ? "details" : "omit" })} />
                  {ZKP_UI_ENABLED && evidenceModes[card.id] !== "omit" && evidenceAvailability?.[card.id]?.privateAllowed && (
                    <label className="mt-2 inline-flex items-center gap-2 text-xs text-slate-600">
                      <input type="checkbox" checked={evidenceModes[card.id] === "private"}
                        onChange={(event) => onChangeEvidenceModes({ ...evidenceModes, [card.id]: event.target.checked ? "private" : "details" })} />
                      Share a private proof
                    </label>
                  )}
                  {card.id === "peer_reviews" && evidenceModes.peer_reviews !== "omit" && onChangePeerReviewShareOptions && (
                    <div className="mt-2 space-y-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
                      <p className="font-semibold text-slate-800">Peer Review disclosure</p>
                      <label className="flex items-start gap-2">
                        <input type="checkbox" className="mt-0.5" checked={peerReviewShareOptions.includeCount} disabled
                          onChange={() => undefined} />
                        <span>Share number of eligible reviews</span>
                      </label>
                      <label className="flex items-start gap-2">
                        <input
                          type="checkbox"
                          className="mt-0.5"
                          checked={peerReviewShareOptions.includeFeedback}
                          onChange={(event) => onChangePeerReviewShareOptions({
                            ...peerReviewShareOptions,
                            includeFeedback: event.target.checked,
                          })}
                        />
                        <span>Share individual review ratings and feedback</span>
                      </label>
                      <label className="flex items-start gap-2">
                        <input
                          type="checkbox"
                          className="mt-0.5"
                          checked={peerReviewShareOptions.includeReviewerIdentity}
                          onChange={(event) => onChangePeerReviewShareOptions({
                            ...peerReviewShareOptions,
                            includeReviewerIdentity: event.target.checked,
                          })}
                        />
                        <span>Share reviewer identity when available and permitted</span>
                      </label>
                    </div>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <div className="sd-card-sub">
              <p>SIJIL recruiters will see the evidence selected for each credential.</p>
              <p className="mt-2">Moodle Activity shares released grades and exact marks. Peer Review shares validated feedback and available reviewer names. Selecting both can show teacher feedback alongside the grade.</p>
            </div>
          )}
          {evidenceStatus === "loading" && <p className="sd-card-sub" role="status">Checking linked evidence…</p>}
          {evidenceStatus === "error" && (
            <div className="mt-2 flex items-center gap-3">
              <p role="alert" className="text-sm text-slate-600">Could not load linked evidence.</p>
              {onRefreshEvidence && <button type="button" className="text-sm font-semibold text-sijil-blue underline" onClick={onRefreshEvidence}>Retry</button>}
            </div>
          )}
          {editing && evidenceStatus === "ready" && cards.length === 0 && (
            <p className="sd-card-sub">No linked evidence is available for this credential.</p>
          )}
        </section>
        <aside className="sd-card sd-recruiter-preview">
          <h2 className="sd-preview-title"><Eye className="size-5" aria-hidden="true" /> Sharing Preview</h2>
          <p className="sd-card-sub">This is what the recruiter will see.</p>
          <div className="sd-preview-card" aria-live="polite">
            <div className="sd-preview-head">
              <span className="sd-cred-chip-icon" aria-hidden="true">{"</>"}</span>
              <div><strong>{selected.has("competency_name") ? skillName + " Credential" : "Digital Credential"}</strong><span>{verified ? "SIJIL Verified Credential" : "SIJIL Digital Credential"}</span></div>
              {verifiedBadge}
            </div>
            <dl className="sd-preview-rows">
              {RECRUITER_DISCLOSURE_FIELDS.map((field, index) => selected.has(field.id) && (
                <div key={field.id} className="sd-preview-row">
                  <dt><span className="sd-preview-row-icon" aria-hidden="true">{field.icon}</span>{identityPreview[index].label}</dt>
                  <dd>{identityPreview[index].value}</dd>
                </div>
              ))}
              {included.map((card) => (
                <div key={card.id} className="sd-preview-row">
                  <dt><span className="sd-preview-row-icon" aria-hidden="true">{card.icon}</span>{labels[card.id].preview ?? labels[card.id].title}</dt>
                  <dd>{(card.id !== "github_evidence") && <Check className="mr-1 inline size-3.5 rounded-full bg-green-500 p-0.5 text-white" aria-hidden="true" />}
                    {evidenceModes[card.id] === "private" ? "Private proof" : evidencePreview?.[card.id] ?? "Summary included"}
                  </dd>
                </div>
              ))}
            </dl>
            {selected.size === 0 && included.length === 0 && <p className="sd-card-sub">No optional information selected.</p>}
          </div>
        </aside>
      </div>
      <div className="sd-actions">
        <button type="button" className="sd-btn sd-btn-ghost" disabled={confirming} onClick={onCancel}>{editing ? "Cancel" : "Back"}</button>
        <button type="button" className="sd-btn sd-btn-primary" disabled={confirming || !canContinue} onClick={onConfirm}>
          {confirming ? "Sharing…" : editing ? "Continue to Preview" : "Share with Recruiters"}
          <ArrowRight className="size-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

function DisclosureSwitch({ label, description, icon, checked, disabled, onChange }: {
  label: string;
  description: string;
  icon: ReactNode;
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  const id = useId();
  return (
    <label htmlFor={id} className="sd-option sd-recruiter-row">
      <span className="sd-option-icon" aria-hidden="true">{icon}</span>
      <span className="sd-option-copy"><strong>{label}</strong><span id={id + "-hint"}>{description}</span></span>
      <Switch id={id} aria-label={label} aria-describedby={id + "-hint"} checked={checked} disabled={disabled} onCheckedChange={onChange}
        className="ml-auto shrink-0 data-[state=checked]:bg-sijil-blue" />
    </label>
  );
}

export function PublicLinkDisclosure({
  skillName,
  learnerName,
  credentialId,
  credentialStatus = "Issued",
  anchorStatus,
  issuedAt,
  selectedFields,
  onChangeFields,
  issuedEvidence,
  publicEvidence,
  onChangePublicEvidence,
  evidenceAvailability,
  evidenceLoading,
  evidenceError,
  onRetryEvidence,
  readOnly = false,
  issuerSignatureStatus = "unknown",
  credentialVerified,
  onCancel,
  onCreate,
  creating,
}: {
  skillName: string;
  learnerName: string;
  credentialId?: string;
  credentialStatus?: string;
  anchorStatus?: string | null;
  issuedAt?: string | null;
  selectedFields: string[];
  onChangeFields?: (next: string[]) => void;
  issuedEvidence: Array<keyof EvidenceModes>;
  publicEvidence: Array<keyof EvidenceModes>;
  onChangePublicEvidence?: (next: Array<keyof EvidenceModes>) => void;
  evidenceLoading?: boolean;
  evidenceError?: boolean;
  onRetryEvidence?: () => void;
  readOnly?: boolean;
  evidenceAvailability?: EvidenceShareAvailability;
  issuerSignatureStatus?: "valid" | "invalid" | "missing" | "unknown";
  credentialVerified?: boolean;
  expiresInDays?: number;
  onExpiresChange?: (days: 7 | 30 | 90) => void;
  accessCodeOn?: boolean;
  onAccessCodeChange?: (next: boolean) => void;
  onCancel?: () => void;
  onCreate?: () => void;
  creating?: boolean;
}) {
  const selected = new Set(selectedFields);

  const anchored = anchorStatus === "anchored";
  const signatureValid = issuerSignatureStatus === "valid";
  const active = !/revoked|expired|invalid|pending/i.test(credentialStatus);
  const verified = signatureValid && anchored && active && credentialVerified !== false;
  const includedCards = ["github_evidence", "lms_evidence", "practical_task_result", "peer_reviews"]
    .flatMap((id) => EVIDENCE_CARDS.filter((card) => card.id === id && (readOnly ? publicEvidence.includes(card.id) : issuedEvidence.includes(card.id) || evidenceAvailability?.[card.id]?.present)));
  const statusRows = [
    { label: "Digital Signature", value: signatureValid ? "Signature is valid" :
      issuerSignatureStatus === "unknown" ? "Verification pending" :
      issuerSignatureStatus === "missing" ? "Signature unavailable" : "Signature is invalid", confirmed: signatureValid },
    { label: "Blockchain Anchor", value: anchored ? "Anchored on-chain" :
      anchorStatus === "pending" ? "Anchor pending"
        : anchorStatus === "failed" ? "Anchor failed"
        : anchorStatus === "not_on_ledger" ? "Not found on ledger"
        : anchorStatus === "unavailable" ? "Blockchain unavailable"
        : anchorStatus === "previously_anchored" ? "Anchor recorded · live check unavailable"
        : anchorStatus === "hash_mismatch" ? "Anchor mismatch"
        : anchorStatus === "revoked" ? "Revoked"
        : "Anchor unconfirmed", confirmed: anchored },
    { label: "Credential Status", value: verified ? "Active" : credentialStatus, confirmed: verified },
  ];

  return (
    <TooltipProvider delayDuration={200}>
      <div className="sd-page public-link-preview">
        <header className="plp-header">
          <span className="plp-brand"><ShieldCheck aria-hidden="true" /> SIJIL</span>
          <span className="plp-tag"><ShieldCheck aria-hidden="true" /> Public Verification</span>
        </header>
        <div className="plp-banner">
          <span className="plp-seal" aria-hidden="true">{verified ? <Check /> : <ShieldCheck />}</span>
          <h1>{verified ? "Verified Competency Credential" : "Competency Credential"}</h1>
          <Award className="plp-banner-art" aria-hidden="true" />
        </div>
        <div className="plp-grid">
          <section className="plp-card" aria-label="Public credential preview">
            <div className="plp-identity">
              <span className="plp-code"><CodeXml aria-hidden="true" /></span>
              <div><h2>{selected.has("competency_name") ? skillName : "Competency Credential"}</h2><p>SIJIL Digital Credential</p></div>
              {!verified && (
                <span className="plp-tag">
                  <ShieldCheck aria-hidden="true" />
                  {credentialStatus}
                </span>
              )}
            </div>
            <dl className="plp-metadata">
              <div><Landmark aria-hidden="true" /><span><dt>Issued By</dt><dd>SIJIL</dd></span></div>
              {selected.has("timestamps") && <div><CalendarDays aria-hidden="true" /><span><dt>Issued On</dt><dd>{formatDate(issuedAt)}</dd></span></div>}
              <div><Award aria-hidden="true" /><span><dt>Credential Type</dt><dd>Competency</dd></span></div>
              {credentialId && selected.has("credential_metadata") && <div><Link2 aria-hidden="true" /><span><dt>Credential ID</dt><dd>{credentialId}</dd></span></div>}
              {selected.has("learner_name") && <div><UserRound aria-hidden="true" /><span><dt>Learner Name</dt><dd>{learnerName}</dd></span></div>}
            </dl>
            <h3>{readOnly ? "Evidence Included" : "Evidence Preview"}</h3>
            {evidenceLoading ? <p role="status">Checking issued evidence…</p>
            : evidenceError ? <div role="alert" className="space-y-2">
              <p>Could not load the selected credential’s issued evidence.</p>
              <button type="button" className="sd-btn sd-btn-ghost" onClick={onRetryEvidence}>Retry evidence check</button>
            </div>
            : includedCards.length ? <div className="plp-evidence">
              {includedCards.map((card) => {
                const included = publicEvidence.includes(card.id);
                const issued = issuedEvidence.includes(card.id);
                return <div key={card.id}>
                  {card.icon}<strong>{card.title}</strong>
                  {included ? <>
                    <span className="plp-indicator is-confirmed"><Check aria-hidden="true" /></span>
                    <small>Included</small>
                  </> : <small>{issued ? "Available in this credential" : "Current evidence requires a new credential version"}</small>}
                  {!readOnly && issued && <label className="plp-presence-control">
                    <input type="checkbox" checked={included} onChange={() => onChangePublicEvidence?.(
                      included ? publicEvidence.filter((id) => id !== card.id) : [...publicEvidence, card.id],
                    )} />
                    <span>Show presence publicly<span className="sr-only"> for {card.title}</span></span>
                  </label>}
                </div>;
              })}
            </div> : <p>{readOnly ? "No evidence categories were disclosed." : "No evidence is recorded in this credential."}</p>}
            <aside className="plp-note">
              <Info aria-hidden="true" />
              <div><strong>Note</strong><p>Public links show evidence categories only. Detailed evidence is available through authorized SIJIL recruiter sharing.</p></div>
            </aside>
            {!readOnly && <div className="plp-actions">
              <button type="button" className="sd-btn sd-btn-ghost" onClick={onCancel}>Cancel</button>
              <button type="button" className="sd-btn sd-btn-primary" disabled={creating || evidenceLoading || evidenceError || selectedFields.length === 0} onClick={onCreate}>
                <Link2 aria-hidden="true" /> {creating ? "Creating…" : "Create Public Link"}
              </button>
            </div>}
          </section>
          <aside className="plp-card plp-status">
            <h2>Verification Status</h2>
            <ul>{statusRows.map((item) => (
              <li key={item.label}>
                <span className={item.confirmed ? "plp-indicator is-confirmed" : "plp-indicator"}>
                  {item.confirmed ? <Check aria-hidden="true" /> : <Info aria-hidden="true" />}
                </span>
                <div><strong>{item.label}</strong><p>{item.value}</p></div>
              </li>
            ))}</ul>
          </aside>
        </div>
        {!readOnly && <details className="plp-settings">
          <summary>Sharing settings</summary>
          <section className="sd-card sd-card-tall">
            <div className="sd-panel-head">
              <span className="sd-panel-icon"><Lock className="h-4 w-4" /></span>
              <div>
                <h2 className="sd-card-title">Choose What to Share</h2>
                <p className="sd-card-sub" style={{ marginBottom: 0 }}>Your private details stay hidden.</p>
              </div>
            </div>

            <div className="sd-options sd-options-public" style={{ marginBottom: 14 }}>
              {(["learner_name", "competency_name", "timestamps", "credential_metadata"] as DisclosureFieldId[]).map((id) => {
                const field = PUBLIC_DISCLOSURE_FIELDS.find((item) => item.id === id)!;
                const on = selected.has(field.id);
                return (
                  <button
                    key={field.id}
                    type="button"
                    className={`sd-option sd-option-public ${on ? "is-on" : ""}`}
                    aria-pressed={on}
                    onClick={() => onChangeFields?.(toggleField(selectedFields, field.id))}
                  >
                    <span className={`sd-box-check ${on ? "is-on" : ""}`} aria-hidden="true">
                      {on ? <Check className="h-3.5 w-3.5" /> : null}
                    </span>
                    <span className="sd-option-icon">{field.icon}</span>
                    <span className="sd-option-copy"><strong>{field.label}</strong></span>
                  </button>
                );
              })}
            </div>

          </section>
        </details>}
      </div>
    </TooltipProvider>
  );
}
