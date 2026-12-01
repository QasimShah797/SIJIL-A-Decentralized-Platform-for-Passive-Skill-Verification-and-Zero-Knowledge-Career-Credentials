/**
 * Selective-disclosure helpers for the recruiter candidate view.
 * Recruiters may only see fields a learner explicitly shared in an active presentation.
 */

import { displayCredentialIssuer } from "@/lib/display-credential-issuer";
import { evidenceStatsFromPayloads } from "@/lib/recruiter-evidence";

export type DisclosedClaim = {
  id: string;
  label: string;
  value: string;
};

export type SharedCredentialSource = "wallet_share" | "credential_share";

export type SharedCredentialView = {
  presentationId: string;
  source: SharedCredentialSource;
  title: string;
  subtitle: string | null;
  skill: string | null;
  status: "Active";
  selectedFields: string[];
  disclosedFields: DisclosedClaim[];
  disclosedPayload: Record<string, unknown>;
  hiddenFieldCount: number;
  createdAt: string;
  expiresAt: string | null;
  token: string | null;
  proofType: string | null;
  /** Opaque issued credential id when the share covers one. */
  credentialId?: string | null;
};

export type CandidateDetailView = {
  id: string;
  name: string;
  topSkill: string;
  evidence: number;
  reviews: number;
  attestation: "Approved" | "Partial" | "Pending";
  institution: string;
  credentialCount: number;
  confirmedPrivateResults?: number;
  sharedCredentials: SharedCredentialView[];
};

export function isActiveShare(params: {
  revoked?: boolean | null;
  revokedAt?: string | null;
  expiresAt?: string | null;
  now?: number;
}): boolean {
  if (params.revoked) return false;
  if (params.revokedAt) return false;
  if (!params.expiresAt) return true;
  const expires = new Date(params.expiresAt).getTime();
  if (Number.isNaN(expires)) return true;
  return expires > (params.now ?? Date.now());
}

export function titleCaseLabel(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asText(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function claimValue(value: unknown): string {
  if (value == null) return "—";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

/** Flatten a disclosed payload into recruiter-safe claims. Nested objects stay as labeled rows. */
export function flattenDisclosedPayload(
  value: unknown,
  prefix = "",
): DisclosedClaim[] {
  if (value == null) return [];

  if (Array.isArray(value)) {
    if (value.length === 0) return [];
    const primitives = value.every((item) => item == null || typeof item !== "object");
    if (primitives) {
      return [{
        id: prefix || "value",
        label: titleCaseLabel(prefix.split(".").pop() || prefix || "Value"),
        value: value.map((item) => claimValue(item)).join(", "),
      }];
    }
    return value.flatMap((item, index) =>
      flattenDisclosedPayload(item, prefix ? `${prefix}.${index}` : String(index)),
    );
  }

  const record = asRecord(value);
  if (record) {
    return Object.entries(record).flatMap(([key, nested]) =>
      flattenDisclosedPayload(nested, prefix ? `${prefix}.${key}` : key),
    );
  }

  if (prefix === "") return [];
  return [{
    id: prefix,
    label: titleCaseLabel(prefix.split(".").pop() || prefix),
    value: claimValue(value),
  }];
}

export function countDisclosedEvidence(credential: SharedCredentialView): number {
  return evidenceStatsFromPayloads([credential.disclosedPayload]).evidenceTotal;
}

export function attestationFromShared(
  credentials: SharedCredentialView[],
): CandidateDetailView["attestation"] {
  if (!credentials.length) return "Pending";

  const statuses = credentials.flatMap((credential) => {
    const fromFields = credential.disclosedFields
      .filter((field) => field.id === "verification" || field.id === "verification_status" || field.id.endsWith("verificationStatus"))
      .map((field) => field.value);
    const status = asRecord(credential.disclosedPayload.status);
    if (asText(status?.verificationStatus)) fromFields.push(String(status?.verificationStatus));
    return fromFields;
  });

  if (!statuses.length) return "Partial";
  const approved = statuses.filter((value) => /verified|approved|attested|issued/i.test(value)).length;
  if (approved === statuses.length) return "Approved";
  if (approved > 0) return "Partial";
  return "Pending";
}

export function filterActiveSharedCredentials(
  credentials: SharedCredentialView[],
  now = Date.now(),
): SharedCredentialView[] {
  return credentials.filter((credential) =>
    isActiveShare({ expiresAt: credential.expiresAt, now })
    && credential.status === "Active"
    && (credential.disclosedFields.length > 0 || Object.keys(credential.disclosedPayload).length > 0),
  );
}

export function dedupeLatestSharedCredentials(
  credentials: SharedCredentialView[],
): SharedCredentialView[] {
  const seen = new Set<string>();
  const unique: SharedCredentialView[] = [];
  for (const credential of credentials) {
    const key = (credential.skill ?? credential.title).trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    unique.push(credential);
  }
  return unique;
}

export function mapWalletShareToView(row: {
  id: unknown;
  selected_fields?: unknown;
  selection_mode?: unknown;
  disclosed_payload?: unknown;
  proof_type?: unknown;
  expires_at?: unknown;
  revoked_at?: unknown;
  created_at?: unknown;
}): SharedCredentialView | null {
  if (!isActiveShare({
    revokedAt: asText(row.revoked_at),
    expiresAt: asText(row.expires_at),
  })) {
    return null;
  }

  const { privateResults: _unverified, zkProofs: _proofs, ...payload } = asRecord(row.disclosed_payload) ?? {};
  const selectedFields = Array.isArray(row.selected_fields)
    ? row.selected_fields.filter((item): item is string => typeof item === "string")
    : [];
  const disclosedFields = flattenDisclosedPayload(payload);
  if (disclosedFields.length === 0 && Object.keys(payload).length === 0) return null;

  const competency = asRecord(payload.competency);
  const skill = asText(competency?.name);
  const domain = asText(competency?.domain);
  const title = skill ?? (selectedFields.length ? "Shared competency" : "Shared wallet record");

  return {
    presentationId: asText(row.id) ?? "wallet-share",
    source: "wallet_share",
    title,
    subtitle: domain,
    skill,
    status: "Active",
    selectedFields,
    disclosedFields,
    disclosedPayload: payload,
    hiddenFieldCount: 0,
    createdAt: asText(row.created_at) ?? new Date().toISOString(),
    expiresAt: asText(row.expires_at),
    token: null,
    proofType: asText(row.proof_type),
  };
}

export function mapCredentialShareToView(row: {
  token?: unknown;
  credential_uri?: unknown;
  disclosed_fields?: unknown;
  hidden_fields?: unknown;
  expires_at?: unknown;
  revoked?: unknown;
  created_at?: unknown;
  proof?: unknown;
}): SharedCredentialView | null {
  if (!isActiveShare({
    revoked: Boolean(row.revoked),
    expiresAt: asText(row.expires_at),
  })) {
    return null;
  }

  const disclosedFields = Array.isArray(row.disclosed_fields)
    ? row.disclosed_fields.flatMap((item) => {
        const record = asRecord(item);
        if (!record) return [];
        const id = asText(record.id);
        const label = asText(record.label);
        if (!id || !label) return [];
        return [{ id, label, value: claimValue(record.value) }];
      })
    : [];

  if (disclosedFields.length === 0) return null;

  const byId = (id: string) => disclosedFields.find((field) => field.id === id)?.value ?? null;
  const title = byId("credentialName") ?? byId("skill") ?? "Shared credential";
  const skill = byId("skill");
  const issuerRaw = byId("issuer");
  const issuerDid = byId("issuerDid");
  const issuer = issuerRaw || issuerDid
    ? displayCredentialIssuer({ issuerName: issuerRaw, issuerDid })
    : null;
  const hiddenFields = Array.isArray(row.hidden_fields)
    ? row.hidden_fields.filter((item): item is string => typeof item === "string")
    : [];
  const proof = asRecord(row.proof);

  return {
    presentationId: `credential-share:${asText(row.created_at) ?? "unknown"}`,
    source: "credential_share",
    title,
    subtitle: issuer,
    skill,
    status: "Active",
    selectedFields: disclosedFields.map((field) => field.id),
    disclosedFields,
    disclosedPayload: Object.fromEntries(disclosedFields.map((field) => [field.id, field.value])),
    hiddenFieldCount: hiddenFields.length,
    createdAt: asText(row.created_at) ?? new Date().toISOString(),
    expiresAt: asText(row.expires_at),
    token: null,
    proofType: asText(proof?.type),
  };
}

export function buildCandidateDetail(params: {
  id: string;
  name: string;
  institution: string;
  reviews: number;
  sharedCredentials: SharedCredentialView[];
}): CandidateDetailView {
  const sharedCredentials = filterActiveSharedCredentials(params.sharedCredentials);
  const disclosedInstitution = extractDisclosedInstitution(sharedCredentials);
  const resolvedName = resolveRecruiterCandidateName(params.name, sharedCredentials);
  const resolvedInstitution = params.institution && params.institution !== "—"
    ? params.institution
    : (disclosedInstitution ?? (params.institution || "—"));
  const topSkill = sharedCredentials.find((item) => item.skill)?.skill ?? "—";

  const confirmedPrivateResults = sharedCredentials.reduce((total, credential) => {
    const raw = Array.isArray(credential.disclosedPayload.privateResults)
      ? credential.disclosedPayload.privateResults
      : [];
    return total + raw.filter((item) => {
      const record = asRecord(item);
      return record && record.status === "confirmed" && record.proofType === "Groth16";
    }).length;
  }, 0);

  return {
    id: params.id,
    name: resolvedName,
    topSkill,
    evidence: evidenceStatsFromPayloads(sharedCredentials.map((item) => item.disclosedPayload)).evidenceTotal,
    reviews: params.reviews,
    attestation: attestationFromShared(sharedCredentials),
    institution: resolvedInstitution,
    credentialCount: sharedCredentials.length,
    confirmedPrivateResults,
    sharedCredentials,
  };
}

export function extractDisclosedLearnerName(credentials: SharedCredentialView[]): string | null {
  for (const credential of credentials) {
    const learner = asRecord(credential.disclosedPayload.learner);
    const fromPayload = asText(learner?.name);
    if (fromPayload) return fromPayload;

    const fromField = credential.disclosedFields.find(
      (field) => field.id === "learner.name" || (field.id === "name" && /name/i.test(field.label)),
    );
    if (fromField?.value && fromField.value !== "—") return fromField.value;
  }
  return null;
}

export type SkillEvidenceSignal = {
  skill: string;
  githubRecords: number;
  lmsRecords: number;
  reviews: number;
  practicalTask: "Submitted" | "Auto-Submitted" | "—";
};

function asRecords(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
    : [];
}

function countGithubBlock(value: unknown): { count: number; languages: string[] } {
  const github = asRecord(value);
  if (!github) return { count: 0, languages: [] };
  const rows = [
    ...asRecords(github.repos),
    ...asRecords(github.evidenceRecords),
    ...asRecords(github.activities),
  ];
  const languages = rows
    .map((row) => asText(row.primary_language) ?? asText(row.language))
    .filter((item): item is string => Boolean(item));
  return { count: rows.length, languages };
}

function countLmsBlock(value: unknown): number {
  const lms = asRecord(value);
  if (!lms) return 0;
  return asRecords(lms.assignments).length
    + asRecords(lms.evidence).length
    + asRecords(lms.importedEvidence).length
    + asRecords(lms.grades).length
    + asRecords(lms.courses).length;
}

function shareAllowsGithub(fields: string[]): boolean {
  return fields.length === 0
    || fields.includes("github_evidence")
    || fields.includes("complete_evidence_package");
}

function shareAllowsLms(fields: string[]): boolean {
  return fields.length === 0
    || fields.includes("lms_evidence")
    || fields.includes("complete_evidence_package");
}

/** Skill names shown on the recruiter profile, one per shared competency. */
export function disclosedSkillNames(shares: SharedCredentialView[]): string[] {
  const seen = new Set<string>();
  const names: string[] = [];
  const add = (value: string | null | undefined) => {
    const trimmed = value?.trim() ?? "";
    const key = trimmed.toLowerCase();
    if (!trimmed || trimmed === "—" || seen.has(key)) return;
    seen.add(key);
    names.push(trimmed);
  };

  for (const share of shares) {
    const payload = share.disclosedPayload ?? {};
    const competency = asRecord(payload.competency);
    const skillRows = asRecords(payload.skills);
    if (skillRows.length > 0) {
      for (const row of skillRows) add(asText(row.name));
    } else {
      add(share.skill ?? share.title ?? asText(competency?.name));
    }
  }

  return names;
}

/** Recruiter-visible GitHub / LMS / task counts from what the learner shared. */
export function skillEvidenceFromShares(shares: SharedCredentialView[]): SkillEvidenceSignal[] {
  const byName = new Map<string, SkillEvidenceSignal>();
  const add = (skill: string | null | undefined, patch: Partial<SkillEvidenceSignal>) => {
    const name = skill?.trim();
    if (!name || name === "—") return;
    const key = name.toLowerCase();
    const existing = byName.get(key) ?? {
      skill: name,
      githubRecords: 0,
      lmsRecords: 0,
      reviews: 0,
      practicalTask: "—" as const,
    };
    existing.githubRecords += patch.githubRecords ?? 0;
    existing.lmsRecords += patch.lmsRecords ?? 0;
    existing.reviews += patch.reviews ?? 0;
    if (existing.practicalTask === "—" && patch.practicalTask && patch.practicalTask !== "—") {
      existing.practicalTask = patch.practicalTask;
    }
    byName.set(key, existing);
  };

  for (const share of shares) {
    const payload = share.disclosedPayload ?? {};
    const fields = share.selectedFields ?? [];
    const packageEvidence = asRecord(payload.evidence)
      ?? asRecord(payload.complete_evidence_package)
      ?? {};
    const skillRows = asRecords(payload.skills);
    const rows = skillRows.length > 0
      ? skillRows
      : [{
          name: share.skill ?? share.title,
          evidence: packageEvidence,
        }];
    const usePackageFallback = rows.length <= 1;

    for (const row of rows) {
      const snapshot = asRecord(row.evidence);
      const github = countGithubBlock(snapshot?.github);
      const packageGithub = shareAllowsGithub(fields) ? countGithubBlock(packageEvidence.github) : { count: 0, languages: [] };
      const githubRecords = snapshot
        ? github.count
        : (usePackageFallback ? packageGithub.count : 0);
      const lmsRecords = snapshot
        ? countLmsBlock(snapshot.lms)
        : (usePackageFallback && shareAllowsLms(fields) ? countLmsBlock(packageEvidence.lms) : 0);
      const reviews = snapshot
        ? asRecords(snapshot.peerReviews).length
        : (usePackageFallback ? asRecords(packageEvidence.peerReviews).length : 0);
      const practical = snapshot
        ? asRecord(snapshot.practicalTask)
        : (usePackageFallback ? asRecord(packageEvidence.practicalTask) : null);
      const task = practical && (practical.latestAttempt || asRecords(practical.attemptHistory).length)
        ? "Submitted" as const
        : "—" as const;
      const skillName = asText(row.name) ?? share.skill ?? share.title;
      add(skillName, { githubRecords, lmsRecords, reviews, practicalTask: task });
      const languages = snapshot ? github.languages : (usePackageFallback ? packageGithub.languages : []);
      for (const language of languages) {
        add(language, { githubRecords: Math.max(1, githubRecords) });
      }
    }
  }

  return [...byName.values()];
}

export function mergeSkillEvidence(
  ...lists: (SkillEvidenceSignal[] | undefined)[]
): SkillEvidenceSignal[] {
  const byName = new Map<string, SkillEvidenceSignal>();
  for (const list of lists) {
    for (const item of list ?? []) {
      const key = item.skill.toLowerCase();
      const existing = byName.get(key);
      if (!existing) {
        byName.set(key, { ...item });
        continue;
      }
      byName.set(key, {
        skill: existing.skill,
        githubRecords: Math.max(existing.githubRecords, item.githubRecords),
        lmsRecords: Math.max(existing.lmsRecords, item.lmsRecords),
        reviews: Math.max(existing.reviews, item.reviews),
        practicalTask: existing.practicalTask !== "—" ? existing.practicalTask : item.practicalTask,
      });
    }
  }
  return [...byName.values()];
}

export function extractDisclosedInstitution(credentials: SharedCredentialView[]): string | null {
  for (const credential of credentials) {
    const learner = asRecord(credential.disclosedPayload.learner);
    const fromPayload = asText(learner?.institution);
    if (fromPayload) return fromPayload;
  }
  return null;
}

export function extractDisclosedCareerInfo(credentials: SharedCredentialView[]): {
  skillsSummary: string | null;
  careerGoal: string | null;
} {
  let skillsSummary: string | null = null;
  let careerGoal: string | null = null;

  const pickSkillsSummary = (value: unknown) =>
    asText(value) ?? (typeof value === "string" && value.trim() ? value.trim() : null);

  for (const credential of credentials) {
    const learner = asRecord(credential.disclosedPayload.learner);
    if (!skillsSummary) {
      skillsSummary =
        pickSkillsSummary(learner?.skillsSummary)
        ?? pickSkillsSummary(learner?.skills_summary);
    }
    if (!careerGoal) {
      careerGoal =
        pickSkillsSummary(learner?.careerGoal)
        ?? pickSkillsSummary(learner?.career_goal);
    }

    for (const field of credential.disclosedFields) {
      const id = field.id.toLowerCase();
      if (
        !skillsSummary
        && (
          id === "learner.skillssummary"
          || id === "learner.skills_summary"
          || id === "learner_skills_summary"
          || id.endsWith(".skillssummary")
          || id.endsWith(".skills_summary")
          || /skills summary|academic interests/i.test(field.label)
        )
      ) {
        skillsSummary = pickSkillsSummary(field.value);
      }
      if (
        !careerGoal
        && (
          id === "learner.careergoal"
          || id === "learner.career_goal"
          || id === "learner_career_goal"
          || id.endsWith(".careergoal")
          || id.endsWith(".career_goal")
          || /career goal/i.test(field.label)
        )
      ) {
        careerGoal = pickSkillsSummary(field.value);
      }
    }

    if (skillsSummary && careerGoal) break;
  }

  return { skillsSummary, careerGoal };
}

/** Prefer disclosed identity over directory stubs such as "Learner". */
export function pickRecruiterDisplayName(...candidates: (string | null | undefined)[]): string {
  for (const name of candidates) {
    const trimmed = name?.trim();
    if (trimmed && trimmed !== "Learner") return trimmed;
  }
  const fallback = candidates.find((name) => name?.trim())?.trim();
  return fallback || "Learner";
}

export function resolveRecruiterCandidateName(
  directoryName: string | null | undefined,
  sharedCredentials: SharedCredentialView[],
): string {
  return pickRecruiterDisplayName(
    extractDisclosedLearnerName(sharedCredentials),
    directoryName,
  );
}

/** All skill-like tokens recruiters can search against for a candidate. */
export function collectCandidateSearchSkills(params: {
  shares?: SharedCredentialView[];
  declaredSkills?: string[];
  skillsSummary?: string | null;
  topSkill?: string | null;
}): string[] {
  const values = new Set<string>();
  const add = (value: string | null | undefined) => {
    const trimmed = value?.trim();
    if (trimmed && trimmed !== "—") values.add(trimmed);
  };

  for (const share of params.shares ?? []) {
    add(share.skill);
    add(share.title);
    add(share.subtitle);
    const competency = asRecord(share.disclosedPayload.competency);
    add(asText(competency?.name));
    add(asText(competency?.domain));
    for (const row of asRecords(share.disclosedPayload.skills)) add(asText(row.name));
  }
  for (const signal of skillEvidenceFromShares(params.shares ?? [])) add(signal.skill);

  for (const skill of params.declaredSkills ?? []) add(skill);
  add(params.topSkill);

  for (const token of (params.skillsSummary ?? "").split(/[,;]+/)) {
    add(token);
  }

  return [...values];
}

export function candidateMatchesSkillQuery(
  candidate: {
    name: string;
    institution: string;
    topSkill: string;
    searchableSkills?: string[];
    skillsSummary?: string | null;
    careerGoal?: string | null;
  },
  query: string,
): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (candidate.name.toLowerCase().includes(q)) return true;
  if (candidate.topSkill.toLowerCase().includes(q)) return true;
  if (candidate.skillsSummary?.toLowerCase().includes(q)) return true;
  if (candidate.careerGoal?.toLowerCase().includes(q)) return true;
  return (candidate.searchableSkills ?? []).some((skill) => skill.toLowerCase().includes(q));
}
