/**
 * One-shot approved historical anchor for a single existing credential UUID.
 * Does not change FABRIC_ANCHOR_NOT_BEFORE, does not enable reconcile submit,
 * and does not touch other pending/failed rows.
 *
 *   APPROVE_SINGLE_HISTORICAL_ANCHOR=yes tsx --require ./scripts/polyfill-ws.cjs \
 *     scripts/controlled-single-historical-anchor.ts
 */
import path from "node:path";
import dotenv from "dotenv";

dotenv.config({ path: path.resolve(process.cwd(), ".env") });

try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ws = require("ws");
  (globalThis as { WebSocket?: unknown }).WebSocket = ws.WebSocket ?? ws;
} catch {
  // optional
}

import { processOneAnchor } from "../src/services/anchor-outbox";
import { supabaseAnchorStore } from "../src/services/anchor-worker.service";
import { createLedgerService } from "../src/services/ledger.service";
import { resetLedgerServiceForTests } from "../src/services/ledger.factory";
import { resolveWalletLedgerAnchorStatus } from "../src/services/wallet-ledger-status";
import { supabaseService } from "../src/services/supabase.service";
import {
  loadCredentialByIdOrUri,
  verifyPublicCredential,
} from "../src/services/credential-verify.service";
import { publicVerifyCache } from "../src/services/verify-cache";
import { walletService } from "../src/services/wallet.service";

const TARGET_ID = "42e07c96-c2cf-42ea-be13-f409eee5089e";
const SKILL_ID = "0be821bd-bba3-4c21-9c2f-3c4984223a2a";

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

function requireEnv(name: string): string {
  const value = envValue(name);
  if (!value) fail(`missing ${name}`);
  return value;
}

async function snapshotQueue(): Promise<
  Array<{ id: string; anchor_status: string; anchor_tx_id: string | null }>
> {
  const { data, error } = await supabaseService.client
    .from("credentials")
    .select("id, anchor_status, anchor_tx_id")
    .in("anchor_status", ["pending", "failed"])
    .order("created_at", { ascending: true });
  if (error) fail(error.message);
  return (data ?? []).map((row) => ({
    id: String(row.id),
    anchor_status: String(row.anchor_status),
    anchor_tx_id: row.anchor_tx_id == null ? null : String(row.anchor_tx_id),
  }));
}

async function main(): Promise<void> {
  if (envValue("APPROVE_SINGLE_HISTORICAL_ANCHOR").toLowerCase() !== "yes") {
    fail("Set APPROVE_SINGLE_HISTORICAL_ANCHOR=yes");
  }
  if (envValue("FABRIC_ENABLED").toLowerCase() !== "true") {
    fail("FABRIC_ENABLED must remain true");
  }
  const notBefore = requireEnv("FABRIC_ANCHOR_NOT_BEFORE");
  if (envValue("FABRIC_REVOCATION_SUBMIT").toLowerCase() === "true") {
    fail("FABRIC_REVOCATION_SUBMIT must stay false");
  }
  if (envValue("FABRIC_RECONCILE_SUBMIT").toLowerCase() === "true") {
    fail("FABRIC_RECONCILE_SUBMIT must stay false for this one-shot path");
  }

  const beforeQueue = await snapshotQueue();
  const othersBefore = beforeQueue.filter((row) => row.id !== TARGET_ID);
  ok("historical queue snapshot", `${othersBefore.length} other pending/failed`);

  const row = await loadCredentialByIdOrUri(TARGET_ID);
  if (!row) fail(`credential ${TARGET_ID} not found`);
  if (row.id !== TARGET_ID) fail(`loaded unexpected id ${row.id}`);
  if (row.anchor_status === "anchored" && row.anchor_tx_id) {
    fail(`already anchored tx=${row.anchor_tx_id}`);
  }
  if (row.anchor_status !== "pending" && row.anchor_status !== "failed") {
    fail(`unexpected anchor_status=${row.anchor_status}`);
  }
  if (row.revoked_at) fail(`credential is revoked at ${row.revoked_at}`);
  if (!row.credential_hash || !row.proof || !row.credential_document) {
    fail("missing hash/proof/document");
  }
  if (String(row.created_at) >= notBefore) {
    fail(`refusing: created_at ${row.created_at} is already >= NOT_BEFORE (use worker path)`);
  }

  const fingerprint = {
    hash: row.credential_hash,
    proof: JSON.stringify(row.proof),
    document: JSON.stringify(row.credential_document),
    validFrom: row.valid_from,
    holderDid: row.holder_did,
    issuerDid: row.issuer_did,
    skillName: row.skill_name,
    userId: row.user_id,
  };
  ok("loaded target", `${row.skill_name} created=${row.created_at}`);

  // Full integrity validation before Fabric write (expect pending_anchor, not tampered).
  publicVerifyCache.clear();
  const pre = await verifyPublicCredential(TARGET_ID);
  ok("pre-anchor verify status", `${pre.status} reason=${pre.reason}`);
  console.log(`checks ${JSON.stringify(pre.checks)}`);
  if (pre.status === "tampered" || pre.status === "revoked" || pre.status === "not_found") {
    fail(`validation failed: status=${pre.status} reason=${pre.reason} checks=${JSON.stringify(pre.checks)}`);
  }
  if (pre.checks.document !== "valid") fail(`document check=${pre.checks.document}`);
  if (pre.checks.signature !== "valid") fail(`signature check=${pre.checks.signature}`);
  if (pre.checks.holder !== "bound") fail(`holder check=${pre.checks.holder}`);
  if (pre.checks.issuer !== "trusted") fail(`issuer check=${pre.checks.issuer}`);
  if (pre.checks.evidence === "mismatch") fail("evidence integrity mismatch");
  if (pre.checks.revocation === "revoked" || pre.checks.revocation === "revocation_pending") {
    fail(`revocation check=${pre.checks.revocation}`);
  }
  if (pre.status !== "pending_anchor" && pre.status !== "evidence_unavailable") {
    // evidence_unavailable is reported but still allows anchoring the signed credential hash;
    // stop only on security failures above.
    if (pre.status !== "ledger_unavailable") {
      fail(`unexpected pre-anchor status ${pre.status}`);
    }
  }
  ok("pre-anchor security checks passed");

  const peerEndpoint = requireEnv("FABRIC_PEER_ENDPOINT");
  const mspId = requireEnv("FABRIC_MSP_ID");
  const channel = requireEnv("FABRIC_CHANNEL");
  const chaincode = requireEnv("FABRIC_CHAINCODE");
  const certPath = requireEnv("FABRIC_CERT_PATH");
  const keyPath = requireEnv("FABRIC_KEY_PATH");
  const tlsCertPath = requireEnv("FABRIC_TLS_CERT_PATH");
  const contractName = envValue("FABRIC_CONTRACT_NAME") || "CredentialAnchor";
  const tlsOverrideHost = envValue("FABRIC_TLS_OVERRIDE_HOST") || undefined;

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
  resetLedgerServiceForTests(ledger);

  const storeRow = await supabaseAnchorStore.getByIdOrUri(TARGET_ID);
  if (!storeRow) fail("outbox store could not load target");

  try {
    console.log(`anchor only UUID ${TARGET_ID}`);
    const outcome = await processOneAnchor(
      storeRow,
      {
        ledger,
        store: supabaseAnchorStore,
        batchSize: 1,
        maxAttempts: Number(envValue("FABRIC_ANCHOR_MAX_ATTEMPTS") || 8),
        backoffBaseMs: Number(envValue("FABRIC_ANCHOR_BACKOFF_MS") || 1000),
      },
      new Date(),
      true,
    );
    if (outcome !== "succeeded") {
      const latest = await loadCredentialByIdOrUri(TARGET_ID);
      fail(
        `processOneAnchor outcome=${outcome} status=${latest?.anchor_status} err=${latest?.anchor_last_error ?? "none"}`,
      );
    }
    ok("processOneAnchor succeeded");

    const anchored = await loadCredentialByIdOrUri(TARGET_ID);
    if (!anchored) fail("row missing after anchor");
    if (anchored.anchor_status !== "anchored" || !anchored.anchor_tx_id) {
      fail(`DB not synchronized: status=${anchored.anchor_status} tx=${anchored.anchor_tx_id}`);
    }
    ok("Supabase synchronized", `tx=${anchored.anchor_tx_id}`);

    // Preserve original credential material.
    if (anchored.credential_hash !== fingerprint.hash) fail("credential_hash changed");
    if (JSON.stringify(anchored.proof) !== fingerprint.proof) fail("proof changed");
    if (JSON.stringify(anchored.credential_document) !== fingerprint.document) fail("document changed");
    if (anchored.valid_from !== fingerprint.validFrom) fail("valid_from changed");
    if (anchored.holder_did !== fingerprint.holderDid) fail("holder_did changed");
    if (anchored.issuer_did !== fingerprint.issuerDid) fail("issuer_did changed");
    if (anchored.skill_name !== fingerprint.skillName) fail("skill_name changed");
    if (anchored.user_id !== fingerprint.userId) fail("user_id changed");
    ok("original credential preserved");

    const onChain = await ledger.verifyCredential(TARGET_ID, fingerprint.hash!);
    if (!onChain.exists || !onChain.hashMatches || onChain.status !== "active") {
      fail(`live ledger verify failed: ${JSON.stringify(onChain)}`);
    }
    ok("live blockchain hash match", onChain.status);

    const walletLedger = await resolveWalletLedgerAnchorStatus(
      {
        id: TARGET_ID,
        credential_hash: anchored.credential_hash,
        anchor_status: anchored.anchor_status,
        revoke_status: anchored.revoke_status,
      },
      ledger,
    );
    if (walletLedger !== "anchored") fail(`wallet ledger status=${walletLedger}`);
    ok("learner wallet ledger status", walletLedger);

    publicVerifyCache.clear();
    const verified = await verifyPublicCredential(TARGET_ID);
    ok("public/recruiter credential verify", `${verified.status} reason=${verified.reason}`);
    if (verified.status !== "verified") {
      fail(`expected verified, got ${verified.status} checks=${JSON.stringify(verified.checks)}`);
    }

    // Authorized sharing flow for this competency + credential.
    const share = await walletService.shareCompetency(fingerprint.userId, SKILL_ID, {
      selectionMode: "custom",
      selectedFields: ["competency_name", "holder_did", "issue_date"],
      shareScope: "issued",
      expiresInDays: 7,
      credentialId: TARGET_ID,
    });
    ok("wallet share created", share.tokenHint);

    const presentation = await walletService.getPublicPresentation(share.token);
    ok("public presentation access", presentation.verification.result);

    const publicCred = await walletService.getPublicCredential(share.token);
    ok(
      "recruiter public share verify",
      `status=${publicCred.status} ledger=${publicCred.ledgerStatus} verified=${publicCred.verified}`,
    );
    if (publicCred.ledgerStatus !== "verified") {
      fail(`share ledgerStatus=${publicCred.ledgerStatus} detail=${publicCred.ledgerDetail ?? "none"}`);
    }
    const shareLedger = publicCred.ledgerStatus;

    const afterQueue = await snapshotQueue();
    const othersAfter = afterQueue.filter((row) => row.id !== TARGET_ID);
    if (othersAfter.length !== othersBefore.length) {
      fail(`other queue size changed ${othersBefore.length}→${othersAfter.length}`);
    }
    for (const prev of othersBefore) {
      const next = othersAfter.find((row) => row.id === prev.id);
      if (!next) fail(`other credential ${prev.id} disappeared from queue`);
      if (next.anchor_status !== prev.anchor_status || next.anchor_tx_id !== prev.anchor_tx_id) {
        fail(`other credential ${prev.id} mutated ${prev.anchor_status}/${prev.anchor_tx_id}→${next.anchor_status}/${next.anchor_tx_id}`);
      }
    }
    ok("other historical pending/failed untouched", `${othersAfter.length} rows`);

    const stillNotBefore = envValue("FABRIC_ANCHOR_NOT_BEFORE");
    if (stillNotBefore !== notBefore) fail("NOT_BEFORE changed");
    if (envValue("FABRIC_ENABLED").toLowerCase() !== "true") fail("FABRIC_ENABLED changed");
    ok("cutoff + auto-anchor flags unchanged", `NOT_BEFORE=${stillNotBefore}`);

    console.log("\n=== SINGLE HISTORICAL ANCHOR RESULT ===");
    console.log(`credentialId=${TARGET_ID}`);
    console.log(`fabricTxId=${anchored.anchor_tx_id}`);
    console.log(`dbAnchorStatus=${anchored.anchor_status}`);
    console.log(`walletLedger=${walletLedger}`);
    console.log(`verifyStatus=${verified.status}`);
    console.log(`shareTokenHint=${share.tokenHint}`);
    console.log(`shareLedger=${shareLedger}`);
    console.log(`othersUntouched=${othersAfter.length}`);
    console.log("PASS  single historical Java credential anchored");
  } finally {
    ledger.close();
    resetLedgerServiceForTests(undefined);
  }
}

main().catch((err: unknown) => fail(err instanceof Error ? err.message : String(err)));
