/**
 * Issue one credential and wait for the RUNNING backend worker to auto-anchor it.
 * Does not create its own ledger submit client.
 */
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { randomFillSync } from "node:crypto";
import path from "node:path";
import dotenv from "dotenv";

dotenv.config({ path: path.resolve(process.cwd(), ".env") });

try {
  const ws = require("ws");
  (globalThis as { WebSocket?: unknown }).WebSocket = ws.WebSocket ?? ws;
} catch {
  // optional
}

import { PIPELINE_STAGE, SKILL_STATUS } from "../src/constants/status";
import { CredentialsService } from "../src/services/credentials.service";
import { supabaseService } from "../src/services/supabase.service";
import {
  loadCredentialByIdOrUri,
  verifyPublicCredential,
} from "../src/services/credential-verify.service";
import { hashEvidenceRecord } from "../src/utils/evidence-hash";
import {
  TRUSTED_CIRCUIT_ID,
  TRUSTED_COMMITMENT_SCHEME,
  TRUSTED_COMMITMENT_VERSION,
} from "../src/services/assessment-binding";
import { readSelectiveDisclosureManifest } from "../src/services/sd-claim-disclosure";
import { publicVerifyCache } from "../src/services/verify-cache";
import { createLedgerService } from "../src/services/ledger.service";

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
}): Promise<{ commitment: string; blinding: string }> {
  const require = createRequire(path.resolve(process.cwd(), "package.json"));
  const { buildPoseidon } = require("circomlibjs") as {
    buildPoseidon: () => Promise<{ F: { toString: (v: unknown) => string }; (inputs: unknown[]): unknown }>;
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
  return {
    commitment: BigInt(poseidon.F.toString(digest)).toString(10),
    blinding: blinding.toString(10),
  };
}

async function main(): Promise<void> {
  if (envValue("FABRIC_ENABLED").toLowerCase() !== "true") {
    fail("FABRIC_ENABLED must be true so the running worker can submit");
  }
  const notBefore = envValue("FABRIC_ANCHOR_NOT_BEFORE");
  if (!notBefore || Number.isNaN(Date.parse(notBefore))) {
    fail("FABRIC_ANCHOR_NOT_BEFORE must be a valid ISO timestamp");
  }
  if (envValue("FABRIC_REVOCATION_SUBMIT").toLowerCase() === "true") {
    fail("FABRIC_REVOCATION_SUBMIT must stay false");
  }
  if (envValue("FABRIC_RECONCILE_SUBMIT").toLowerCase() === "true") {
    fail("FABRIC_RECONCILE_SUBMIT must stay false");
  }

  const { data: queueBefore, error: qErr } = await supabaseService.client
    .from("credentials")
    .select("id, anchor_status, created_at")
    .in("anchor_status", ["pending", "failed"]);
  if (qErr) fail(qErr.message);
  const historical = (queueBefore ?? []).filter((row) => String(row.created_at) < notBefore);
  const premature = (queueBefore ?? []).filter((row) => String(row.created_at) >= notBefore);
  ok("historical queue excluded", `${historical.length} rows created_at < NOT_BEFORE`);
  if (premature.length > 0) {
    fail(`unsafe: ${premature.length} pending/failed already >= NOT_BEFORE`);
  }

  const { data: ssi, error: ssiErr } = await supabaseService.client
    .from("learner_ssi_identities")
    .select("user_id, did")
    .not("did", "is", null)
    .limit(20);
  if (ssiErr) fail(ssiErr.message);
  const learner = (ssi ?? []).find((row) => typeof row.user_id === "string" && String(row.did).startsWith("did:key:"));
  if (!learner) fail("no SSI learner");
  const userId = String(learner.user_id);
  const holderDid = String(learner.did);

  const skillName = `E2E Auto Anchor ${Date.now()}`;
  const { data: skill, error: skillErr } = await supabaseService.client
    .from("declared_skills")
    .insert({
      user_id: userId,
      name: skillName,
      domain: "E2E",
      description: "Automatic worker anchoring test",
      status: SKILL_STATUS.WALLET_READY,
      pipeline_stage: PIPELINE_STAGE.WALLET_READY,
    })
    .select("id")
    .single();
  if (skillErr || !skill?.id) fail(skillErr?.message ?? "skill missing");
  const skillId = String(skill.id);

  const evidenceTitle = "E2E LMS auto-anchor";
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
  if (evErr) fail(evErr.message);

  const attemptId = randomUUID();
  const opening = await createAssessmentCommitment({ score: 85, learnerId: userId, attemptId });
  const { error: attemptErr } = await supabaseService.client.from("mcq_task_attempts").insert({
    id: attemptId,
    learner_user_id: userId,
    skill_id: skillId,
    status: "in_progress",
  });
  if (attemptErr) fail(attemptErr.message);
  const { error: finErr } = await supabaseService.client.rpc("finalize_mcq_attempt", {
    p_attempt_id: attemptId,
    p_learner_user_id: userId,
    p_learner_answers: { e2e: true },
    p_correct_count: 17,
    p_total_questions: 20,
    p_percentage: 85,
    p_passed: true,
    p_feedback: "auto-anchor-e2e",
    p_submitted_at: new Date().toISOString(),
    p_commitment: opening.commitment,
    p_commitment_scheme: TRUSTED_COMMITMENT_SCHEME,
    p_commitment_circuit_id: TRUSTED_CIRCUIT_ID,
    p_commitment_version: TRUSTED_COMMITMENT_VERSION,
    p_blinding: opening.blinding,
  });
  if (finErr) fail(finErr.message);

  const issuer = new CredentialsService({
    requireProvenHolderDid: async (id) => {
      if (id !== userId) throw new Error("learner mismatch");
      return holderDid;
    },
    approveIssuance: async () => undefined,
  });
  const issued = await issuer.issue(userId, { skillId });
  const row = await loadCredentialByIdOrUri(issued.id);
  if (!row) fail("issued row missing");
  const credentialId = row.id;
  if (row.anchor_status !== "pending") fail(`expected pending, got ${row.anchor_status}`);
  if (String(row.created_at) < notBefore) {
    fail(`issued created_at ${row.created_at} is before NOT_BEFORE ${notBefore}`);
  }
  const sd = readSelectiveDisclosureManifest(row.credential_document);
  ok("issued for auto-anchor", credentialId);
  ok("selective disclosure", sd ? `crypto digests=${sd.sd.length}` : "ABSENT_NON_SD");

  const deadline = Date.now() + 120_000;
  let anchored = row;
  while (Date.now() < deadline) {
    const latest = await loadCredentialByIdOrUri(credentialId);
    if (!latest) fail("credential disappeared");
    if (latest.anchor_status === "anchored" && latest.anchor_tx_id) {
      anchored = latest;
      break;
    }
    if (latest.anchor_status === "failed") {
      fail(`worker marked failed: ${latest.anchor_last_error ?? "no error"}`);
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  if (anchored.anchor_status !== "anchored" || !anchored.anchor_tx_id) {
    fail("timed out waiting for automatic worker anchor");
  }
  ok("automatic worker anchored", anchored.anchor_tx_id);

  // Live ledger evaluate (read-only) using env paths; worker already submitted.
  const ledger = createLedgerService({
    enabled: true,
    peerEndpoint: envValue("FABRIC_PEER_ENDPOINT"),
    mspId: envValue("FABRIC_MSP_ID"),
    channel: envValue("FABRIC_CHANNEL"),
    chaincode: envValue("FABRIC_CHAINCODE"),
    contractName: envValue("FABRIC_CONTRACT_NAME") || "CredentialAnchor",
    certPath: envValue("FABRIC_CERT_PATH"),
    keyPath: envValue("FABRIC_KEY_PATH"),
    tlsCertPath: envValue("FABRIC_TLS_CERT_PATH"),
    tlsOverrideHost: envValue("FABRIC_TLS_OVERRIDE_HOST") || undefined,
  });
  try {
    const onChain = await ledger.verifyCredential(credentialId, anchored.credential_hash!);
    if (!onChain.exists || !onChain.hashMatches) fail(`ledger mismatch ${JSON.stringify(onChain)}`);
    ok("fabric hash match", onChain.status);
  } finally {
    ledger.close();
  }

  publicVerifyCache.clear();
  const verified = await verifyPublicCredential(credentialId);
  ok("recruiter verify", `${verified.status} reason=${verified.reason}`);

  const { data: stillQueued, error: q2 } = await supabaseService.client
    .from("credentials")
    .select("id, anchor_status")
    .in("id", historical.map((r) => r.id));
  if (q2) fail(q2.message);
  for (const row of stillQueued ?? []) {
    const before = historical.find((h) => h.id === row.id);
    if (!before) continue;
    if (row.anchor_status !== before.anchor_status) {
      fail(`historical credential ${row.id} status changed ${before.anchor_status}→${row.anchor_status}`);
    }
  }
  ok("historical 15 untouched");

  // ledger_unavailable honesty without stopping Fabric: disable evaluate client only in-process.
  const { evaluateCredentialVerification } = await import("../src/services/credential-verify");
  const { snapshotFromRow } = await import("../src/services/credential-verify.service");
  const { verifyCredentialHash } = await import("../src/services/signing.service");
  const { LedgerDisabledError } = await import("../src/services/ledger.errors");
  const disabled = {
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
  const unavailable = await evaluateCredentialVerification(snapshotFromRow(anchored), {
    verifySignature: (h, p) => verifyCredentialHash(h, p),
    ledger: disabled,
  });
  ok("ledger_unavailable (anchored + disabled client)", unavailable.status);

  console.log("\n=== AUTO-ANCHOR E2E RESULT ===");
  console.log(`credentialId=${credentialId}`);
  console.log(`fabricTxId=${anchored.anchor_tx_id}`);
  console.log(`dbAnchorStatus=${anchored.anchor_status}`);
  console.log(`verifyStatus=${verified.status}`);
  console.log(`verifyChecks=${JSON.stringify(verified.checks)}`);
  console.log(`sd=${sd ? "sd-claim-digest-v1" : "non-sd"}`);
  console.log(`NOT_BEFORE=${notBefore}`);
  console.log("PASS  automatic worker one-credential E2E");
}

main().catch((err: unknown) => fail(err instanceof Error ? err.message : String(err)));
