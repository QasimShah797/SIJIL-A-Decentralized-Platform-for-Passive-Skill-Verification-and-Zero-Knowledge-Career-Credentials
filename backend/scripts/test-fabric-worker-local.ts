import "dotenv/config";
import { randomUUID, createHash } from "node:crypto";
import { createLedgerService } from "../src/services/ledger.service";
import { processAnchorBatch, type AnchorOutboxStore, type OutboxCredential } from "../src/services/anchor-outbox";

if (process.env.FABRIC_ENABLED !== "false") {
  throw new Error("Keep FABRIC_ENABLED=false");
}

const id = randomUUID();
const now = new Date().toISOString();

const row: OutboxCredential = {
  id,
  credentialHash: createHash("sha256").update(id).digest("hex"),
  issuerDid: "did:example:sijil-test-issuer",
  holderDid: "did:example:sijil-test-holder",
  issuedAt: now,
  anchorStatus: "pending",
  anchorAttempts: 0,
  createdAt: now,
  updatedAt: now,
};

const store: AnchorOutboxStore = {
  async listCandidates() {
    return row.anchorStatus === "pending" ? [row] : [];
  },
  async claimAnchor(credentialId, token) {
    if (credentialId !== row.id || row.anchorStatus !== "pending") return null;
    row.claimToken = token;
    return { ...row };
  },
  async markAnchored(credentialId, txId) {
    if (credentialId !== row.id) throw new Error("Unexpected credential");
    row.anchorStatus = "anchored";
    row.anchorTxId = txId;
  },
  async markFailed(_id, attempts) {
    row.anchorStatus = "failed";
    row.anchorAttempts = attempts;
  },
  async getByIdOrUri() { return { ...row }; },
  async resetForRetry() { return { ...row }; },
  async countByStatus(status) {
    return row.anchorStatus === status ? 1 : 0;
  },
  async listRevokeCandidates() { return []; },
  async markRevokeSucceeded() {},
  async markRevokeFailed() {},
};

const ledger = createLedgerService({
  enabled: true,
  peerEndpoint: process.env.FABRIC_PEER_ENDPOINT!,
  mspId: process.env.FABRIC_MSP_ID!,
  channel: process.env.FABRIC_CHANNEL!,
  chaincode: process.env.FABRIC_CHAINCODE!,
  contractName: process.env.FABRIC_CONTRACT_NAME || "CredentialAnchor",
  certPath: process.env.FABRIC_CERT_PATH!,
  keyPath: process.env.FABRIC_KEY_PATH!,
  tlsCertPath: process.env.FABRIC_TLS_CERT_PATH!,
  tlsOverrideHost: process.env.FABRIC_TLS_OVERRIDE_HOST || undefined,
});

async function main() {
try {
  const result = await processAnchorBatch({
    ledger,
    store,
    batchSize: 1,
    maxAttempts: 3,
    backoffBaseMs: 1000,
    leaseMs: 30000,
  });

  console.log("Worker result:", result);
  console.log("Credential status:", row.anchorStatus);
  console.log("Transaction ID:", row.anchorTxId);

  const verification = await ledger.verifyCredential(id, row.credentialHash);
  console.log("Blockchain verification:", verification);

  if (
    result.succeeded !== 1 ||
    row.anchorStatus !== "anchored" ||
    !verification.exists ||
    !verification.hashMatches
  ) {
    throw new Error("End-to-end worker test failed");
  }

  console.log("SUCCESS: Automatic anchoring worker + Fabric verification passed!");
} finally {
  ledger.close();
}

}

main().catch((err) => {
  console.error("FAILED:", err.message);
  process.exitCode = 1;
});
