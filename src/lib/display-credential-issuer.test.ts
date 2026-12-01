import { describe, expect, it } from "vitest";
import {
  displayCredentialIssuer,
  displayEducationalInstitution,
  isSijilPlatformIssuerDid,
} from "./display-credential-issuer";

describe("displayCredentialIssuer", () => {
  it("shows SIJIL for platform-issued credentials that stored CUST as issuer_name", () => {
    expect(displayCredentialIssuer({
      issuerName: "CUST",
      issuerDid: "did:web:issuer.cust.edu.pk",
    })).toBe("SIJIL");
  });

  it("shows SIJIL when issuer_did is the platform pattern even if name is a university", () => {
    expect(displayCredentialIssuer({
      issuerName: "COMSATS University Islamabad",
      issuerDid: "did:web:issuer.sijil.edu.pk",
    })).toBe("SIJIL");
  });

  it("never treats the learner institution as the issuer when DID is platform-issued", () => {
    const institution = "CUST";
    const issuer = displayCredentialIssuer({
      issuerName: institution,
      issuerDid: "did:web:issuer.cust.edu.pk",
    });
    expect(issuer).toBe("SIJIL");
    expect(issuer).not.toBe(institution);
    expect(displayEducationalInstitution(institution)).toBe("CUST");
  });

  it("keeps other legitimate issuers unchanged", () => {
    expect(displayCredentialIssuer({
      issuerName: "DataCamp",
      issuerDid: "did:web:issuer.datacamp.com",
    })).toBe("DataCamp");
  });

  it("maps legacy institution-only issuer_name without DID to SIJIL", () => {
    expect(displayCredentialIssuer({ issuerName: "CUST", issuerDid: null })).toBe("SIJIL");
  });

  it("detects platform issuer DIDs", () => {
    expect(isSijilPlatformIssuerDid("did:web:issuer.cust.edu.pk")).toBe(true);
    expect(isSijilPlatformIssuerDid("did:web:issuer.datacamp.com")).toBe(false);
  });
});
