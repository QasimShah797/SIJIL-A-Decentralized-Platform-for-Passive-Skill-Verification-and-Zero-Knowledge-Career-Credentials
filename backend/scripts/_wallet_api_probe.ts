/**
 * Confirm real learner wallet views for Java + TypeScript after the cache fix.
 */
import path from "node:path";
import dotenv from "dotenv";

dotenv.config({ path: path.resolve(process.cwd(), ".env") });

import { CredentialsService } from "../src/services/credentials.service";
import { clearWalletLedgerStatusCacheForTests } from "../src/services/wallet-ledger-status";
import { getEvaluateLedgerService } from "../src/services/ledger.factory";
import type { AuthCaller } from "../src/services/learner-access";

const USER = "a65ba94b-cc43-4188-a12a-a551e1662560";

async function main(): Promise<void> {
  const caller: AuthCaller = { id: USER, roles: ["learner"] };
  const svc = new CredentialsService();
  clearWalletLedgerStatusCacheForTests();
  const ledger = getEvaluateLedgerService();
  try {
    const clean = await svc.getWallet(USER, caller);
    console.log("=== learner wallet credentials ===");
    for (const c of clean) {
      console.log(JSON.stringify({
        skill: c.skill,
        anchorStatus: c.anchorStatus,
        ledgerAnchorStatus: c.ledgerAnchorStatus,
        anchorTxId: c.anchorTxId,
        id: c.id,
      }));
    }

    const ts = clean.find((c) => String(c.skill).toLowerCase() === "typescript");
    const java = clean.find((c) => String(c.skill).toLowerCase() === "java");
    if (!ts || ts.ledgerAnchorStatus !== "anchored" || ts.anchorStatus !== "anchored" || !ts.anchorTxId) {
      throw new Error(`TypeScript wallet status wrong: ${JSON.stringify(ts)}`);
    }
    if (!java || java.anchorStatus !== "pending" || java.ledgerAnchorStatus !== "pending") {
      throw new Error(`Java should remain historical pending: ${JSON.stringify(java)}`);
    }
    console.log("\nPASS learner wallet status: Typescript anchored, Java historical pending");
    console.log(`TS_TX=${ts.anchorTxId}`);
    console.log(`JAVA_ID_URI=${java.id}`);
  } finally {
    ledger.close();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
