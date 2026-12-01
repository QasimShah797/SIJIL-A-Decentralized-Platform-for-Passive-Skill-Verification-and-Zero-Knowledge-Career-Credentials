import type { CredentialRow } from "../types/credentials.types";
import { hashEvidenceMetadata } from "../utils/evidence-hash";
import { getServiceSupabase } from "../config/supabase";
import { recomputeStoredDocumentHash } from "./credential-verify";
import { verifyCredentialHash } from "./signing.service";
import { AppError } from "../utils/AppError";
import { declaredCompetencyNamesEqual } from "../utils/competency-matching";
import { evidenceFingerprint, type EvidenceSource } from "./competency-version";
import { readAssessmentCommitment } from "./assessment-binding";

export const PUBLIC_EVIDENCE_CATEGORIES = [
  "github_evidence", "lms_evidence", "practical_task_result", "peer_reviews",
] as const;
export type PublicEvidenceCategory = typeof PUBLIC_EVIDENCE_CATEGORIES[number];

export function publicEvidenceCategories(value: unknown): PublicEvidenceCategory[] {
  return PUBLIC_EVIDENCE_CATEGORIES.filter((category) => Array.isArray(value) && value.includes(category));
}

type Row = Record<string, unknown>;

export function findCredentialCompetency(
  credential: Pick<CredentialRow, "credential_document" | "skill_name">,
  skills: { id: string; name: string }[],
  requestedId?: string,
): string | null {
  const subject = (credential.credential_document as Row | null)?.credentialSubject as Row | undefined;
  const signedSkillId = typeof subject?.skillId === "string" ? subject.skillId : null;
  const matches = signedSkillId
    ? skills.filter((skill) => skill.id === signedSkillId)
    : skills.filter((skill) => declaredCompetencyNamesEqual(skill.name, subject?.skill ?? credential.skill_name));
  const match = matches.length === 1 ? matches[0] : null;
  return match && (!requestedId || match.id === requestedId) ? match.id : null;
}

export async function resolveCredentialCompetency(
  credential: CredentialRow,
  userId: string,
  requestedId?: string,
): Promise<string> {
  if (credential.user_id !== userId) throw new AppError("Credential not found", 404);
  const { data, error } = await getServiceSupabase().from("declared_skills")
    .select("id, name").eq("user_id", userId);
  if (error) throw new AppError("Could not load the selected competency", 503);
  const competencyId = findCredentialCompetency(credential, data ?? [], requestedId);
  if (!competencyId) throw new AppError("Credential does not belong to a uniquely matched competency", 404);
  return competencyId;
}

function supportingCategory(source: unknown): PublicEvidenceCategory | undefined {
  switch (String(source ?? "").trim().toLowerCase()) {
    case "github": return "github_evidence";
    case "moodle":
    case "moodle lms":
    case "lms": return "lms_evidence";
    case "practical":
    case "practical assessment":
    case "practical task": return "practical_task_result";
    case "peer review":
    case "peer reviews": return "peer_reviews";
  }
}

export function signedVersionEvidence(subject: Row, version?: Row) {
  const manifest = subject.competencyVersion as Row | undefined;
  const hashes = subject.evidenceHashes;
  if (!manifest || !version || version.status !== "issued" || version.competency_key !== manifest.competencyKey
    || version.version_number !== manifest.versionNumber || version.validation_reference !== manifest.validationReference
    || version.evidence_fingerprint !== manifest.evidenceFingerprint || !Array.isArray(hashes)
    || hashes.length !== 1 || hashes[0] !== version.evidence_fingerprint) return null;
  const { evidence_source: source, evidence_reference: reference, evidence_summary: summary } = version;
  if (typeof reference !== "string" || typeof summary !== "string" || typeof version.competency_key !== "string"
    || !["github", "moodle", "practical"].includes(String(source))) return null;
  const fingerprint = evidenceFingerprint(version.competency_key, source as EvidenceSource, reference + "\n" + summary);
  const category = supportingCategory(source);
  return fingerprint === version.evidence_fingerprint && category ? { fingerprint, category } : null;
}

export async function loadCredentialVersion(credential: CredentialRow): Promise<Row | undefined> {
  const { data, error } = await getServiceSupabase().from("competency_credential_versions")
    .select("status, competency_key, version_number, evidence_source, evidence_reference, evidence_summary, evidence_fingerprint, validation_reference")
    .eq("learner_user_id", credential.user_id).eq("credential_id", credential.id).maybeSingle();
  if (error) throw new AppError("Could not load the issued competency version", 503);
  return data ?? undefined;
}

export function signedEvidenceCategories(subject: Row, supporting: Row[], issuedAt: string, version?: Row): PublicEvidenceCategory[] {
  const hashes = Array.isArray(subject.evidenceHashes) ? subject.evidenceHashes : [];
  if (subject.competencyVersion) {
    const signed = signedVersionEvidence(subject, version);
    return signed ? [signed.category] : [];
  }
  const categories = new Set<PublicEvidenceCategory>();
  for (const row of supporting) {
    const createdAt = Date.parse(String(row.created_at ?? ""));
    if (!Number.isFinite(createdAt) || !(createdAt <= Date.parse(issuedAt))) continue;
    const hash = row.content_hash || hashEvidenceMetadata({
      source: String(row.source ?? ""), title: String(row.title ?? ""),
      url: typeof row.url === "string" ? row.url : null,
    });
    const category = supportingCategory(row.source);
    if (category && hashes.includes(hash)) categories.add(category);
  }
  if (readAssessmentCommitment({ credentialSubject: subject }).status === "ok") categories.add("practical_task_result");
  return publicEvidenceCategories([...categories]);
}

export async function loadSignedEvidenceCategories(credential: CredentialRow, competencyId: string): Promise<PublicEvidenceCategory[]> {
  const document = credential.credential_document as Row | null;
  const subject = document?.credentialSubject as Row | undefined;
  const signature = (credential.proof as Row | null)?.proofValue;
  const hash = recomputeStoredDocumentHash(document);
  if (!subject || !hash || hash !== credential.credential_hash || typeof signature !== "string"
    || !verifyCredentialHash(hash, signature) || credential.revoked_at) return [];
  const issuedAt = document?.validFrom;
  if (typeof issuedAt !== "string" || !Number.isFinite(Date.parse(issuedAt))) return [];

  const client = getServiceSupabase();
  if (subject.competencyVersion) {
    return signedEvidenceCategories(subject, [], issuedAt, await loadCredentialVersion(credential));
  }
  const { data, error } = await client.from("supporting_records")
    .select("source, title, url, content_hash, created_at")
    .eq("user_id", credential.user_id).eq("skill_id", competencyId).lte("created_at", issuedAt);
  if (error) throw new AppError("Could not load the signed credential evidence", 503);
  return signedEvidenceCategories(subject, data ?? [], issuedAt);
}

export function publicCredentialFields(payload: Row, selected: string[], competencyId: string): Row {
  const competency = payload.competency as Row | undefined;
  const learner = payload.learner as Row | undefined;
  const credential = payload.publicCredential as Row | undefined;
  const text = (value: unknown) => typeof value === "string" ? value : undefined;
  return {
    competency: { competencyId, name: selected.includes("competency_name") ? text(competency?.name) : undefined },
    learner: { name: selected.includes("learner_name") ? text(learner?.name) : undefined, photoHidden: true },
    publicCredential: {
      title: selected.includes("competency_name") ? text(competency?.name) : undefined,
      issuer: text(credential?.issuer),
      issuedAt: selected.includes("timestamps") ? text(credential?.issuedAt) : undefined,
      credentialId: selected.includes("credential_metadata") ? text(credential?.credentialId) : undefined,
      evidence: publicEvidenceCategories(credential?.evidence),
    },
  };
}
