/**
 * Verifiable credential issuing, wallet retrieval, and selective disclosure sharing.
 */
import { supabaseService } from "./supabase.service";
import { buildCredentialDocument } from "./credential-document.service";
import {
  CREDENTIAL_CRYPTOSUITE,
  CREDENTIAL_PROOF_TYPE,
  issuerVerificationMethod,
  signCredentialHash,
  verifyCredentialHash,
} from "./signing.service";
import { recomputeStoredDocumentHash } from "./credential-verify";
import { competencyKey } from "./competency-version";
import { AppError } from "../utils/AppError";
import {
  CredentialRow,
  CredentialView,
  IssueCredentialInput,
  RevokeShareInput,
  ShareCredentialInput,
} from "../types/credentials.types";
import { CREDENTIAL_VERIFICATION, PIPELINE_STAGE, SKILL_STATUS } from "../constants/status";
import { generateCredentialUri } from "../utils/generateHash";
import { randomUUID } from "node:crypto";
import { getEvaluateLedgerService } from "./ledger.factory";
import { resolveWalletLedgerAnchorStatus, type WalletLedgerRow } from "./wallet-ledger-status";
import { evaluateIssuanceEligibility, evidenceMeetsTrustTier, type IssuanceGateInput } from "./issuance-gate";
import { GITHUB_EVIDENCE_SOURCE, normalizeGitHubRepoUrl, qualifyingGitHubTitle } from "../utils/github-supporting-record";
import {
  assertTrustedOpening,
  readAssessmentCommitment,
  selectTrustedAssessmentAttempt,
  type AssessmentAttemptRecord,
  type AssessmentCommitmentClaim,
} from "./assessment-binding";
import { isMissingColumnError, isMissingRelationError, isUniqueViolation } from "../utils/supabase-errors";
import { canReadLearnerData, type AuthCaller } from "./learner-access";
import { shareListedForRecruiters } from "./share-directory";
import { hashEvidenceMetadata, sortedEvidenceHashes } from "../utils/evidence-hash";
import { credentialFromDisclosedFields, type DisclosedField } from "./recruiter-disclose";
import { ROLES } from "../constants/roles";
import { ssiService } from "./ssi.service";
import type { CredentialDocument } from "./credential-document.service";

function publicAssessmentCommitment(document: unknown): CredentialView["assessmentCommitment"] {
  const read = readAssessmentCommitment(document);
  return read.status === "ok" ? read.claim : undefined;
}

function rowToView(row: CredentialRow): CredentialView {
  return {
    id: row.credential_uri,
    name: row.name,
    type: row.credential_types,
    issuer: row.issuer_name,
    issuerDid: row.issuer_did,
    holderDid: row.holder_did,
    validFrom: row.valid_from,
    verification: row.verification_status,
    attestation: row.attestation_status,
    supportingRecords: row.supporting_records,
    skill: row.skill_name ?? "—",
    assessmentCommitment: publicAssessmentCommitment(row.credential_document) ?? undefined,
    proof: (row.proof as Record<string, unknown>) ?? undefined,
    anchorStatus: row.anchor_status ?? undefined,
    anchorTxId: row.anchor_tx_id ?? null,
    anchoredAt: row.anchored_at ?? null,
  };
}

function issuerDidFromInstitution(institution: string): string {
  const slug = institution.toLowerCase().replace(/\s+/g, "");
  return `did:web:issuer.${slug}.edu.pk`;
}

export function assertIssuedDocumentMatchesHolderDid(
  document: CredentialDocument,
  holderDid: string,
): void {
  if (document.credentialSubject.id !== holderDid) {
    throw new AppError("credentialSubject.id must match the proven holder DID", 500);
  }
}

type CredentialsDb = {
  from: (table: string) => {
    select: (columns: string) => any;
    insert: (row: Record<string, unknown>) => any;
    update: (row: Record<string, unknown>) => any;
  };
};

export type CredentialsServiceDeps = {
  db?: CredentialsDb;
  requireProvenHolderDid?: (userId: string) => Promise<string>;
  approveIssuance?: typeof ssiService.approveCredentialIssuance;
  signHash?: (hashHex: string) => string;
  verifyHash?: typeof verifyCredentialHash;
};

async function callerHasActiveShare(learnerId: string): Promise<boolean> {
  const { data: walletShares, error } = await supabaseService.client
    .from("selective_disclosure_presentations")
    .select("expires_at, revoked_at, disclosed_payload")
    .eq("learner_id", learnerId)
    .is("revoked_at", null);

  if (error) {
    if (/schema cache|does not exist|could not find the table/i.test(error.message)) return false;
    throw new AppError("Not authorized to read this learner's credentials", 403);
  }

  return (walletShares ?? []).some((row) =>
    shareListedForRecruiters({
      revokedAt: typeof row.revoked_at === "string" ? row.revoked_at : null,
      expiresAt: typeof row.expires_at === "string" ? row.expires_at : null,
      disclosedPayload: row.disclosed_payload,
    }),
  );
}

async function assertCanReadLearner(caller: AuthCaller, ownerId: string): Promise<void> {
  const hasActiveShare = caller.roles.includes(ROLES.ADMIN)
    ? true
    : caller.roles.includes(ROLES.RECRUITER)
      ? await callerHasActiveShare(ownerId)
      : false;
  if (!canReadLearnerData({ caller, ownerId, hasActiveShare })) {
    throw new AppError("Not authorized to read this learner's credentials", 403);
  }
}

function recruiterLimited(caller: AuthCaller, ownerId: string): boolean {
  return caller.id !== ownerId
    && caller.roles.includes(ROLES.RECRUITER)
    && !caller.roles.includes(ROLES.ADMIN);
}

function disclosedFieldsFromUnknown(value: unknown): DisclosedField[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const record = item as Record<string, unknown>;
    const id = typeof record.id === "string" ? record.id : "";
    const fieldValue = record.value;
    if (!id) return [];
    return [{
      id,
      label: typeof record.label === "string" ? record.label : undefined,
      value: fieldValue == null ? "" : String(fieldValue),
    }];
  });
}

async function disclosedCredentialViews(
  learnerId: string,
  credentialUri?: string,
): Promise<Partial<CredentialView>[]> {
  const query = supabaseService.client
    .from("presentations")
    .select("disclosed_fields, credentials ( credential_uri )")
    .eq("candidate_user_id", learnerId)
    .eq("revoked", false);
  const { data, error } = await query;
  if (error && !/schema cache|does not exist|could not find the table/i.test(error.message)) {
    throw new AppError(error.message, 500);
  }

  const views: Partial<CredentialView>[] = [];
  for (const row of data ?? []) {
    const rawCred = (row as { credentials?: { credential_uri?: string } | { credential_uri?: string }[] }).credentials;
    const cred = Array.isArray(rawCred) ? rawCred[0] : rawCred;
    const uri = cred?.credential_uri;
    if (credentialUri && uri !== credentialUri) continue;
    views.push(credentialFromDisclosedFields(
      disclosedFieldsFromUnknown((row as { disclosed_fields?: unknown }).disclosed_fields),
      uri ? { id: uri } : undefined,
    ));
  }
  return views;
}

function unavailableAssessmentStore(): AppError {
  return new AppError("Trusted assessment commitments are not available for issuance", 409);
}

function mapAttempt(row: Record<string, unknown>): AssessmentAttemptRecord {
  return {
    id: typeof row.id === "string" ? row.id : "",
    learnerUserId: typeof row.learner_user_id === "string" ? row.learner_user_id : "",
    skillId: typeof row.skill_id === "string" ? row.skill_id : null,
    status: typeof row.status === "string" ? row.status : "",
    passed: row.passed === true,
    percentage: typeof row.percentage === "number" || typeof row.percentage === "string" ? row.percentage : null,
    commitment: typeof row.commitment === "string" ? row.commitment : null,
    commitmentScheme: typeof row.commitment_scheme === "string" ? row.commitment_scheme : null,
    commitmentCircuitId: typeof row.commitment_circuit_id === "string" ? row.commitment_circuit_id : null,
    commitmentVersion: typeof row.commitment_version === "number" ? row.commitment_version : null,
    submittedAt: typeof row.submitted_at === "string" ? row.submitted_at : null,
    createdAt: typeof row.created_at === "string" ? row.created_at : null,
  };
}

function mapOpening(row: Record<string, unknown> | null): {
  score: number;
  blinding: string;
  learnerId: string;
  attemptId: string;
} | null {
  if (!row) return null;
  const score = typeof row.score === "number"
    ? row.score
    : typeof row.score === "string" && /^(0|[1-9][0-9]*)$/.test(row.score)
      ? Number(row.score)
      : null;
  if (score === null || !Number.isInteger(score)) return null;
  if (typeof row.blinding !== "string" || typeof row.learner_user_id !== "string" || typeof row.attempt_id !== "string") {
    return null;
  }
  return {
    score,
    blinding: row.blinding,
    learnerId: row.learner_user_id,
    attemptId: row.attempt_id,
  };
}

async function resolveAssessmentCommitment(
  db: CredentialsDb,
  userId: string,
  skillId: string,
): Promise<AssessmentCommitmentClaim> {
  const { data, error } = await db
    .from("mcq_task_attempts")
    .select("id, learner_user_id, skill_id, status, passed, percentage, submitted_at, created_at, commitment, commitment_scheme, commitment_circuit_id, commitment_version")
    .eq("learner_user_id", userId)
    .eq("skill_id", skillId);

  if (error) {
    if (isMissingColumnError(error) || isMissingRelationError(error)) throw unavailableAssessmentStore();
    throw new AppError(error.message, 500);
  }

  const selected = selectTrustedAssessmentAttempt({
    learnerId: userId,
    skillId,
    attempts: (data ?? []).map((row: unknown) => mapAttempt(row as Record<string, unknown>)),
  });
  if (!selected.ok) throw new AppError(selected.message, selected.status);

  const { data: openingRow, error: openingError } = await db
    .from("assessment_openings")
    .select("attempt_id, learner_user_id, score, blinding")
    .eq("attempt_id", selected.attempt.id)
    .eq("learner_user_id", userId)
    .maybeSingle();

  if (openingError) {
    if (isMissingColumnError(openingError) || isMissingRelationError(openingError)) throw unavailableAssessmentStore();
    throw new AppError(openingError.message, 500);
  }

  const checked = await assertTrustedOpening({
    learnerId: userId,
    attempt: selected.attempt,
    assessmentCommitment: selected.assessmentCommitment,
    opening: mapOpening((openingRow as Record<string, unknown> | null) ?? null),
  });
  if (!checked.ok) throw new AppError(checked.message, checked.status);
  return selected.assessmentCommitment;
}

export class CredentialsService {
  private readonly db: CredentialsDb;
  private readonly requireProvenHolderDid: (userId: string) => Promise<string>;
  private readonly approveIssuance: typeof ssiService.approveCredentialIssuance;
  private readonly signHash: (hashHex: string) => string;
  private readonly verifyHash: typeof verifyCredentialHash;

  constructor(deps: CredentialsServiceDeps = {}) {
    this.db = deps.db ?? (supabaseService.client as unknown as CredentialsDb);
    this.requireProvenHolderDid = deps.requireProvenHolderDid
      ?? ((id) => ssiService.requireProvenHolderDid(id));
    this.approveIssuance = deps.approveIssuance ?? ssiService.approveCredentialIssuance.bind(ssiService);
    this.signHash = deps.signHash ?? signCredentialHash;
    this.verifyHash = deps.verifyHash ?? verifyCredentialHash;
  }

  private async readIssuanceScope(userId: string, skillId: string) {
    const { data: skill, error: skillErr } = await this.db
      .from("declared_skills")
      .select("*")
      .eq("id", skillId)
      .maybeSingle();

    if (skillErr) throw new AppError(skillErr.message, 500);
    if (!skill) throw new AppError("Skill not found", 404);
    if (skill.user_id !== userId) throw new AppError("Skill does not belong to the authenticated learner", 403);

    const { data: evidenceRows, error: evidenceErr } = await this.db
      .from("supporting_records")
      .select("source, title, url, content_hash")
      .eq("user_id", userId)
      .eq("skill_id", skillId);

    if (evidenceErr) throw new AppError(evidenceErr.message, 500);

    const eligibility = {
      skillOwnerId: String(skill.user_id),
      requestUserId: userId,
      pipelineStage: String(skill.pipeline_stage ?? ""),
      evidence: (evidenceRows ?? []).map((row: Record<string, unknown>) => ({
        source: String(row.source ?? ""),
        title: typeof row.title === "string" ? row.title : undefined,
        url: typeof row.url === "string" ? row.url : null,
        contentHash: typeof row.content_hash === "string" ? row.content_hash : null,
      })),
    };
    return { skill, evidenceRows, eligibility };
  }

  private async latestVersion(userId: string, skillName: string) {
    const { data, error } = await this.db.from("competency_credential_versions")
      .select("id, status, credential_id, version_number")
      .eq("learner_user_id", userId).eq("competency_key", competencyKey(skillName))
      .order("version_number", { ascending: false }).limit(1).maybeSingle();
    if (error && !isMissingRelationError(error)) throw new AppError(error.message, 500);
    return data;
  }

  async readiness(userId: string, skillId: string) {
    const { skill, eligibility } = await this.readIssuanceScope(userId, skillId);
    const version = await this.latestVersion(userId, String(skill.name));
    const credential = version && version.status !== "issued"
      ? null
      : await this.findActiveCredentialForSkill(userId, skillId, String(skill.name), version ?? undefined);
    const state = {
      versionId: version?.id ?? null,
      credentialId: credential?.id ?? null,
      anchorStatus: credential?.anchor_status ?? null,
      eligible: false,
    };
    const unavailable = (reason: string) => ({ ...state, ready: false, reason });
    if (credential) return unavailable("Credential is in your wallet");
    if (version) return unavailable("This competency version requires issuer validation.");
    try {
      await resolveAssessmentCommitment(this.db, userId, skillId);
    } catch (error) {
      if (!(error instanceof AppError) || error.statusCode !== 409) throw error;
      return unavailable(error.message);
    }
    if (!evidenceMeetsTrustTier(eligibility.evidence)) {
      return unavailable("Link qualifying supporting evidence to this competency.");
    }
    const gate = await this.checkIssuanceEvidence(skillId, eligibility);
    if (!gate.ok) return unavailable(gate.message);
    try {
      await this.requireProvenHolderDid(userId);
    } catch (error) {
      if (!(error instanceof AppError) || error.statusCode !== 409) throw error;
      return { ...unavailable(error.message), eligible: true };
    }
    return { ...state, eligible: true, ready: true, reason: null };
  }

  private async checkIssuanceEvidence(skillId: string, eligibility: IssuanceGateInput) {
    const gate = evaluateIssuanceEligibility(eligibility);
    if (gate.ok || eligibility.pipelineStage !== PIPELINE_STAGE.EVIDENCE_LINKED) return gate;

    const supportingUrls = new Set(eligibility.evidence
      .filter((row) => row.source.trim() === GITHUB_EVIDENCE_SOURCE && qualifyingGitHubTitle(row.title))
      .map((row) => normalizeGitHubRepoUrl(row.url))
      .filter(Boolean));
    if (supportingUrls.size > 0) {
      const userId = eligibility.requestUserId;
      const [connection, repos] = await Promise.all([
        this.db.from("github_connections").select("github_username").eq("user_id", userId).maybeSingle(),
        this.db.from("github_repos").select("github_username, github_url, repo_name").eq("user_id", userId).eq("linked_skill_id", skillId),
      ]);
      if (connection.error || repos.error) throw new AppError("Could not check linked GitHub evidence", 503);

      const username = String(connection.data?.github_username ?? "").trim().toLowerCase();
      const matches = username && (repos.data ?? []).some((row: Record<string, unknown>) =>
        String(row.github_username ?? "").trim().toLowerCase() === username
        && Boolean(qualifyingGitHubTitle(typeof row.repo_name === "string" ? row.repo_name : null))
        && supportingUrls.has(normalizeGitHubRepoUrl(typeof row.github_url === "string" ? row.github_url : null)),
      );
      if (matches) return { ok: true } as const;
    }
    return { ok: false, status: 409, message: "Link qualifying GitHub evidence from your connected account to this competency." } as const;
  }

  async issue(userId: string, input: IssueCredentialInput): Promise<CredentialView> {
    const { skill, evidenceRows, eligibility } = await this.readIssuanceScope(userId, input.skillId);
    const gate = await this.checkIssuanceEvidence(input.skillId, eligibility);
    if (!gate.ok) throw new AppError(gate.message, gate.status);

    const holderDid = await this.requireProvenHolderDid(userId);
    const assessmentCommitment = await resolveAssessmentCommitment(this.db, userId, input.skillId);
    await this.approveIssuance(userId, input.skillId, holderDid, input.approval);
    const version = await this.latestVersion(userId, String(skill.name));
    if (version) throw new AppError("This competency version requires issuer validation.", 409);
    const activeExisting = await this.findActiveCredentialForSkill(userId, input.skillId, String(skill.name));
    if (activeExisting) return rowToView(activeExisting);

    const { data: profile } = await this.db
      .from("learner_profiles")
      .select("institution_name, holder_did")
      .eq("user_id", userId)
      .maybeSingle();

    const institution = (profile?.institution_name as string) ?? "CUST";
    const issuerDid = issuerDidFromInstitution(institution);
    const credentialUri = generateCredentialUri(userId, skill.name);

    const evidenceHashes = sortedEvidenceHashes(
      (evidenceRows ?? []).map((row: Record<string, unknown>) => {
        if (typeof row.content_hash === "string" && row.content_hash.length > 0) {
          return row.content_hash;
        }
        return hashEvidenceMetadata({
          source: String(row.source ?? ""),
          title: String(row.title ?? ""),
          url: typeof row.url === "string" ? row.url : null,
        });
      }),
    );

    const validFrom = new Date().toISOString();
    const built = buildCredentialDocument({
      credentialUri,
      issuerDid,
      holderDid,
      skill: skill.name as string,
      skillId: input.skillId,
      evidenceCount: evidenceHashes.length,
      evidenceHashes,
      validFrom,
      assessmentCommitment,
    });
    // Issuer-bound SD digests for hideable claims (salts stored after insert when table exists).
    let document: Record<string, unknown> = built.document as unknown as Record<string, unknown>;
    let sha256Hash = built.sha256Hash;
    let pendingSdClaims: Array<{ claimId: string; value: string; salt: string }> = [];
    try {
      const {
        attachSelectiveDisclosureToDocument,
        buildSelectiveDisclosureManifest,
        createClaimSalt,
      } = await import("./sd-claim-disclosure");
      const { generateSha256Hash } = await import("../utils/generateHash");
      const { canonicalizeJson } = await import("../utils/canonicalize");
      pendingSdClaims = [
        { claimId: "competency_name", value: String(skill.name), salt: createClaimSalt() },
        { claimId: "holder_did", value: holderDid, salt: createClaimSalt() },
        { claimId: "issue_date", value: validFrom, salt: createClaimSalt() },
      ];
      const manifest = buildSelectiveDisclosureManifest(pendingSdClaims);
      document = attachSelectiveDisclosureToDocument(built.document, manifest) as unknown as Record<string, unknown>;
      sha256Hash = generateSha256Hash(canonicalizeJson(document));
    } catch (sdError) {
      // Do not treat non-SD credentials as cryptographic selective disclosure.
      console.error(JSON.stringify({
        level: "error",
        event: "credential_sd_attach_failed",
        message: sdError instanceof Error ? sdError.message : String(sdError),
      }));
      document = built.document as unknown as Record<string, unknown>;
      sha256Hash = built.sha256Hash;
      pendingSdClaims = [];
    }
    assertIssuedDocumentMatchesHolderDid(document as unknown as typeof built.document, holderDid);

    const proofValue = this.signHash(sha256Hash);
    const proof = {
      type: CREDENTIAL_PROOF_TYPE,
      cryptosuite: CREDENTIAL_CRYPTOSUITE,
      created: validFrom,
      verificationMethod: issuerVerificationMethod(issuerDid),
      proofValue,
      proofPurpose: "assertionMethod",
    };

    const insertRow = {
      user_id: userId,
      credential_uri: credentialUri,
      name: `${skill.name} Competency Credential`,
      credential_types: ["VerifiableCredential", "OpenBadgeCredential"],
      issuer_name: institution,
      issuer_did: issuerDid,
      holder_did: holderDid,
      valid_from: validFrom,
      verification_status: CREDENTIAL_VERIFICATION.VERIFIED,
      attestation_status: "Approved",
      supporting_records: evidenceHashes.length,
      skill_name: skill.name,
      proof,
      credential_document: document,
      credential_hash: sha256Hash,
      anchor_status: "pending",
    };

    const { data, error } = await this.db
      .from("credentials")
      .insert(insertRow)
      .select("*")
      .single();

    if (error) {
      // Concurrent issuance: return the winner instead of re-signing.
      if (isUniqueViolation(error)) {
        const raced = await this.findActiveCredentialForSkill(userId, input.skillId, String(skill.name));
        if (raced) return rowToView(raced);
      }
      throw new AppError(error.message, 500);
    }

    if (pendingSdClaims.length > 0 && data?.id) {
      try {
        const { generateSha256Hash } = await import("../utils/generateHash");
        for (const claim of pendingSdClaims) {
          await this.db.from("credential_sd_claims").insert({
            credential_id: data.id,
            claim_id: claim.claimId,
            salt: claim.salt,
            value_fingerprint: generateSha256Hash(claim.value),
          });
        }
      } catch {
        // Salt table may be missing until migration; signed SD digests still remain on the credential.
      }
    }

    await this.db
      .from("declared_skills")
      .update({
        pipeline_stage: PIPELINE_STAGE.IN_WALLET,
        status: SKILL_STATUS.CREDENTIAL_ISSUED,
        last_credential_sync_at: new Date().toISOString(),
      })
      .eq("user_id", userId)
      .eq("id", input.skillId);

    return rowToView(data as CredentialRow);
  }

  private async findActiveCredentialForSkill(
    userId: string,
    skillId: string,
    skillName: string,
    version?: { id: string; credential_id: string | null; version_number: number },
  ): Promise<CredentialRow | null> {
    if (version && !version.credential_id) return null;
    let query = this.db
      .from("credentials")
      .select("*")
      .eq("user_id", userId)
      .eq("skill_name", skillName)
      .is("revoked_at", null);
    if (version) query = query.eq("id", version.credential_id!);
    const { data, error } = await query.order("valid_from", { ascending: false });
    if (error) throw new AppError(error.message, 500);
    return ((data ?? []) as Array<CredentialRow & { competency_version_id?: string | null }>).find((row) => {
      if (row.verification_status !== CREDENTIAL_VERIFICATION.VERIFIED
        || ["pending", "failed", "revoked"].includes(row.revoke_status ?? "")) return false;
      if ((row.competency_version_id ?? null) !== (version?.id ?? null)) return false;
      const document = row.credential_document as unknown as CredentialDocument | null;
      const subject = document?.credentialSubject;
      if (!row.holder_did || !subject || subject.id !== row.holder_did || subject.skill !== skillName
        || document?.id !== row.credential_uri || document.issuer !== row.issuer_did) return false;
      const issuedAt = Date.parse(row.valid_from);
      if (!Number.isFinite(issuedAt) || issuedAt !== Date.parse(document.validFrom)) return false;
      if (subject.skillId && subject.skillId !== skillId) return false;
      const claim = subject.competencyVersion;
      if (version ? claim?.versionNumber !== version.version_number || claim.competencyKey !== competencyKey(skillName) : claim) return false;
      const hash = recomputeStoredDocumentHash(document);
      const proof = (row.proof as { proofValue?: unknown } | null)?.proofValue;
      return Boolean(hash && hash === row.credential_hash && typeof proof === "string" && this.verifyHash(hash, proof));
    }) ?? null;
  }

  async getByUri(credentialUri: string, caller: AuthCaller): Promise<CredentialView | Partial<CredentialView>> {
    const { data, error } = await supabaseService.client
      .from("credentials")
      .select("*")
      .eq("credential_uri", credentialUri)
      .maybeSingle();

    if (error) throw new AppError(error.message, 500);
    if (!data) throw new AppError("Credential not found", 404);
    const row = data as CredentialRow;
    await assertCanReadLearner(caller, row.user_id);
    if (recruiterLimited(caller, row.user_id)) {
      const disclosed = await disclosedCredentialViews(row.user_id, credentialUri);
      if (disclosed[0]) return disclosed[0];
      throw new AppError("Not authorized to read this learner's credentials", 403);
    }
    return {
      ...rowToView(row),
      ledgerAnchorStatus: await resolveWalletLedgerAnchorStatus(row as WalletLedgerRow, getEvaluateLedgerService()),
    };
  }

  async getWallet(learnerId: string, caller: AuthCaller): Promise<Array<CredentialView | Partial<CredentialView>>> {
    await assertCanReadLearner(caller, learnerId);
    if (recruiterLimited(caller, learnerId)) {
      return disclosedCredentialViews(learnerId);
    }
    const { data, error } = await supabaseService.client
      .from("credentials")
      .select("*")
      .eq("user_id", learnerId)
      .order("valid_from", { ascending: false });

    if (error) throw new AppError(error.message, 500);
    const ledger = getEvaluateLedgerService();
    return Promise.all((data ?? []).map(async (row) => ({
      ...rowToView(row as CredentialRow),
      ledgerAnchorStatus: await resolveWalletLedgerAnchorStatus(row as WalletLedgerRow, ledger),
    })));
  }

  async share(userId: string, input: ShareCredentialInput): Promise<{ token: string; shareUrl: string }> {
    const { data: cred, error: credErr } = await supabaseService.client
      .from("credentials")
      .select("*")
      .eq("user_id", userId)
      .eq("credential_uri", input.credentialId)
      .maybeSingle();

    if (credErr) throw new AppError(credErr.message, 500);
    if (!cred) throw new AppError("Credential not found", 404);

    const issued = cred as CredentialRow;
    if (issued.revoked_at) {
      throw new AppError("Cannot create a presentation for a revoked credential", 409);
    }
    const ledger = getEvaluateLedgerService();
    if (issued.anchor_status === "anchored" && issued.credential_hash) {
      if (!ledger.isEnabled()) {
        throw new AppError("Cannot share while blockchain revocation status is unavailable", 503);
      }
      try {
        const onChain = await ledger.verifyCredential(issued.id, issued.credential_hash);
        if (!onChain.exists || !onChain.hashMatches) {
          throw new AppError("Cannot share a credential whose blockchain record does not match", 409);
        }
        if (onChain.status === "revoked") {
          throw new AppError("Cannot create a presentation for a revoked credential", 409);
        }
      } catch (err) {
        if (err instanceof AppError) throw err;
        throw new AppError("Cannot share while blockchain revocation status is unavailable", 503);
      }
    }

    const token = randomUUID();
    const expiresAt = new Date(
      Date.now() + (input.expiresInDays ?? 90) * 86_400_000,
    ).toISOString();

    const storedProof = (cred.proof as Record<string, unknown> | null) ?? {};

    const { error } = await supabaseService.client.from("presentations").upsert({
      token,
      user_id: userId,
      credential_id: cred.id,
      candidate_user_id: userId,
      recipient: input.recipient,
      recipient_did: input.recipientDid ?? "",
      expires_at: expiresAt,
      revoked: false,
      disclosed_fields: input.disclosedFields,
      hidden_fields: input.hiddenFields ?? [],
      proof: storedProof,
    });

    if (error) throw new AppError(error.message, 500);

    return { token, shareUrl: `/recruiter/verify/${encodeURIComponent(token)}` };
  }

  async revokeShare(userId: string, input: RevokeShareInput): Promise<void> {
    const { data, error } = await supabaseService.client
      .from("presentations")
      .update({ revoked: true })
      .eq("token", input.token)
      .eq("user_id", userId)
      .select("id")
      .maybeSingle();

    if (error) throw new AppError(error.message, 500);
    if (!data) throw new AppError("Share not found", 404);
  }
}

export const credentialsService = new CredentialsService();
