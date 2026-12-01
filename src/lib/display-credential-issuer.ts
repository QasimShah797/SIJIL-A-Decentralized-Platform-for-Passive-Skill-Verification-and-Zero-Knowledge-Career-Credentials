/**
 * Human-facing credential issuer label.
 *
 * SIJIL platform issuance historically stored the learner's educational
 * institution (e.g. CUST) in issuer_name while signing with a platform
 * issuer DID (`did:web:issuer.<slug>.edu.pk`). Display must show SIJIL as
 * the credential issuer and must not treat the university as the issuer.
 *
 * Cryptographic issuer_did / signed documents are never rewritten here.
 */

const PLATFORM_ISSUER_DID = /^did:web:issuer\.[a-z0-9-]+\.edu\.pk$/i;

/** Names that were historically written as issuer_name but are institutions. */
const INSTITUTION_MISTAKEN_AS_ISSUER = /^(cust|comsats(?:\s+university(?:\s+islamabad)?)?|capital\s+university(?:\s+of\s+science(?:\s+and\s+technology)?)?)$/i;

export type CredentialIssuerDisplayInput = {
  issuerName?: string | null;
  issuerDid?: string | null;
};

export function isSijilPlatformIssuerDid(issuerDid?: string | null): boolean {
  const did = (issuerDid ?? "").trim();
  return Boolean(did) && PLATFORM_ISSUER_DID.test(did);
}

/**
 * Returns the brand/name to show next to "Issued by …".
 * Prefer platform brand for SIJIL-issued credentials; keep other issuers intact.
 */
export function displayCredentialIssuer(input: CredentialIssuerDisplayInput): string {
  const name = (input.issuerName ?? "").trim();
  const did = (input.issuerDid ?? "").trim();

  if (/^sijil$/i.test(name)) return "SIJIL";

  if (isSijilPlatformIssuerDid(did)) return "SIJIL";

  // Legacy rows with institution text and missing/blank DID still map to SIJIL
  // only when the stored name is clearly an educational institution label.
  if (name && INSTITUTION_MISTAKEN_AS_ISSUER.test(name) && !did) return "SIJIL";

  if (name) return name;
  if (did) return did;
  return "SIJIL";
}

/** Educational institution is profile/university context — never the credential issuer. */
export function displayEducationalInstitution(institutionName?: string | null): string | null {
  const value = (institutionName ?? "").trim();
  if (!value) return null;
  if (/^sijil$/i.test(value)) return null;
  return value;
}
