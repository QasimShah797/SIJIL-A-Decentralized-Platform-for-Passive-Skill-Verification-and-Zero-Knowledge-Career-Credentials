/**
 * Post-check: anchored credential + disabled ledger => ledger_unavailable.
 */
import path from "node:path";
import dotenv from "dotenv";
dotenv.config({ path: path.resolve(process.cwd(), ".env") });

try {
  const ws = require("ws");
  (globalThis as { WebSocket?: unknown }).WebSocket = ws.WebSocket ?? ws;
} catch {
  // optional
}

import {
  loadCredentialByIdOrUri,
  snapshotFromRow,
} from "../src/services/credential-verify.service";
import { evaluateCredentialVerification } from "../src/services/credential-verify";
import { verifyCredentialHash } from "../src/services/signing.service";
import { LedgerDisabledError } from "../src/services/ledger.errors";
import type { LedgerPort } from "../src/services/ledger.types";

const CREDENTIAL_ID = process.argv[2];

async function main(): Promise<void> {
  if (!CREDENTIAL_ID) throw new Error("credential id required");
  const row = await loadCredentialByIdOrUri(CREDENTIAL_ID);
  if (!row) throw new Error("not found");
  const disabled: LedgerPort = {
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
  const result = await evaluateCredentialVerification(snapshotFromRow(row), {
    verifySignature: (h, p) => verifyCredentialHash(h, p),
    ledger: disabled,
  });
  console.log(`anchor_status=${row.anchor_status}`);
  console.log(`status=${result.status} reason=${result.reason}`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
