import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  createLedgerService,
  LedgerService,
  LEDGER_HEALTH_PROBE_CREDENTIAL_ID,
  LEDGER_HEALTH_PROBE_HASH,
  type LedgerServiceConfig,
} from "./ledger.service";
import { LedgerDisabledError } from "./ledger.errors";
import type { AnchorCredentialInput, VerifyCredentialResult } from "./ledger.types";

const sample: AnchorCredentialInput = {
  credentialId: "11111111-1111-1111-1111-111111111111",
  hash: "ab".repeat(32),
  issuerDid: "did:web:issuer.cust.edu.pk",
  holderDid: "did:key:z6Mktest",
  issuedAt: "2026-09-30T00:00:00.000Z",
};

const enabledConfig: Extract<LedgerServiceConfig, { enabled: true }> = {
  enabled: true,
  peerEndpoint: "localhost:7051",
  mspId: "Org1MSP",
  channel: "sijil",
  chaincode: "credentialanchor",
  certPath: "C:\\unused\\cert.pem",
  keyPath: "C:\\unused\\key_sk",
  tlsCertPath: "C:\\unused\\ca.crt",
};

class ReachabilityProbeLedger extends LedgerService {
  private lastProbe: { credentialId: string; hash: string } | null = null;

  constructor(
    config: LedgerServiceConfig,
    private readonly behavior: "healthy" | "unavailable" | "misconfigured",
  ) {
    super(config);
  }

  override async verifyCredential(credentialId: string, hashValue: string): Promise<VerifyCredentialResult> {
    this.lastProbe = { credentialId, hash: hashValue };
    if (this.behavior === "healthy") {
      return { exists: false, hashMatches: false, status: "" };
    }
    if (this.behavior === "misconfigured") {
      throw new Error("ENOENT: no such file or directory, open 'C:\\unused\\cert.pem'");
    }
    throw new Error("14 UNAVAILABLE: failed to connect to all addresses");
  }

  probed(): { credentialId: string; hash: string } | null {
    return this.lastProbe;
  }
}

describe("LedgerService FABRIC_ENABLED=false", () => {
  const ledger = createLedgerService({ enabled: false });

  it("reports disabled and unreachable", async () => {
    assert.equal(ledger.isEnabled(), false);
    assert.equal(await ledger.isReachable(), false);
  });

  it("throws LedgerDisabledError from every ledger call", async () => {
    await assert.rejects(() => ledger.anchorCredential(sample), LedgerDisabledError);
    await assert.rejects(() => ledger.revokeCredential(sample.credentialId, "test"), LedgerDisabledError);
    await assert.rejects(() => ledger.verifyCredential(sample.credentialId, sample.hash), LedgerDisabledError);
    await assert.rejects(() => ledger.getHistory(sample.credentialId), LedgerDisabledError);
  });
});

describe("LedgerService isReachable probe", () => {
  it("reports healthy when evaluate succeeds for a missing probe credential", async () => {
    const ledger = new ReachabilityProbeLedger(enabledConfig, "healthy");
    assert.equal(ledger.isEnabled(), true);
    assert.equal(await ledger.isReachable(), true);
    assert.deepEqual(ledger.probed(), {
      credentialId: LEDGER_HEALTH_PROBE_CREDENTIAL_ID,
      hash: LEDGER_HEALTH_PROBE_HASH,
    });
  });

  it("reports unavailable when the peer/gateway cannot be reached", async () => {
    const ledger = new ReachabilityProbeLedger(enabledConfig, "unavailable");
    assert.equal(await ledger.isReachable(), false);
  });

  it("reports unreachable when Fabric identity files are misconfigured", async () => {
    const ledger = new ReachabilityProbeLedger(enabledConfig, "misconfigured");
    assert.equal(await ledger.isReachable(), false);
  });

  it("uses a UUID probe id compatible with CredentialAnchor chaincode", () => {
    assert.match(LEDGER_HEALTH_PROBE_CREDENTIAL_ID, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
    assert.equal(LEDGER_HEALTH_PROBE_HASH.length, 64);
    assert.notEqual(LEDGER_HEALTH_PROBE_CREDENTIAL_ID, "health-probe");
  });
});
