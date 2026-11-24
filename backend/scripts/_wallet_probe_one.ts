import { loadCredentialByIdOrUri } from "../src/services/credential-verify.service";
import { resolveWalletLedgerAnchorStatus } from "../src/services/wallet-ledger-status";
import { getEvaluateLedgerService } from "../src/services/ledger.factory";

async function main(): Promise<void> {
  const id = process.argv[2];
  if (!id) {
    console.error("usage: _wallet_probe_one.ts <credentialId>");
    process.exit(1);
  }

  const row = await loadCredentialByIdOrUri(id);
  if (!row) {
    console.error("missing");
    process.exit(1);
  }
  const ledger = getEvaluateLedgerService();
  try {
    const walletLedger = await resolveWalletLedgerAnchorStatus(
      {
        id: row.id,
        credential_hash: row.credential_hash,
        anchor_status: row.anchor_status,
        revoke_status: row.revoke_status,
      },
      ledger,
    );
    console.log(
      JSON.stringify(
        {
          id: row.id,
          db_anchor_status: row.anchor_status,
          anchor_tx_id: row.anchor_tx_id,
          walletLedger,
        },
        null,
        2,
      ),
    );
  } finally {
    ledger.close();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
