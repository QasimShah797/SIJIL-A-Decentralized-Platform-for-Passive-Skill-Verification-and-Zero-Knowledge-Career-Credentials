import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  clearWalletLedgerStatusCacheForTests,
  resolveWalletLedgerAnchorStatus,
} from "./wallet-ledger-status";
import type { LedgerPort } from "./ledger.types";

function ledger(exists: boolean): LedgerPort {
  return {
    isEnabled: () => true,
    isReachable: async () => true,
    anchorCredential: async () => ({ txId: "x" }),
    revokeCredential: async () => ({ txId: "x" }),
    verifyCredential: async () => ({
      exists,
      hashMatches: exists,
      status: exists ? "active" : "",
    }),
    getHistory: async () => [],
    close: () => undefined,
  };
}

describe("resolveWalletLedgerAnchorStatus", () => {
  it("does not keep a cached pending status after the DB row is anchored", async () => {
    clearWalletLedgerStatusCacheForTests();
    const row = {
      id: "11111111-1111-1111-1111-111111111111",
      credential_hash: "abc",
      anchor_status: "pending",
      revoke_status: "not_required",
    };
    const first = await resolveWalletLedgerAnchorStatus(row, ledger(false));
    assert.equal(first, "pending");

    row.anchor_status = "anchored";
    const second = await resolveWalletLedgerAnchorStatus(row, ledger(true));
    assert.equal(second, "anchored");
  });
});
