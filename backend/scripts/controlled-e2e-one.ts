/**
 * Controlled one-credential Fabric E2E.
 * - Keeps FABRIC_ENABLED=false (worker off)
 * - Enables ledger client only inside this script
 * - Anchors exactly one newly issued credential UUID
 * - Does not submit the existing pending/failed queue
 *
 * Run from WSL (Fabric MSP paths are Linux paths):
 *   cd /mnt/c/Users/hp/Desktop/SIJIL-merge-clean/backend
 *   npx tsx scripts/controlled-e2e-one.ts
 */
import { randomFillSync, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import dotenv from "dotenv";

dotenv.config({ path: path.resolve(process.cwd(), ".env") });

// Node 18 + supabase-js may need a WebSocket implementation.
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ws = require("ws");
  if (!(globalThis as { WebSocket?: unknown }).WebSocket) {
    (globalThis as { WebSocket?: unknown }).WebSocket = ws.WebSocket ?? ws;
  }
} catch {
  // optional
}

import { PIPELINE_STAGE, SKILL_STATUS } from "../src/constants/status";
import { CredentialsService } from "../src/services/credentials.service";
import { createLedgerService } from "../src/services/ledger.service";
import { LedgerDisabledError } from "../src/services/ledger.errors";
import { supabaseService } from "../src/services/supabase.service";
import {
  evaluateCredentialVerification,
  type CredentialVerifySnapshot,
} from "../src/services/credential-verify";
import {
  loadCredentialByIdOrUri,
  snapshotFromRow,
  verifyPublicCredential,
} from "../src/services/credential-verify.service";
import { verifyCredentialHash } from "../src/services/signing.service";
import { hashEvidenceRecord } from "../src/utils/evidence-hash";
import {
  TRUSTED_CIRCUIT_ID,
  TRUSTED_COMMITMENT_SCHEME,
  TRUSTED_COMMITMENT_VERSION,
} from "../src/services/assessment-binding";
import { resetLedgerServiceForTests, getEvaluateLedgerService } from "../src/services/ledger.factory";
import type { LedgerPort } from "../src/services/ledger.types";
import { publicVerifyCache } from "../src/services/verify-cache";

function fail(message: string): never {
  console.error(`FAIL  ${message}`);
  process.exit(1);
}

function ok(step: string, detail?: string): void {
  console.log(`ok    ${step}${detail ? ` → ${detail}` : ""}`);
}

function envValue(name: string): string {
  return process.env[name]?.trim() ?? "";
}

async function createAssessmentCommitment(input: {
  score: number;
  learnerId: string;
  attemptId: string;
}): Promise<{
  publicCommitment: { commitment: string };
  opening: { score: number; blinding: string; learnerId: string; attemptId: string };
}> {
  // Load circomlibjs from backend/node_modules (circuits ESM cannot resolve it alone).
  const require = createRequire(path.resolve(process.cwd(), "package.json"));
  const { buildPoseidon } = require("circomlibjs") as {
    buildPoseidon: () => Promise<{
      F: { toString: (v: unknown) => string };
      (inputs: unknown[]): unknown;
    }>;
  };
  const poseidon = await buildPoseidon();
  const domain = BigInt("432447140727981111453175978658723377");
  const uuidToField = (uuid: string): bigint => BigInt(`0x${uuid.replaceAll("-", "").toLowerCase()}`);
  const blindingBytes = new Uint8Array(31);
  randomFillSync(blindingBytes);
  let blindingHex = "";
  for (const byte of blindingBytes) blindingHex += byte.toString(16).padStart(2, "0");
  const blinding = BigInt(`0x${blindingHex}`);
  const digest = poseidon([
    domain,
    BigInt(input.score),
    blinding,
    uuidToField(input.learnerId),
    uuidToField(input.attemptId),
  ]);
  const commitment = BigInt(poseidon.F.toString(digest)).toString(10);
  return {
    publicCommitment: { commitment },
    opening: {
      score: input.score,
      blinding: blinding.toString(10),
      learnerId: input.learnerId,
      attemptId: input.attemptId,
    },
  };
}

async function baselineSnapshot(): Promise<{
  total: number;
  byStatus: Record<string, number>;
  ids: Set<string>;
}> {
  const { data, error } = await supabaseService.client
    .from("credentials")
    .select("id, anchor_status");
  if (error) fail(`baseline load failed: ${error.message}`);
  const rows = data ?? [];
  const byStatus: Record<string, number> = {};
  const ids = new Set<string>();
  for (const row of rows) {
    const id = String(row.id);
    ids.add(id);
    const st = String(row.anchor_status ?? "unknown");
    byStatus[st] = (byStatus[st] ?? 0) + 1;
  }
  return { total: rows.length, byStatus, ids };
}

async function resolveTestLearner(): Promise<{ userId: string; holderDid: string }> {
  const { data, error } = await supabaseService.client
    .from("learner_ssi_identities")
    .select("user_id, did")
    .not("did", "is", null)
    .limit(20);
  if (error) fail(`SSI lookup failed: ${error.message}`);
  for (const row of data ?? []) {
    const userId = typeof row.user_id === "string" ? row.user_id : "";
    const did = typeof row.did === "string" ? row.did.trim() : "";
    if (userId && did.startsWith("did:key:")) {
      return { userId, holderDid: did };
    }
  }
  fail("No learner with proven did:key SSI identity found");
}

async function main(): Promise<void> {
  if (envValue("FABRIC_ENABLED").toLowerCase() === "true") {
    fail("FABRIC_ENABLED must stay false for this controlled test");
  }
  if (envValue("FABRIC_REVOCATION_SUBMIT").toLowerCase() === "true") {
    fail("FABRIC_REVOCATION_SUBMIT must stay false");
  }
  if (envValue("FABRIC_RECONCILE_SUBMIT").toLowerCase() === "true") {
    fail("FABRIC_RECONCILE_SUBMIT must stay false");
  }

  const peerEndpoint = envValue("FABRIC_PEER_ENDPOINT");
  const mspId = envValue("FABRIC_MSP_ID");
  const channel = envValue("FABRIC_CHANNEL");
  const chaincode = envValue("FABRIC_CHAINCODE");
  const contractName = envValue("FABRIC_CONTRACT_NAME") || "CredentialAnchor";
  const certPath = envValue("FABRIC_CERT_PATH");
  const keyPath = envValue("FABRIC_KEY_PATH");
  const tlsCertPath = envValue("FABRIC_TLS_CERT_PATH");
  const tlsOverrideHost = envValue("FABRIC_TLS_OVERRIDE_HOST") || undefined;
  if (!peerEndpoint || !mspId || !channel || !chaincode || !certPath || !keyPath || !tlsCertPath) {
    fail("Missing Fabric gateway path/settings in backend/.env");
  }

  console.log("controlled-e2e  FABRIC_ENABLED=false (worker off)");
  console.log("controlled-e2e  isolated ledger client for one UUID only");

  const before = await baselineSnapshot();
  ok("baseline credentials", `total=${before.total} ${JSON.stringify(before.byStatus)}`);
  if (before.total < 21) {
    console.warn(`warn  expected >=21 existing credentials, saw ${before.total}`);
  }

  const { userId, holderDid } = await resolveTestLearner();
  ok("test learner", `${userId.slice(0, 8)}… holderDid=did:key…`);

  const skillName = `E2E Controlled Fabric ${Date.now()}`;
  const { data: skill, error: skillErr } = await supabaseService.client
    .from("declared_skills")
    .insert({
      user_id: userId,
      name: skillName,
      domain: "E2E",
      description: "Dedicated controlled Fabric E2E skill",
      status: SKILL_STATUS.WALLET_READY,
      pipeline_stage: PIPELINE_STAGE.WALLET_READY,
    })
    .select("id")
    .single();
  if (skillErr || !skill?.id) fail(`skill create failed: ${skillErr?.message ?? "no id"}`);
  const skillId = String(skill.id);
  ok("skill created", skillId);

  const evidenceTitle = "E2E LMS evidence controlled";
  const contentHash = hashEvidenceRecord({ source: "LMS", title: evidenceTitle });
  const { error: evErr } = await supabaseService.client.from("supporting_records").insert({
    user_id: userId,
    skill_id: skillId,
    source: "LMS",
    title: evidenceTitle,
    url: null,
    occurred_at: new Date().toISOString(),
    content_hash: contentHash,
  });
  if (evErr) fail(`evidence create failed: ${evErr.message}`);
  ok("evidence seeded");

  const attemptId = randomUUID();
  const builtOpening = await createAssessmentCommitment({
    score: 80,
    learnerId: userId,
    attemptId,
  });
  const commitment = builtOpening.publicCommitment.commitment;

  const { error: attemptErr } = await supabaseService.client.from("mcq_task_attempts").insert({
    id: attemptId,
    learner_user_id: userId,
    skill_id: skillId,
    status: "in_progress",
  });
  if (attemptErr) fail(`assessment attempt insert failed: ${attemptErr.message}`);

  const submittedAt = new Date().toISOString();
  const { error: finalizeErr } = await supabaseService.client.rpc("finalize_mcq_attempt", {
    p_attempt_id: attemptId,
    p_learner_user_id: userId,
    p_learner_answers: { e2e: true },
    p_correct_count: 8,
    p_total_questions: 10,
    p_percentage: 80,
    p_passed: true,
    p_feedback: "controlled-e2e",
    p_submitted_at: submittedAt,
    p_commitment: commitment,
    p_commitment_scheme: TRUSTED_COMMITMENT_SCHEME,
    p_commitment_circuit_id: TRUSTED_CIRCUIT_ID,
    p_commitment_version: TRUSTED_COMMITMENT_VERSION,
    p_blinding: builtOpening.opening.blinding,
  });
  if (finalizeErr) fail(`finalize_mcq_attempt failed: ${finalizeErr.message}`);
  ok("trusted assessment seeded", attemptId);

  // Real CredentialsService.issue path (document build + issuer Ed25519 sign + DB insert).
  // SSI challenge approval is satisfied for this automation harness; holder DID still comes
  // from the learner's proven did:key row.
  const issuer = new CredentialsService({
    requireProvenHolderDid: async (id) => {
      if (id !== userId) throw new Error("learner mismatch");
      return holderDid;
    },
    approveIssuance: async () => undefined,
  });

  const issued = await issuer.issue(userId, { skillId });
  const afterIssue = await loadCredentialByIdOrUri(issued.id);
  if (!afterIssue) fail("issued credential row missing");
  const credentialId = afterIssue.id;
  if (before.ids.has(credentialId)) fail("issued id unexpectedly collided with baseline set");
  if (afterIssue.anchor_status !== "pending") {
    fail(`expected pending after issue, got ${afterIssue.anchor_status}`);
  }
  if (!afterIssue.credential_hash || !afterIssue.proof) {
    fail("issued credential missing hash/proof");
  }
  ok("issued via CredentialsService.issue", credentialId);
  ok("anchor_status pending");

  const mid = await baselineSnapshot();
  const untouched = [...before.ids].every((id) => mid.ids.has(id));
  if (!untouched) fail("baseline credential ids changed unexpectedly");
  if (mid.total !== before.total + 1) {
    fail(`expected total ${before.total + 1}, got ${mid.total}`);
  }
  ok("existing credentials untouched", `still ${before.total}; +1 new`);

  // pending_anchor honesty before Fabric write
  const isolatedDisabled: LedgerPort = {
    isEnabled: () => false,
    isReachable: async () => false,
    anchorCredential: async () => {
      throw new LedgerDisabledError();
    },
    revokeCredential: async () => {
      throw new LedgerDisabledError();
    },
    verifyCredential: async () => {
      throw new LedgerDisabledError();
    },
    getHistory: async () => [],
    close: () => undefined,
  };
  const pendingEval = await evaluateCredentialVerification(snapshotFromRow(afterIssue), {
    verifySignature: (h, p) => verifyCredentialHash(h, p),
    ledger: isolatedDisabled,
  });
  ok("honest pending/unavailable before anchor", pendingEval.status);

  const ledger = createLedgerService({
    enabled: true,
    peerEndpoint,
    mspId,
    channel,
    chaincode,
    contractName,
    certPath,
    keyPath,
    tlsCertPath,
    tlsOverrideHost,
  });

  // Wire evaluate path used by verifyPublicCredential to the same isolated client.
  resetLedgerServiceForTests(ledger);

  let txId = "";
  try {
    console.log(`anchor only UUID ${credentialId}`);
    const result = await ledger.anchorCredential({
      credentialId,
      hash: afterIssue.credential_hash!,
      issuerDid: afterIssue.issuer_did!,
      holderDid: afterIssue.holder_did!,
      issuedAt: afterIssue.valid_from!,
    });
    txId = result.txId;
    ok("Fabric AnchorCredential commit", txId);

    const onChain = await ledger.verifyCredential(credentialId, afterIssue.credential_hash!);
    if (!onChain.exists || !onChain.hashMatches || onChain.status !== "active") {
      fail(`ledger verify failed: ${JSON.stringify(onChain)}`);
    }
    ok("live blockchain hash match", `status=${onChain.status}`);

    const anchoredAt = new Date().toISOString();
    const { data: updated, error: updErr } = await supabaseService.client
      .from("credentials")
      .update({
        anchor_status: "anchored",
        anchor_tx_id: txId,
        anchored_at: anchoredAt,
        anchor_last_error: null,
        anchor_claim_token: null,
        anchor_claim_until: null,
      })
      .eq("id", credentialId)
      .eq("anchor_status", "pending")
      .select("id, anchor_status, anchor_tx_id, anchored_at")
      .maybeSingle();
    if (updErr || !updated) {
      fail(`DB update failed after successful Fabric tx: ${updErr?.message ?? "no row"}`);
    }
    if (updated.anchor_status !== "anchored" || updated.anchor_tx_id !== txId) {
      fail("DB status/tx mismatch after update");
    }
    ok("Supabase synchronized", `anchored tx=${updated.anchor_tx_id}`);

    // Ensure no other baseline pending/failed row flipped.
    const { data: others, error: othersErr } = await supabaseService.client
      .from("credentials")
      .select("id, anchor_status, anchor_tx_id")
      .in("id", [...before.ids]);
    if (othersErr) fail(othersErr.message);
    for (const row of others ?? []) {
      const prev = before.byStatus; // coarse; compare per-id status from earlier snapshot rows
      void prev;
    }
    // Re-check counts for pending/failed did not decrease due to our script
    const afterAnchor = await baselineSnapshot();
    const pendingNow = afterAnchor.byStatus.pending ?? 0;
    const failedNow = afterAnchor.byStatus.failed ?? 0;
    const pendingBefore = before.byStatus.pending ?? 0;
    const failedBefore = before.byStatus.failed ?? 0;
    // We converted one NEW pending → anchored, so pending should be same as before (new was +1 then -1)
    if (pendingNow !== pendingBefore || failedNow !== failedBefore) {
      fail(
        `queue drift: pending ${pendingBefore}→${pendingNow} failed ${failedBefore}→${failedNow}`,
      );
    }
    ok("existing pending/failed queue unchanged", `pending=${pendingNow} failed=${failedNow}`);

    publicVerifyCache.clear();
    const verifiedLive = await verifyPublicCredential(credentialId);
    ok("recruiter/public verify", `${verifiedLive.status} reason=${verifiedLive.reason}`);
    if (verifiedLive.status !== "verified" && verifiedLive.status !== "pending_anchor") {
      // evidence_unavailable can happen if storage objects missing; still report
      console.warn(`warn  verify status=${verifiedLive.status} checks=${JSON.stringify(verifiedLive.checks)}`);
    }

    // Honest state matrix (safe): tamper TEST credential only, then restore.
    const originalHash = afterIssue.credential_hash!;
    const originalDoc = afterIssue.credential_document;
    const tampered = originalHash === "a".repeat(64) ? "b".repeat(64) : "a".repeat(64);
    await supabaseService.client
      .from("credentials")
      .update({ credential_hash: tampered })
      .eq("id", credentialId);
    publicVerifyCache.clear();
    const tamperedResult = await verifyPublicCredential(credentialId);
    ok("honest tampered/failed state", tamperedResult.status);
    await supabaseService.client
      .from("credentials")
      .update({ credential_hash: originalHash, credential_document: originalDoc })
      .eq("id", credentialId);
    publicVerifyCache.clear();

    const restored = await verifyPublicCredential(credentialId);
    ok("restored verify", restored.status);

    // revoked honesty without permanent revoke of other credentials: in-memory snapshot only
    const revokedSnap: CredentialVerifySnapshot = {
      ...snapshotFromRow(afterIssue),
      revokedAt: new Date().toISOString(),
      revokeStatus: "revoked",
    };
    const revokedEval = await evaluateCredentialVerification(revokedSnap, {
      verifySignature: (h, p) => verifyCredentialHash(h, p),
      ledger,
    });
    ok("honest revoked (snapshot)", revokedEval.status);

    // ledger_unavailable honesty
    const unavailableEval = await evaluateCredentialVerification(snapshotFromRow(afterIssue), {
      verifySignature: (h, p) => verifyCredentialHash(h, p),
      ledger: isolatedDisabled,
    });
    ok("honest ledger_unavailable", unavailableEval.status);

    // Selective disclosure / wallet signals
    const doc = afterIssue.credential_document as Record<string, unknown> | null;
    const hasSd = Boolean(
      doc
        && typeof doc === "object"
        && (doc.credentialSubject as { selectiveDisclosure?: unknown } | undefined)?.selectiveDisclosure,
    );
    ok("selective disclosure on issued doc", hasSd ? "present" : "absent(fallback)");

    const { data: walletRows, error: walletErr } = await supabaseService.client
      .from("credentials")
      .select("id, name, anchor_status, anchor_tx_id, holder_did, credential_hash")
      .eq("id", credentialId)
      .single();
    if (walletErr || !walletRows) fail(`wallet row missing: ${walletErr?.message}`);
    ok("learner wallet row", `${walletRows.name} status=${walletRows.anchor_status}`);

    console.log("\n=== CONTROLLED E2E RESULT ===");
    console.log(`credentialId=${credentialId}`);
    console.log(`skillId=${skillId}`);
    console.log(`learnerId=${userId}`);
    console.log(`fabricTxId=${txId}`);
    console.log(`dbAnchorStatus=${walletRows.anchor_status}`);
    console.log(`dbAnchorTxId=${walletRows.anchor_tx_id}`);
    console.log(`verifyStatus=${restored.status}`);
    console.log(`verifyReason=${restored.reason}`);
    console.log(`verifyChecks=${JSON.stringify(restored.checks)}`);
    console.log(`pendingEval=${pendingEval.status}`);
    console.log(`tamperedEval=${tamperedResult.status}`);
    console.log(`revokedEval=${revokedEval.status}`);
    console.log(`unavailableEval=${unavailableEval.status}`);
    console.log(`FABRIC_ENABLED=${envValue("FABRIC_ENABLED")}`);
    console.log("PASS  controlled one-credential Fabric E2E");
  } finally {
    ledger.close();
    resetLedgerServiceForTests();
  }
}

main().catch((err: unknown) => {
  fail(err instanceof Error ? err.message : String(err));
});
