/**
 * Probe the actually logged-in learner (from backend wallet logs).
 */
import path from "node:path";
import dotenv from "dotenv";

dotenv.config({ path: path.resolve(process.cwd(), ".env") });

import { supabaseService } from "../src/services/supabase.service";
import { resolveWalletLedgerAnchorStatus } from "../src/services/wallet-ledger-status";
import { createLedgerService } from "../src/services/ledger.service";

const USER = process.argv[2] || "a65ba94b-cc43-4188-a12a-a551e1662560";

function env(name: string): string {
  return process.env[name]?.trim() ?? "";
}

async function main(): Promise<void> {
  const notBefore = env("FABRIC_ANCHOR_NOT_BEFORE");
  console.log(JSON.stringify({ USER, NOT_BEFORE: notBefore, FABRIC_ENABLED: env("FABRIC_ENABLED") }));

  const { data: skills, error: sErr } = await supabaseService.client
    .from("declared_skills")
    .select("id, name, status, pipeline_stage, created_at, last_credential_sync_at")
    .eq("user_id", USER)
    .order("created_at", { ascending: false });
  if (sErr) throw new Error(sErr.message);
  console.log("\n=== skills ===");
  for (const s of skills ?? []) console.log(JSON.stringify(s));

  const { data: creds, error: cErr } = await supabaseService.client
    .from("credentials")
    .select(
      "id, credential_uri, name, skill_name, anchor_status, anchor_tx_id, anchored_at, created_at, updated_at, anchor_last_error, anchor_attempts, anchor_claim_token, anchor_claim_until, credential_hash, revoked_at",
    )
    .eq("user_id", USER)
    .order("created_at", { ascending: false });
  if (cErr) throw new Error(cErr.message);

  const ledger = createLedgerService({
    enabled: true,
    peerEndpoint: env("FABRIC_PEER_ENDPOINT"),
    mspId: env("FABRIC_MSP_ID"),
    channel: env("FABRIC_CHANNEL"),
    chaincode: env("FABRIC_CHAINCODE"),
    contractName: env("FABRIC_CONTRACT_NAME") || "CredentialAnchor",
    certPath: env("FABRIC_CERT_PATH"),
    keyPath: env("FABRIC_KEY_PATH"),
    tlsCertPath: env("FABRIC_TLS_CERT_PATH"),
    tlsOverrideHost: env("FABRIC_TLS_OVERRIDE_HOST") || undefined,
  });

  console.log("\n=== credentials ===");
  try {
    for (const c of creds ?? []) {
      const eligible = Date.parse(String(c.created_at)) >= Date.parse(notBefore);
      let walletLedger: string | null = null;
      let onChain: unknown = null;
      try {
        walletLedger = await resolveWalletLedgerAnchorStatus(
          {
            id: c.id,
            credential_hash: c.credential_hash,
            anchor_status: c.anchor_status,
            revoke_status: null,
          },
          ledger,
        );
        if (c.credential_hash) {
          onChain = await ledger.verifyCredential(c.id, c.credential_hash);
        }
      } catch (e) {
        walletLedger = `error:${e instanceof Error ? e.message : String(e)}`;
      }
      console.log(JSON.stringify({
        id: c.id,
        uri: c.credential_uri,
        skill_name: c.skill_name,
        created_at: c.created_at,
        vsCutoff: eligible ? "eligible" : "excluded",
        anchor_status: c.anchor_status,
        anchor_tx_id: c.anchor_tx_id,
        attempts: c.anchor_attempts,
        err: c.anchor_last_error,
        claim_until: c.anchor_claim_until,
        walletLedger,
        onChain,
      }, null, 2));
    }
  } finally {
    ledger.close();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
