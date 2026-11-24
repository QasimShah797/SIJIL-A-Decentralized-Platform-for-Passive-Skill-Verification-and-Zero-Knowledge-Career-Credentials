/**
 * Locate Java skill credentials and compare against FABRIC_ANCHOR_NOT_BEFORE.
 */
import path from "node:path";
import dotenv from "dotenv";

dotenv.config({ path: path.resolve(process.cwd(), ".env") });

import { supabaseService } from "../src/services/supabase.service";
import { resolveWalletLedgerAnchorStatus } from "../src/services/wallet-ledger-status";
import { getEvaluateLedgerService } from "../src/services/ledger.factory";

async function main(): Promise<void> {
  const notBefore = (process.env.FABRIC_ANCHOR_NOT_BEFORE ?? "").trim();
  const notBeforeMs = Date.parse(notBefore);

  const { data: skills, error: skillErr } = await supabaseService.client
    .from("declared_skills")
    .select("id, user_id, name, status, pipeline_stage, created_at")
    .ilike("name", "java")
    .eq("status", "Credential Issued")
    .order("created_at", { ascending: false })
    .limit(40);
  if (skillErr) throw new Error(skillErr.message);

  console.log("\n=== Issued Java skills ===");
  for (const s of skills ?? []) {
    console.log(
      JSON.stringify({
        skillId: s.id,
        name: s.name,
        status: s.status,
        stage: s.pipeline_stage,
        user_id: s.user_id,
        skill_created_at: s.created_at,
      }),
    );
  }

  const { data: creds, error: credErr } = await supabaseService.client
    .from("credentials")
    .select(
      "id, credential_uri, user_id, name, skill_name, anchor_status, anchor_tx_id, anchored_at, created_at, credential_hash, revoke_status, anchor_last_error, anchor_attempts",
    )
    .ilike("skill_name", "java")
    .order("created_at", { ascending: false })
    .limit(40);
  if (credErr) throw new Error(credErr.message);

  console.log("\n=== Java credentials ===");
  const ledger = getEvaluateLedgerService();
  try {
    for (const c of creds ?? []) {
      const created = String(c.created_at);
      const eligible =
        Number.isFinite(notBeforeMs) && Date.parse(created) >= notBeforeMs;
      let walletLedger: string | null = null;
      try {
        walletLedger = await resolveWalletLedgerAnchorStatus(
          {
            id: c.id,
            credential_hash: c.credential_hash,
            anchor_status: c.anchor_status,
            revoke_status: c.revoke_status,
          },
          ledger,
        );
      } catch (e) {
        walletLedger = `error:${e instanceof Error ? e.message : String(e)}`;
      }
      console.log(
        JSON.stringify(
          {
            id: c.id,
            uri: c.credential_uri,
            name: c.name,
            skill_name: c.skill_name,
            user_id: c.user_id,
            created_at: c.created_at,
            NOT_BEFORE: notBefore,
            vsCutoff: eligible ? "AFTER_OR_EQ (worker-eligible)" : "BEFORE (excluded by cutoff)",
            anchor_status: c.anchor_status,
            anchor_tx_id: c.anchor_tx_id,
            anchored_at: c.anchored_at,
            anchor_last_error: c.anchor_last_error,
            anchor_attempts: c.anchor_attempts,
            walletLedger,
          },
          null,
          2,
        ),
      );
    }
  } finally {
    ledger.close();
  }

  // Focus: user who hit wallet recently for JAVA skill
  const focusUser = "b63522b7-d825-4f13-9ab2-bf258df7e810";
  const { data: focusCreds, error: fErr } = await supabaseService.client
    .from("credentials")
    .select(
      "id, credential_uri, name, skill_name, anchor_status, anchor_tx_id, anchored_at, created_at, anchor_last_error, anchor_attempts",
    )
    .eq("user_id", focusUser)
    .order("created_at", { ascending: false });
  if (fErr) throw new Error(fErr.message);
  console.log(`\n=== All credentials for focus user ${focusUser} ===`);
  for (const c of focusCreds ?? []) {
    const eligible =
      Number.isFinite(notBeforeMs) && Date.parse(String(c.created_at)) >= notBeforeMs;
    console.log(
      JSON.stringify({
        id: c.id,
        skill_name: c.skill_name,
        name: c.name,
        created_at: c.created_at,
        vsCutoff: eligible ? "eligible" : "excluded",
        anchor_status: c.anchor_status,
        anchor_tx_id: c.anchor_tx_id,
        err: c.anchor_last_error,
      }),
    );
  }

  const { data: pending, error: pErr } = await supabaseService.client
    .from("credentials")
    .select("id, name, skill_name, created_at, anchor_status, anchor_tx_id, anchor_last_error, user_id")
    .in("anchor_status", ["pending", "failed"])
    .order("created_at", { ascending: false })
    .limit(30);
  if (pErr) throw new Error(pErr.message);
  console.log("\n=== Recent pending/failed ===");
  for (const p of pending ?? []) {
    const eligible =
      Number.isFinite(notBeforeMs) && Date.parse(String(p.created_at)) >= notBeforeMs;
    console.log(
      JSON.stringify({
        id: p.id,
        name: p.name,
        skill_name: p.skill_name,
        user_id: p.user_id,
        created_at: p.created_at,
        anchor_status: p.anchor_status,
        vsCutoff: eligible ? "eligible" : "excluded",
        err: p.anchor_last_error,
      }),
    );
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
