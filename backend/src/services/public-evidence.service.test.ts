import assert from "node:assert/strict";
import { test } from "node:test";
import { getServiceSupabase } from "../config/supabase";
import { findCredentialCompetency, publicCredentialFields, signedEvidenceCategories } from "./public-evidence.service";
import { evidenceFingerprint } from "./competency-version";
import { buildSelectiveDisclosureProof, hashDisclosurePayload } from "./proof.service";
import { walletService } from "./wallet.service";
import { ALL_RECRUITERS_SHARE } from "./share-directory";

const issueDate = "2026-11-17T19:17:07.476Z";
const payload = {
  competency: { name: "TypeScript" },
  learner: { name: "Learner", contact: { email: "private-contact" } },
  publicCredential: { issuer: "SIJIL", issuedAt: issueDate, credentialId: "credential-uri",
    evidence: ["github_evidence", "practical_task_result", "private-repo-name"] },
  evidence: { github: { repos: [{ full_name: "private-repo-name", commit_count: 29 }] },
    lms: { assignments: [{ name: "private-assignment" }] },
    peerReviews: [{ reviewer: "private-reviewer", rating: 5 }], practical: { score: 84 } },
};

test("uses signed evidence and excludes a later review even if its hash is present", () => {
  const categories = signedEvidenceCategories({
    evidenceHashes: ["repo-hash", "late-review-hash", "moodle-hash", "early-review-hash"],
    assessmentCommitment: { version: 1, scheme: "poseidon-bn254-v1", circuitId: "score-threshold-v1",
      attemptId: "223e4567-e89b-42d3-a456-426614174000", commitment: "123" },
  }, [
    { source: "GitHub", content_hash: "repo-hash", created_at: "2026-11-16" },
    { source: "Moodle", content_hash: "moodle-hash", created_at: "2026-11-16" },
    { source: "Peer Review", content_hash: "early-review-hash", created_at: "2026-11-16" },
    { source: "Peer Review", content_hash: "late-review-hash", created_at: "2026-12-01" },
  ], issueDate);
  assert.deepEqual(categories, ["github_evidence", "lms_evidence", "practical_task_result", "peer_reviews"]);
  assert.deepEqual(signedEvidenceCategories({ evidenceHashes: ["late-review-hash"] }, [
    { source: "Peer Review", content_hash: "late-review-hash", created_at: "2026-12-01" },
  ], issueDate), []);
});

test("issued version must match its signed fingerprint and validation reference", () => {
  const fingerprint = evidenceFingerprint("ts", "moodle", "course:1\nVerified Moodle learning");
  const subject = { evidenceHashes: [fingerprint], competencyVersion: {
    competencyKey: "ts", versionNumber: 2, validationReference: "validation", evidenceFingerprint: fingerprint,
  } };
  const row = { status: "issued", competency_key: "ts", version_number: 2,
    validation_reference: "validation", evidence_fingerprint: fingerprint, evidence_source: "moodle",
    evidence_reference: "course:1", evidence_summary: "Verified Moodle learning" };
  assert.deepEqual(signedEvidenceCategories(subject, [], issueDate, row), ["lms_evidence"]);
  assert.deepEqual(signedEvidenceCategories(subject, [], issueDate, { ...row, validation_reference: "other" }), []);
  assert.deepEqual(signedEvidenceCategories(subject, [], issueDate, { ...row, evidence_reference: "course:2" }), []);
});

test("resolves a legacy name uniquely and gives a signed competency ID precedence", () => {
  const legacy = { skill_name: "Typescript", credential_document: { credentialSubject: { skill: "Typescript" } } };
  const declared = [{ id: "a", name: "TypeScript" }, { id: "b", name: "Java" }];
  assert.equal(findCredentialCompetency(legacy, declared), "a");
  assert.equal(findCredentialCompetency(legacy, declared, "b"), null);
  assert.equal(findCredentialCompetency(legacy, [...declared, { id: "c", name: "typescript" }]), null);
  const bound = { ...legacy, credential_document: { credentialSubject: { skillId: "a", skill: "Old name" } } };
  assert.equal(findCredentialCompetency(bound, declared), "a");
});

test("public projection only exposes authorized identity fields and recognized presence values", () => {
  const result = publicCredentialFields(payload, ["competency_name"], "skill");
  assert.deepEqual(JSON.parse(JSON.stringify(result)), {
    competency: { competencyId: "skill", name: "TypeScript" },
    learner: { photoHidden: true },
    publicCredential: { title: "TypeScript", issuer: "SIJIL", evidence: ["github_evidence", "practical_task_result"] },
  });
});

for (const mode of ["active", "revoked", "expired", "recruiter"] as const) {
  test(`public credential service protects ${mode} links`, async (t) => {
    const disclosedPayload = mode === "recruiter" ? { ...payload, shareKind: ALL_RECRUITERS_SHARE } : payload;
    const payloadHash = hashDisclosurePayload(disclosedPayload);
    const expiresAt = mode === "expired" ? "2020-01-02T00:00:00Z" : "2099-01-02T00:00:00Z";
    const proof = buildSelectiveDisclosureProof({
      learnerDid: null, competencyId: "skill", learnerId: "learner",
      payloadHash, createdAt: issueDate, expiresAt,
    });
    const row = { id: "share", learner_id: "learner", competency_id: "skill",
      selected_fields: ["competency_name", "timestamps"], selection_mode: "custom",
      disclosed_payload: disclosedPayload, payload_hash: payloadHash, proof_value: proof.proofValue,
      verification_method: proof.verificationMethod,
      created_at: issueDate, expires_at: expiresAt, revoked_at: mode === "revoked" ? issueDate : null };
    t.mock.method(getServiceSupabase(), "from", (table: string) => {
      const query = {
        select: () => query, eq: () => query,
        maybeSingle: async () => ({ data: table === "selective_disclosure_presentations" ? row : null, error: null }),
      };
      return query;
    });
    if (mode === "recruiter") {
      await assert.rejects(walletService.getPublicCredential("test-token"), /Presentation not found/);
      return;
    }
    const result = await walletService.getPublicCredential("test-token");
    if (mode === "active") {
      assert.equal(result.status, "valid");
      assert.deepEqual((result.webView?.disclosedPayload.publicCredential as { evidence: string[] }).evidence,
        ["github_evidence", "practical_task_result"]);
      assert.doesNotMatch(JSON.stringify(result), /private-repo-name|private-assignment|private-reviewer|private-contact|commit_count|score/);
    } else {
      assert.equal(result.status, mode);
      assert.equal(result.competencyId, null);
      assert.equal(result.resume, null);
      assert.equal(result.webView, null);
    }
  });
}
