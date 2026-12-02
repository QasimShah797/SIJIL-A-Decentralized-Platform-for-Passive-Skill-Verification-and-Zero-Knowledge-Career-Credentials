# Chapter 4 — Section 4.3 Software Description

## Complete Implementation Code Snippets (4.3.13 – 4.3.23)

This document extracts report-ready implementation snippets from the current SIJIL codebase. Paths and function names match the repository as of the extraction date. Digital signature verification and Hyperledger Fabric anchor confirmation are treated as separate checks wherever both appear.

---

### 4.3.13 Snippet 13: Competency Review and Validation

**User Story:** E3-US2: Competency Review and Validation

**Description**

Competency review and validation is implemented as a multi-stage trust pipeline. Co-contributors submit peer reviews through a tokenized invite flow that verifies reviewer identity, prevents duplicate submission, and persists the review through a transactional RPC. For versioned competency credentials, trusted validation is issuer-gated: learners cannot self-validate, Moodle evidence cannot authorize a version, and each validation reference can be consumed only once (evidence-replay prevention). Practical and GitHub evidence must also bind to the correct attempt or repository and competency name before a version may advance.

**Code Snippet**

```typescript
// Peer review submit — invite checks, identity binding, RPC persistence
async submitReview(input: SubmitPeerReviewInput): Promise<PeerReviewRecordView> {
  const { data: invite } = await supabaseService.client
    .from("peer_review_invites")
    .select("*")
    .eq("token", input.token)
    .maybeSingle();

  if (!invite) throw new AppError("Review invite is invalid or expired", 404);
  if (invite.status === PEER_REVIEW_INVITE_STATUS.COMPLETED) {
    throw new AppError("Review already submitted", 409);
  }
  if (new Date(invite.expires_at as string) < new Date()) {
    throw new AppError("Review invite has expired", 410);
  }

  assertReviewerIdentityForInvite({
    invitedEmail: invite.contributor_email as string,
    invitedGithubLogin: verifiedContributor.handle ?? invite.contributor_name as string,
    submittedEmail: input.reviewerEmail,
    submittedGithub: input.reviewerGithubUsername,
  });

  const { data: result, error: reviewErr } = await supabaseService.client
    .rpc("submit_sijil_peer_review", {
      p_token: input.token,
      p_invite_id: invite.id,
      p_review: payload,
    });
  if (reviewErr?.code === "23505" || result?.status === "completed") {
    throw new AppError("Review already submitted", 409);
  }
  if (result?.status === "expired") throw new AppError("Review invite has expired", 410);
  if (result?.status === "invalid") throw new AppError("Review invite is invalid or expired", 404);
  if (reviewErr || result?.status !== "submitted" || !result.review) {
    throw new AppError("Failed to store review", 500);
  }
  return rowToPeerReview(result.review as Record<string, unknown>);
}

// Issuer-trusted validation with replay and scope guards
export function acceptTrustedValidation(input: {
  actor: "learner" | "issuer";
  version: CompetencyVersion;
  policy: TrustedPolicyRecord | null;
  usedValidationReferences: string[];
  usedEvidenceReferences: string[];
  credentialSkillName?: string | null;
  linkedCompetencyName?: string | null;
  previousAttemptIds?: string[];
}): string {
  if (input.actor !== "issuer") rejectLearnerValidation();
  if (input.version.status === "issued") throw new AppError("This version is already issued.", 409);
  if (input.version.evidenceSource === "moodle") throw new AppError(MOODLE_VALIDATOR_MISSING, 409);
  if (input.usedEvidenceReferences.includes(input.version.evidenceReference)) {
    throw new AppError("This evidence record is already used for another version.", 409);
  }
  const policy = input.policy;
  if (!policy || policy.learnerUserId !== input.version.learnerUserId
      || policy.evidenceRef !== input.version.evidenceReference) {
    throw new AppError("No trusted validation record matches this evidence.", 409);
  }
  if (policy.outcome !== "MEETS_THRESHOLD") {
    throw new AppError("This evidence has not passed trusted validation.", 409);
  }
  if (input.usedValidationReferences.includes(policy.id)) {
    throw new AppError("That validation record was already used.", 409);
  }
  // practical / github scope binding omitted for brevity — see source
  return policy.id;
}
```

**Positive / negative validation (existing tests)**

```typescript
// backend/src/services/versioned-issuance.test.ts
assert.throws(
  () => acceptTrustedValidation({ actor: "learner", version, policy, ...bound }),
  (err: unknown) => err instanceof AppError && err.statusCode === 403,
); // negative: learner cannot validate
assert.throws(
  () => acceptTrustedValidation({ actor: "issuer", version, policy: { ...policy, outcome: "BELOW_THRESHOLD" }, ...bound }),
  /not passed/,
); // negative: threshold not met
assert.throws(
  () => acceptTrustedValidation({ actor: "issuer", version, policy, ...bound, usedValidationReferences: [policy.id] }),
  /already used/,
); // negative: validation replay
```

**Source:** `backend/src/services/peer-review.service.ts`, `backend/src/services/versioned-issuance.ts`, `backend/src/services/versioned-issuance.test.ts`

---

### 4.3.14 Snippet 14: Review and Validation Status Tracking

**User Story:** E3-US4: Review and Validation Status Tracking

**Description**

Review and validation status tracking derives an effective competency pipeline stage from stored skill state plus live signals (linked evidence, practical-task progress, peer-review count, and wallet membership). The Validation Trail aggregates supporting evidence rows and surfaces issuance readiness (`readyForIssuance` / `canIssue`) so the learner can see where each declared competency stands without inventing wallet-ready status from a passed attempt alone.

**Code Snippet**

```typescript
export function resolveEffectivePipelineStage(
  skill: { pipelineStage?: string },
  opts: {
    hasEvidence?: boolean;
    attemptPassed?: boolean;
    attemptInProgress?: boolean;
    attestationStatus?: string;
    inWallet?: boolean;
    peerReviewCount?: number;
  },
): PipelineStage {
  const stored = (skill.pipelineStage ?? "declared") as PipelineStage;

  // Wallet-ready is a backend eligibility state, never inferred from a passed attempt.
  if (opts.inWallet || stored === "in_wallet") return "in_wallet";
  if (stored === "wallet_ready") return "wallet_ready";
  void opts.attemptPassed;
  void opts.attestationStatus;

  if (
    stored === "institution_attestation_rejected"
    || stored === "institution_rejected"
    || stored === "verification_failed"
  ) {
    return "practical_task";
  }
  if (stored === "institution_attestation_pending" || stored === "verification_pending") {
    return stored;
  }
  if (stored === "peer_review") return "peer_review";
  if (stored === "practical_task") return "practical_task";

  if (opts.attemptInProgress) return "practical_task";
  if (opts.peerReviewCount && opts.peerReviewCount > 0) return "peer_review";
  if (opts.hasEvidence || stored === "evidence_linked") return "evidence_linked";

  return "declared";
}

// Validation Trail summary (excerpt)
const rawStage = resolveEffectivePipelineStage({ pipelineStage: progressStage }, {
  hasEvidence,
  attemptPassed: attempt?.passed === true || attempt?.status === "passed",
  attemptInProgress: !!attempt && ["in_progress", "submitted", "auto_submitted"].includes(attempt.status),
  inWallet,
  peerReviewCount: options?.includeAssessmentProgress ? undefined : skillReviews.length,
});

const pipelineStage = issuance?.eligible && !inWallet ? "wallet_ready" : rawStage;
const currentStageLabel = issuance?.eligible && !inWallet
  ? "Ready for Issuance"
  : pipelineStageLabel(pipelineStage);

return {
  skillId: skill.id,
  skill: skill.name,
  pipelineStage,
  currentStageLabel,
  reviewCount: skillReviews.length,
  readyForIssuance: issuance?.eligible === true,
  canIssue: issuance?.eligible === true && issuance.ready === true,
  issuanceReason: issuance?.reason ?? null,
  rows,
};
```

**Positive / negative validation (existing tests)**

```typescript
// src/test/competency-pipeline.test.ts
expect(resolveEffectivePipelineStage({ pipelineStage: "wallet_ready" }, {})).toBe("wallet_ready");
// institution rejection maps back to practical_task (negative path for attestation)
```

**Source:** `src/lib/competency-pipeline.ts`, `src/lib/db/validation.ts`, `src/test/competency-pipeline.test.ts`

---

### 4.3.15 Snippet 15: Credential Generation and Issuance

**User Story:** E4-US1: Credential Generation and Issuance

**Description**

Credential generation builds a canonical verifiable credential document bound to the learner’s proven holder DID, evidence content hashes, and optional selective-disclosure claim digests. Issuance requires an Ed25519 ownership approval over a challenge (`SIJIL-CREDENTIAL-ISSUE-v1`), then signs the document hash with the issuer Ed25519 key (`eddsa-jcs-2022` / `DataIntegrityProof`). The credential is stored with `anchor_status: "pending"` for later Fabric anchoring. Versioned issuance separately signs competency-version metadata and refuses replay of used validation events.

**Code Snippet**

```typescript
// DID-bound issuance approval (learner Ed25519)
async approveCredentialIssuance(
  userId: string, skillId: string, holderDid: string,
  approval?: { challengeId: string; signature: string },
): Promise<void> {
  if (!approval) throw new AppError("Unlock your identity to issue this credential.", 403);
  const challenge = await this.challenges.peek(approval.challengeId, userId);
  const binding = canonicalSsiBindingFromDid(holderDid);
  const payload = `SIJIL-CREDENTIAL-ISSUE-v1\nskillId=${skillId}\n${challenge.payload}`;
  if (!verifyEd25519Utf8(
    binding.publicKey,
    ownershipMessage(payload, binding.did),
    approval.signature,
  )) {
    throw new AppError("Credential issuance approval could not be verified.", 403);
  }
  await this.challenges.consume(approval.challengeId, userId);
}

// Issuer Ed25519 hash signing
export function signCredentialHash(hashHex: string): string {
  return signSha256Hash(hashHex, requirePrivateKeyPem());
}
export function verifyCredentialHash(hashHex: string, proofValue: string): boolean {
  return verifySha256Hash(hashHex, proofValue, requirePublicKeyPem());
}

// Issue path (document build → SD attach → sign → store)
const holderDid = await this.requireProvenHolderDid(userId);
await this.approveIssuance(userId, input.skillId, holderDid, input.approval);
const built = buildCredentialDocument({
  credentialUri, issuerDid, holderDid,
  skill: skill.name as string,
  skillId: input.skillId,
  evidenceCount: evidenceHashes.length,
  evidenceHashes,
  validFrom,
  assessmentCommitment,
});
assertIssuedDocumentMatchesHolderDid(document, holderDid);

const proofValue = this.signHash(sha256Hash);
const proof = {
  type: CREDENTIAL_PROOF_TYPE,       // DataIntegrityProof
  cryptosuite: CREDENTIAL_CRYPTOSUITE, // eddsa-jcs-2022
  created: validFrom,
  verificationMethod: issuerVerificationMethod(issuerDid),
  proofValue,
  proofPurpose: "assertionMethod",
};

const insertRow = {
  user_id: userId,
  credential_uri: credentialUri,
  holder_did: holderDid,
  issuer_did: issuerDid,
  proof,
  credential_document: document,
  credential_hash: sha256Hash,
  anchor_status: "pending", // Fabric anchoring is a separate later step
  // ...
};
```

**Positive / negative validation (existing tests)**

```typescript
// backend/src/services/versioned-issuance.test.ts
assert.equal(signed.document.credentialSubject.competencyVersion?.versionNumber, 2);
assert.equal(signed.document.credentialSubject.competencyVersion?.previousCredentialId, V1);
assert.equal(verified.checks.signature, "valid"); // signature check independent of ledger
assert.equal(verified.status, "ledger_unavailable"); // ledger off ≠ signature failure
assert.throws(
  () => acceptTrustedValidation({ actor: "issuer", version, policy, ...bound, previousAttemptIds: ["…"] }),
  /cannot reuse/,
); // negative: evidence / validation replay
```

**Source:** `backend/src/services/ssi.service.ts`, `backend/src/services/signing.service.ts`, `backend/src/services/credentials.service.ts`, `backend/src/services/versioned-issuance.ts`, `backend/src/services/versioned-issuance.test.ts`

---

### 4.3.16 Snippet 16: Credential Storage, Access, and Proof Viewing

**User Story:** E4-US2: Credential Storage, Access, and Proof Viewing

**Description**

Issued credentials are persisted in Postgres (`credentials` table) with document, hash, proof, and holder/issuer DIDs. Wallet access loads the learner’s credentials after authorization, attaching a live ledger-anchor status badge when Fabric evaluation is available. Recruiters who are not the owner receive only disclosed projections (`disclosedCredentialViews`), not full wallet rows. Proof viewing uses the stored `DataIntegrityProof` material and separate ledger status resolution so signature presence is not confused with blockchain confirmation.

**Code Snippet**

```typescript
async getWallet(
  learnerId: string,
  caller: AuthCaller,
): Promise<Array<CredentialView | Partial<CredentialView>>> {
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
    ledgerAnchorStatus: await resolveWalletLedgerAnchorStatus(
      row as WalletLedgerRow,
      ledger,
    ),
  })));
}
```

**Positive / negative validation (existing tests)**

```typescript
// Wallet ledger status tests distinguish pending / anchored / unavailable
// backend/src/services/wallet-ledger-status.test.ts
// Recruiter projection hides raw proof material in disclose helpers
// backend/src/services/recruiter-disclose.test.ts — assert.equal(view.proof, undefined)
```

**Source:** `backend/src/services/credentials.service.ts`, `backend/src/services/wallet-ledger-status.ts`, `backend/src/services/recruiter-disclose.ts`

---

### 4.3.17 Snippet 17: Secure Credential Sharing and Selective Disclosure

**User Story:** E4-US3: Secure Credential Sharing and Selective Disclosure

**Description**

Secure sharing freezes a learner-selected disclosed payload, hashes it, and attaches a server-attested HMAC selective-disclosure proof (`hmac-sha256-2026`) that binds learner identity, competency id, payload hash, and share lifetime. Timestamps are canonicalized so Postgres timestamptz round-trips cannot invalidate an untampered proof. Separately, issuer-bound cryptographic selective disclosure embeds salted claim digests in the credential document; released disclosures must match the signed manifest digests or verification fails closed.

**Code Snippet**

```typescript
export function buildSelectiveDisclosureProof(params: {
  learnerDid: string | null;
  competencyId: string;
  learnerId: string;
  payloadHash: string;
  createdAt: string;
  expiresAt: string | null;
}): SelectiveDisclosureProof {
  const createdAt = canonicalProofTimestamp(params.createdAt);
  if (!createdAt) throw new Error("Presentation createdAt is required");
  const expiresAt = canonicalProofTimestamp(params.expiresAt);
  const learnerDid = params.learnerDid ?? `did:sijil:learner:${params.learnerId}`;

  const proofMaterial = canonicalizeJson({
    learnerDid,
    competencyId: params.competencyId,
    learnerId: params.learnerId,
    payloadHash: params.payloadHash,
    createdAt,
    expiresAt,
  });

  const proofValue = createHmac("sha256", presentationSigningSecret())
    .update(proofMaterial)
    .digest("hex");

  return {
    type: "SignedVerifiablePresentation",
    cryptosuite: "hmac-sha256-2026",
    created: createdAt,
    verificationMethod: `${learnerDid}#wallet-key-1`,
    proofValue: `0x${proofValue}`,
    proofPurpose: "assertionMethod",
  };
}

export function verifyDisclosuresAgainstManifest(
  manifest: SelectiveDisclosureManifest,
  disclosures: SdDisclosure[],
): { ok: true; releasedDigests: string[]; withheldDigests: string[] }
  | { ok: false; reason: string } {
  const signed = new Set(manifest.sd);
  const released: string[] = [];
  for (const item of disclosures) {
    if (!item.claimId || typeof item.value !== "string" || typeof item.salt !== "string") {
      return { ok: false, reason: "malformed_disclosure" };
    }
    const digest = digestClaim(item.salt, item.claimId, item.value);
    if (!signed.has(digest)) {
      return { ok: false, reason: "digest_not_in_signed_manifest" };
    }
    released.push(digest);
  }
  const withheld = manifest.sd.filter((d) => !new Set(released).has(d));
  return { ok: true, releasedDigests: released, withheldDigests: withheld };
}

// Wallet share persistence (excerpt)
const payloadHash = hashDisclosurePayload(disclosedPayload);
const proof = buildSelectiveDisclosureProof({
  learnerDid: record.learnerDid,
  competencyId,
  learnerId: userId,
  payloadHash,
  createdAt,
  expiresAt,
});
const shareRow = {
  disclosed_payload: disclosedPayload,
  payload_hash: payloadHash,
  proof_type: "SignedSelectiveDisclosure",
  proof_value: proof.proofValue,
  verification_method: proof.verificationMethod,
  share_token_hash: tokenHash,
  expires_at: expiresAt,
  revoked_at: null,
};
```

**Positive / negative validation (existing tests)**

```typescript
// backend/src/services/proof.service.test.ts
assert.equal(verifySelectiveDisclosureProof({ ...BASE, createdAt, expiresAt, proof }), true); // positive
assert.equal(
  verifySelectiveDisclosureProof({ ...BASE, payloadHash: "ff".repeat(32), proof }),
  false,
); // negative: tampered payload hash
assert.equal(
  verifySelectiveDisclosureProof({ ...BASE, competencyId: "00000000-0000-4000-8000-000000000099", proof }),
  false,
); // negative: identity / competency swap
```

**Source:** `backend/src/services/proof.service.ts`, `backend/src/services/sd-claim-disclosure.ts`, `backend/src/services/wallet.service.ts`, `backend/src/services/proof.service.test.ts`

---

### 4.3.18 Snippet 18: Access Candidate Profile and Verified Competencies

**User Story:** E5-US1: Access Candidate Profile and Verified Competencies

**Description**

Recruiters may open a candidate profile only when an active, valid share authorizes access. `getCandidate` loads active shared credentials for the recruiter–learner pair, enforces `canReadLearnerData`, and builds a detail view from disclosed fields only (name, top skill, evidence counts, attestation summary, confirmed private results). Without a visible share, the API returns authorization failure or null rather than exposing the learner wallet.

**Code Snippet**

```typescript
async getCandidate(
  candidateId: string,
  caller: AuthCaller,
  accessToken?: string,
): Promise<CandidateDetailView | null> {
  const sharedCredentials = await listActiveSharedCredentials(
    candidateId,
    caller.id,
    accessToken,
  );
  const hasActiveShare = sharedCredentials.length > 0;
  if (!canReadLearnerData({ caller, ownerId: candidateId, hasActiveShare })) {
    throw new AppError("Not authorized to read this candidate", 403);
  }

  if (sharedCredentials.length === 0) return null;

  const name = extractDisclosedLearnerName(sharedCredentials) ?? "Learner";
  const topSkill = sharedCredentials.find((item) => item.skill)?.skill ?? "—";
  const evidence = sharedCredentials.reduce(
    (total, item) => total + countDisclosedEvidence(item),
    0,
  );

  return {
    id: candidateId,
    name,
    topSkill,
    evidence,
    reviews: 0,
    attestation: attestationFromShared(sharedCredentials),
    institution,
    credentialCount: sharedCredentials.length,
    confirmedPrivateResults: countConfirmedPrivateResults(sharedCredentials),
    sharedCredentials,
  };
}

export function classifyRecruiterCredentialAccess(input: {
  recruiterUserId: string;
  credentialId: string;
  skillName?: string | null;
  competencyId?: string | null;
  shares: RecruiterVerifyShareRow[];
  now?: Date;
}): "allowed" | "expired" | "revoked" | "forbidden" {
  // ... relate shares to credential / competency ...
  if (!related.length) return "forbidden";
  if (activeVisible.length) return "allowed";
  if (related.some((share) => Boolean(share.revokedAt))) return "revoked";
  // expired vs forbidden paths ...
  return "forbidden";
}

export function assertRecruiterCredentialAccess(access: ReturnType<typeof classifyRecruiterCredentialAccess>): void {
  if (access === "allowed") return;
  if (access === "expired") throw new AppError("This share has expired", 410);
  if (access === "revoked") throw new AppError("This share was revoked", 410);
  throw new AppError("Not authorized to verify this credential", 403);
}
```

**Positive / negative validation (existing tests)**

```typescript
// backend/src/services/recruiter-verify-access.test.ts
assert.equal(access, "forbidden"); // negative: no related share
assert.throws(() => assertRecruiterCredentialAccess("expired"), /expired/); // negative: expired share
```

**Source:** `backend/src/services/recruiter.service.ts`, `backend/src/services/recruiter-verify.ts`, `backend/src/services/learner-access.ts`

---

### 4.3.19 Snippet 19: Credential Verification and Proof Access

**User Story:** E5-US2: Credential Verification and Proof Access

**Description**

Public and recruiter credential verification load the stored credential, recompute the document hash, verify the issuer Ed25519 signature, check evidence integrity, then optionally confirm the Hyperledger Fabric anchor. Recruiter verification additionally requires share-based authorization before the same verification engine runs. Signature validity and ledger confirmation are separate outcomes (`verified` vs `ledger_missing` / `ledger_unavailable` / `pending_anchor`).

**Code Snippet**

```typescript
export async function verifyPublicCredential(idOrUri: string): Promise<CredentialVerifyResult> {
  let row = await loadCredentialByIdOrUri(idOrUri);
  if (!row) {
    return evaluateCredentialVerification(null, {
      verifySignature: () => false,
      ledger: getEvaluateLedgerService(),
    });
  }

  const evidence = await loadEvidenceIntegrity(row);
  return evaluateCredentialVerification(snapshotFromRow(row, evidence), {
    verifySignature: (hashHex, proofValue) => {
      try {
        return verifyCredentialHash(hashHex, proofValue);
      } catch {
        return false;
      }
    },
    ledger: getEvaluateLedgerService(),
  });
}

// Core evaluation — signature first, Fabric second
const recomputedHash = recomputeStoredDocumentHash(snapshot.storedDocument);
if (!recomputedHash || !snapshot.storedHash || recomputedHash !== snapshot.storedHash) {
  return baseResult(snapshot, verifiedAt, "tampered", recomputedHash ?? snapshot.storedHash, undefined, "invalid_document");
}
if (!snapshot.proofValue || !deps.verifySignature(recomputedHash, snapshot.proofValue)) {
  return baseResult(snapshot, verifiedAt, "tampered", recomputedHash, undefined, "invalid_signature");
}

const ledgerView = await readLedger(deps.ledger, snapshot.credentialId, recomputedHash);
if (ledgerView === "unavailable") {
  return baseResult(snapshot, verifiedAt, "ledger_unavailable", recomputedHash, detail, "ledger_unavailable");
}
if (!ledgerView.exists && snapshot.anchorStatus === "anchored") {
  // Anchoring gap — not treated as cryptographic tampering
  return baseResult(snapshot, verifiedAt, "ledger_missing", recomputedHash, detail, "missing_anchor");
}
if (!ledgerView.hashMatches) {
  return baseResult(snapshot, verifiedAt, "tampered", recomputedHash, detail, "ledger_hash_mismatch");
}
```

**Positive / negative validation (existing tests)**

```typescript
// backend/src/services/credential-verify.test.ts
assert.equal(result.status, "verified");          // positive: intact document + signature (+ ledger when present)
assert.equal(result.status, "tampered");           // negative: bad document / signature
assert.equal(result.status, "ledger_missing");     // signature may be valid; anchor absent
assert.equal(result.status, "ledger_unavailable"); // Fabric client unavailable — not signature failure
assert.equal(result.status, "not_found");          // negative: unknown id
assert.equal(result.status, "revoked");            // negative: revoked credential
```

**Source:** `backend/src/services/credential-verify.service.ts`, `backend/src/services/credential-verify.ts`, `backend/src/services/credential-verify.test.ts`

---

### 4.3.20 Snippet 20: Evidence-Based Data for Hiring Decisions

**User Story:** E5-US3: Evidence-Based Data for Hiring Decisions

**Description**

Hiring-oriented recruiter views are assembled only from disclosed share payloads. Candidate search and detail views aggregate disclosed evidence counts, attestation signals, and confirmed private-result tallies. Evidence category modes default to omit; exact marks and commit counts require explicit learner preferences. Cross-skill evidence is rejected so a recruiter cannot infer competencies the learner did not share.

**Code Snippet**

```typescript
export const DEFAULT_EVIDENCE_MODES: EvidenceModes = {
  practical_task_result: "omit",
  github_evidence: "omit",
  lms_evidence: "omit",
  peer_reviews: "omit",
};

function buildCandidateFromShares(
  learnerId: string,
  shares: SharedCredentialView[],
  profile: ProfileRow | undefined,
  reviewCount: number,
  displayName: string,
): CandidateView {
  const evidence = shares.reduce(
    (total, item) => total + countDisclosedEvidence(item),
    0,
  );
  return {
    id: learnerId,
    name: displayName,
    topSkill,
    evidence,
    reviews: reviewCount,
    attestation: attestationFromShared(shares),
    credentialCount: shares.length,
    // ...
  };
}

function countDisclosedEvidence(credential: SharedCredentialView): number {
  const evidence = asRecord(credential.disclosedPayload.evidence);
  // Counts only arrays / nested lists present in the disclosed payload
  return Object.values(evidence ?? {}).reduce(/* ... */, 0);
}
```

**Positive / negative validation (existing tests)**

```typescript
// backend/src/services/share-evidence-summary.test.ts
// refuses conflicting Moodle skill links / partial skill-name matches (negative)
// defaults keep exact values omitted until learner opts in (positive privacy default)
```

**Source:** `backend/src/services/recruiter.service.ts`, `backend/src/services/share-evidence-summary.ts`, `backend/src/services/share-evidence-summary.test.ts`

---

### 4.3.21 Snippet 21: Credential Integrity and Tamper Resistance

**User Story:** E6-US1: Credential Integrity and Tamper Resistance

**Description**

Integrity protection recomputes the canonical document hash and verifies the issuer Ed25519 signature before any ledger lookup. Document, signature, holder/issuer DID, evidence-hash, and ZKP mismatches yield `tampered`. Fabric confirmation is a distinct step: when the ledger client is disabled or unreachable the result is `ledger_unavailable`; when a credential is marked anchored but absent from the chain the result is `ledger_missing` (anchoring gap, not cryptographic forgery). When Fabric is enabled, `VerifyCredential` evaluates the on-chain hash via the `CredentialAnchor` chaincode.

**Code Snippet**

```typescript
// Signature / document integrity (local cryptographic checks)
if (!recomputedHash || recomputedHash !== snapshot.storedHash) {
  return baseResult(..., "tampered", ..., "invalid_document");
}
if (!deps.verifySignature(recomputedHash, snapshot.proofValue)) {
  return baseResult(..., "tampered", ..., "invalid_signature");
}

// Fabric anchor confirmation (separate from signature verification)
async verifyCredential(credentialId: string, hashValue: string): Promise<VerifyCredentialResult> {
  const contract = await this.getContract();
  const bytes = await contract.evaluateTransaction("VerifyCredential", credentialId, hashValue);
  return parseVerifyResult(bytes);
}

// Ledger enablement gate — disabled by default unless FABRIC_ENABLED and paths are set
export function fabricConfigFromEnv(): LedgerServiceConfig {
  if (!env.FABRIC_ENABLED) {
    return { enabled: false };
  }
  const configured = fabricEnabledConfig();
  if (!configured) {
    throw new Error(
      "FABRIC_ENABLED=true requires Fabric peer, MSP, channel, chaincode, and TLS paths",
    );
  }
  return configured;
}
```

**Positive / negative validation (existing tests)**

```typescript
// backend/src/services/credential-verify.test.ts
assert.equal(result.status, "verified");
assert.equal(result.anchorTxId, "tx-anchor"); // positive when ledger reports match
assert.equal(result.status, "tampered");      // negative: hash / signature / ledger hash mismatch
assert.equal(result.status, "ledger_missing");
assert.equal(credentialShowsVerified(result), false); // missing anchor ≠ UI “verified”
assert.equal(result.status, "ledger_unavailable");
assert.equal(result.checks.anchor, "unavailable");

// backend/src/services/credential-integrity.test.ts
assert.notEqual(original.sha256Hash, tampered.sha256Hash);
```

**Source:** `backend/src/services/credential-verify.ts`, `backend/src/services/ledger.service.ts`, `backend/src/services/ledger.factory.ts`, `backend/src/services/credential-verify.test.ts`, `backend/src/services/credential-integrity.test.ts`

---

### 4.3.22 Snippet 22: Privacy-Preserving Verification Using Selective Disclosure

**User Story:** E6-US2: Privacy-Preserving Verification Using Selective Disclosure

**Description**

Privacy-preserving verification combines (1) HMAC-signed selective disclosure of chosen fields and (2) optional Groth16 zero-knowledge attachments for evidence categories shared in `private` mode. Recipients receive confirmed/failed/unavailable private-result placeholders without witness data. Groth16 verification binds credential id, policy id, circuit id, threshold, and public signals, then verifies the proof against pinned verification keys. Issuer Ed25519 credential integrity and an active ledger check gate private-result confirmation; unauthorized, expired, or unsigned shares fail closed to a redacted payload.

**Code Snippet**

```typescript
export async function verifySharedPrivateResults(
  row: Record<string, unknown>,
  audience: Audience,
  sources = defaultSources,
): Promise<Record<string, unknown>> {
  const payload = asRecord(row.disclosed_payload) ?? {};
  const { zkProofs, privateResults: _storedResults, ...safePayload } = payload;
  const modes = asRecord(payload.evidenceModes);
  if (!modes) return safePayload;

  if (!authorized || row.revoked_at
      || (typeof row.expires_at === "string" && Date.parse(row.expires_at) <= Date.now())
      || !hasValidSharedPayloadSignature(row)) {
    return safePayload; // fail closed
  }

  // Load credential only when private proofs are present; require issuer Ed25519 + active status
  // ...

  for (const [field, [claimType, policyId, circuitId, threshold]] of Object.entries(policies)) {
    if (modes[field] !== "private") continue;
    let status: PrivateResultView["status"] = "unavailable";
    if (credential && attachment) {
      status = "failed";
      if (await verifyAttachment(
        attachment, credential, row.competency_id, claimType, policyId, circuitId, String(threshold), sources,
      )) {
        status = "confirmed";
      }
    }
    results.push({ ...privateResultPlaceholder(claimType, status, policyId, circuitId),
      threshold: String(threshold), proofType: "Groth16" });
  }
  return results.length ? { ...safePayload, privateResults: results } : safePayload;
}

async function verifyAttachment(...): Promise<boolean> {
  if (!credentialMatches || attachment.policyId !== policyId || attachment.circuitId !== circuitId
      || attachment.threshold !== threshold || signals[0] !== threshold
      || signals[1] !== attachment.commitment) {
    return false;
  }
  const proof = readGroth16Proof(attachment.proof);
  const key = readPinnedVerificationKey();
  return Boolean(
    commitment.status === "ok"
    && commitment.claim.commitment === attachment.commitment
    && proof && key
    && await sources.assessmentLinked(...)
    && await defaultVerifyGroth16(key.key, signals, proof),
  );
}
```

**Positive / negative validation (existing tests)**

```typescript
// backend/src/services/shared-zkp-verification.test.ts
assert.deepEqual(statuses(result), ["confirmed", /* ... */]); // positive Groth16 path
assert.doesNotMatch(JSON.stringify(result), /blinding|witness/); // negative: no witness leakage
```

**Source:** `backend/src/services/shared-zkp-verification.ts`, `backend/src/services/zkp-verify.ts`, `backend/src/services/shared-zkp-verification.test.ts`, `zkp-artifacts/`

---

### 4.3.23 Snippet 23: Controlled Sharing and Selective Disclosure

**User Story:** E6-US3: Controlled Sharing and Selective Disclosure

**Description**

Controlled sharing lets the learner choose share scope (`all` / `selected` / `issued`), evidence modes per category (`details` / `private` / `omit`), recipient audience (direct recruiter, all recruiters, or public link), expiry, and exact-value preferences. Defaults omit evidence categories and keep exact assessment marks and commit counts off. The wallet service sanitizes modes against linked evidence, freezes only authorized fields into the disclosed payload, and signs that payload before persistence—so recruiters cannot expand disclosure beyond what the learner consented to at share time.

**Code Snippet**

```typescript
export const DEFAULT_DISCLOSURE_PREFERENCES = Object.freeze({
  shareExactAssessmentMarks: false,
  shareExactGithubCommitCount: false,
  updatedAt: null,
});

export const DEFAULT_EVIDENCE_MODES: EvidenceModes = {
  practical_task_result: "omit",
  github_evidence: "omit",
  lms_evidence: "omit",
  peer_reviews: "omit",
};

// wallet.service createShare — scope, modes, payload freeze
const shareScope: WalletShareScope =
  input.shareAudience === "all-recruiters" || input.shareScope === "selected"
    ? "selected"
    : input.shareScope === "issued"
      ? "issued"
      : "all";

if (shareScope === "issued" && !canCreateIssuedOnlyShare(competencyId, issuedIds)) {
  throw new AppError("Selected competency has no issued credential", 409);
}
if (!publicLink) assertEvidenceModesAllowed(input.evidenceModes, record);

const evidenceModes: EvidenceModes = publicLink
  ? DEFAULT_EVIDENCE_MODES
  : sanitizeEvidenceModesForRecord(input.evidenceModes ?? DEFAULT_EVIDENCE_MODES, record);

const fieldsForPayload = resolveShareFieldsForModes(
  input.selectedFields,
  evidenceModes,
) as WalletShareFieldId[];

let disclosedPayload = buildDisclosedPayload(
  record,
  fieldsForPayload,
  learnerContext,
  recordsForShareScope(shareScope, record, records, issuedIds),
  /* issue date / exact prefs */,
);
disclosedPayload.shareScope = shareScope;
disclosedPayload.evidenceModes = evidenceModes;
```

**Positive / negative validation (existing tests)**

```typescript
// backend/src/services/disclosure-automation.test.ts
assert.equal(DEFAULT_DISCLOSURE_PREFERENCES.shareExactAssessmentMarks, false); // positive privacy default
assert.equal(DEFAULT_DISCLOSURE_PREFERENCES.shareExactGithubCommitCount, false);

// issued-only scope without credential → 409 (negative path in wallet createShare)
```

**Source:** `backend/src/services/disclosure-preferences.service.ts`, `backend/src/services/share-evidence-summary.ts`, `backend/src/services/wallet.service.ts`, `backend/src/services/disclosure-automation.test.ts`

---

## Notes for Examiners / Readers

| Concern | Implementation reality in SIJIL |
|--------|----------------------------------|
| Ed25519 credential signatures | Issuer signs SHA-256 of canonical credential document (`signing.service.ts`); learner DID ownership signs issuance approval (`ssi.service.ts`). |
| Hyperledger Fabric anchoring | Real chaincode client exists (`ledger.service.ts`); runtime is gated by `FABRIC_ENABLED` (`ledger.factory.ts`). Disabled ledger yields `ledger_unavailable`, not a forged “verified” status. |
| Signature vs anchor | `credential-verify.ts` verifies signature first; ledger match/mismatch/missing/unavailable are separate statuses. |
| Selective disclosure | Wallet shares use HMAC over disclosed payload (`proof.service.ts`). Issuer SD digests use salted claim manifests (`sd-claim-disclosure.ts`). |
| Groth16 | Implemented for private evidence modes (`shared-zkp-verification.ts`) with pinned artifacts under `zkp-artifacts/`. |
| Recruiter authorization | Share visibility + `classifyRecruiterCredentialAccess` / `canReadLearnerData` gate candidate and credential access. |

*No project source files or tests were modified while producing this document.*
