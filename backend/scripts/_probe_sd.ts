import { createClaimSalt, buildSelectiveDisclosureManifest, attachSelectiveDisclosureToDocument, readSelectiveDisclosureManifest } from "../src/services/sd-claim-disclosure";
import { buildCredentialDocument } from "../src/services/credential-document.service";
import { canonicalizeJson } from "../src/utils/canonicalize";
import { generateSha256Hash } from "../src/utils/generateHash";

async function main(): Promise<void> {
  const built = buildCredentialDocument({
    credentialUri: "urn:uuid:t",
    issuerDid: "did:web:x",
    holderDid: "did:key:z6Mktestxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
    skill: "TS",
    evidenceCount: 1,
    evidenceHashes: ["ab".repeat(32)],
    validFrom: new Date().toISOString(),
  });
  try {
    const claims = [
      { claimId: "competency_name", value: "TS", salt: createClaimSalt() },
      { claimId: "holder_did", value: "did:key:z6Mktestxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx", salt: createClaimSalt() },
      { claimId: "issue_date", value: built.document.validFrom ?? new Date().toISOString(), salt: createClaimSalt() },
    ];
    const manifest = buildSelectiveDisclosureManifest(claims);
    const doc = attachSelectiveDisclosureToDocument(built.document, manifest);
    const hash = generateSha256Hash(canonicalizeJson(doc));
    console.log("sd_ok", Boolean(readSelectiveDisclosureManifest(doc)), hash.slice(0, 16));
  } catch (e) {
    console.error("sd_fail", e instanceof Error ? e.stack ?? e.message : e);
    process.exit(1);
  }
}

main();
