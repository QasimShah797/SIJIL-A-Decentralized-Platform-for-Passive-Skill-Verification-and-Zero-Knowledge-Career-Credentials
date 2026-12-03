import { describe, expect, it } from "vitest";
import { presentBlockchainAnchor } from "./CandidateCredentials";

describe("presentBlockchainAnchor", () => {
  it("maps honest verification states without inventing confirmation", () => {
    expect(presentBlockchainAnchor("match", "tx")).toEqual({
      label: "Confirmed on ledger",
      badge: "Confirmed",
      positive: true,
    });
    expect(presentBlockchainAnchor("pending", null)).toEqual({
      label: "Not submitted",
      badge: "Not submitted",
      positive: false,
    });
    expect(presentBlockchainAnchor("pending", "tx-1")).toEqual({
      label: "Pending confirmation",
      badge: "Pending confirmation",
      positive: false,
    });
    expect(presentBlockchainAnchor("failed", null)).toEqual({
      label: "Anchor submission failed",
      badge: "Failed",
      positive: false,
    });
    expect(presentBlockchainAnchor("unavailable", null)).toEqual({
      label: "Blockchain unavailable",
      badge: "Blockchain unavailable",
      positive: false,
    });
    expect(presentBlockchainAnchor("missing", null).badge).toBe("Not found on ledger");
    expect(presentBlockchainAnchor("hash_mismatch", null).badge).toBe("Failed");
  });
});
