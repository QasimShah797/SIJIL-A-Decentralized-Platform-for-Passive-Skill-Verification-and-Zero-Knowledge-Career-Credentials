/**
 * Environment variable loading and validation for the SIJIL backend.
 * Centralizes all process.env access so other modules stay config-free.
 */
import path from "node:path";
import dotenv from "dotenv";
import { z } from "zod";
import { fabricIdentityFilesExist } from "../utils/fabric-paths";
import { productionOriginProblems } from "./production-origins";

dotenv.config({ path: path.resolve(process.cwd(), ".env") });
dotenv.config({ path: path.resolve(process.cwd(), "../.env.local") });

function firstEnv(...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = process.env[key]?.trim();
    if (value) return value;
  }
  return undefined;
}

/** dotenv stores KEY= as ""; Zod .optional() accepts only undefined, not empty string. */
function emptyToUndefined(val: unknown): unknown {
  if (val === undefined || val === null) return undefined;
  if (typeof val === "string" && val.trim() === "") return undefined;
  if (typeof val === "string") return val.trim();
  return val;
}

const optionalNonEmptyString = z.preprocess(emptyToUndefined, z.string().min(1).optional());
const optionalEmail = z.preprocess(emptyToUndefined, z.string().email().optional());

const booleanFromEnv = z.preprocess((val: unknown) => {
  if (val === true || val === false) return val;
  if (val === undefined || val === "") return false;
  if (typeof val === "string") {
    const normalized = val.trim().toLowerCase();
    return normalized === "true" || normalized === "1";
  }
  return false;
}, z.boolean());

const envSchema = z.object({
  PORT: z.coerce.number().default(5000),
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  SUPABASE_URL: z.string().url(),
  SUPABASE_SERVICE_ROLE_KEY: z
    .string()
    .min(1)
    .refine(
      (v) => !v.includes("PASTE_") && !v.includes("your_service_role"),
      "Set SUPABASE_SERVICE_ROLE_KEY in backend/.env (Supabase Dashboard → API → service_role)",
    ),
  SUPABASE_ANON_KEY: z.string().min(1),
  CORS_ORIGIN: z.string().default("http://localhost:8080,http://localhost:8081"),
  FRONTEND_URL: z.string().default("http://localhost:8080"),
  PRESENTATION_SIGNING_SECRET: z.string().min(32, "PRESENTATION_SIGNING_SECRET must be at least 32 characters"),
  ISSUER_ED25519_PRIVATE_KEY: optionalNonEmptyString,
  ISSUER_ED25519_PUBLIC_KEY: optionalNonEmptyString,
  SMTP_HOST: z.string().default("smtp.gmail.com"),
  SMTP_PORT: z.coerce.number().default(587),
  SMTP_USER: optionalEmail,
  SMTP_PASS: optionalNonEmptyString,
  EMAIL_FROM: optionalNonEmptyString,
  GITHUB_OAUTH_CLIENT_ID: optionalNonEmptyString,
  GITHUB_OAUTH_CLIENT_SECRET: optionalNonEmptyString,
  APPLE_PASS_CERT: optionalNonEmptyString,
  APPLE_PASS_KEY: optionalNonEmptyString,
  APPLE_PASS_TYPE_ID: optionalNonEmptyString,
  APPLE_PASS_TEAM_ID: optionalNonEmptyString,
  APPLE_PASS_WWDR: optionalNonEmptyString,
  APPLE_PASS_KEY_PASSPHRASE: optionalNonEmptyString,
  GOOGLE_WALLET_ISSUER_ID: optionalNonEmptyString,
  GOOGLE_WALLET_SA_KEY: optionalNonEmptyString,
  GOOGLE_CALENDAR_CLIENT_ID: optionalNonEmptyString,
  GOOGLE_CALENDAR_CLIENT_SECRET: optionalNonEmptyString,
  GOOGLE_CALENDAR_REDIRECT_URI: optionalNonEmptyString,
  GOOGLE_CALENDAR_TOKEN_ENCRYPTION_KEY: z.preprocess(
    emptyToUndefined,
    z.string().min(32, "GOOGLE_CALENDAR_TOKEN_ENCRYPTION_KEY must be at least 32 characters").optional(),
  ),
  FABRIC_ENABLED: booleanFromEnv,
  FABRIC_PEER_ENDPOINT: optionalNonEmptyString,
  FABRIC_MSP_ID: optionalNonEmptyString,
  FABRIC_CHANNEL: optionalNonEmptyString,
  FABRIC_CHAINCODE: optionalNonEmptyString,
  FABRIC_CONTRACT_NAME: z.preprocess(emptyToUndefined, z.string().min(1).default("CredentialAnchor")),
  FABRIC_CERT_PATH: optionalNonEmptyString,
  FABRIC_KEY_PATH: optionalNonEmptyString,
  FABRIC_TLS_CERT_PATH: optionalNonEmptyString,
  FABRIC_TLS_OVERRIDE_HOST: optionalNonEmptyString,
  FABRIC_ANCHOR_INTERVAL_MS: z.coerce.number().int().positive().default(15_000),
  FABRIC_ANCHOR_BATCH_SIZE: z.coerce.number().int().positive().default(10),
  FABRIC_ANCHOR_MAX_ATTEMPTS: z.coerce.number().int().positive().default(8),
  FABRIC_ANCHOR_BACKOFF_MS: z.coerce.number().int().nonnegative().default(5_000),
  FABRIC_ANCHOR_LEASE_MS: z.coerce.number().int().positive().default(60_000),
  /** ISO time. Unset holds the anchor worker so existing pending/failed rows are not submitted. */
  FABRIC_ANCHOR_NOT_BEFORE: optionalNonEmptyString,
  /** Must be explicitly true before the worker submits RevokeCredential. */
  FABRIC_REVOCATION_SUBMIT: booleanFromEnv,
  /** Must be explicitly true before admin repair submits a new anchor. */
  FABRIC_RECONCILE_SUBMIT: booleanFromEnv,
  /** Break-glass only. Normal operation uses the sijil-app identity, not Org1 Admin. */
  FABRIC_ALLOW_ADMIN_IDENTITY: booleanFromEnv,
  TRUST_PROXY: booleanFromEnv,
  /** When true, allow https://*.trycloudflare.com browser origins (Cloudflare Quick Tunnel demos). */
  CORS_ALLOW_TRYCLOUDFLARE: booleanFromEnv,
});

const parsed = envSchema.safeParse({
  ...process.env,
  SUPABASE_URL: firstEnv("SUPABASE_URL", "VITE_SUPABASE_URL"),
  SUPABASE_ANON_KEY: firstEnv("SUPABASE_ANON_KEY", "VITE_SUPABASE_ANON_KEY"),
  SUPABASE_SERVICE_ROLE_KEY: firstEnv(
    "SUPABASE_SERVICE_ROLE_KEY",
    "VITE_SUPABASE_ANON_KEY",
  ),
  GITHUB_OAUTH_CLIENT_ID: firstEnv("GITHUB_OAUTH_CLIENT_ID", "VITE_GITHUB_CLIENT_ID"),
  GITHUB_OAUTH_CLIENT_SECRET: firstEnv("GITHUB_OAUTH_CLIENT_SECRET"),
});

if (!parsed.success) {
  console.error("Invalid environment variables:", parsed.error.flatten().fieldErrors);
  process.exit(1);
}

if (parsed.data.FABRIC_ENABLED) {
  const requiredWhenEnabled = [
    "FABRIC_PEER_ENDPOINT",
    "FABRIC_MSP_ID",
    "FABRIC_CHANNEL",
    "FABRIC_CHAINCODE",
    "FABRIC_CERT_PATH",
    "FABRIC_KEY_PATH",
    "FABRIC_TLS_CERT_PATH",
  ] as const;
  const missing = requiredWhenEnabled.filter((key) => !parsed.data[key]);
  if (missing.length > 0) {
    console.error("FABRIC_ENABLED=true requires:", missing.join(", "));
    process.exit(1);
  }
  const certPath = parsed.data.FABRIC_CERT_PATH ?? "";
  const usesAdmin = /\/users\/Admin@/i.test(certPath) || /Admin@org1\.example\.com/i.test(certPath);
  if (usesAdmin && !parsed.data.FABRIC_ALLOW_ADMIN_IDENTITY) {
    console.error(
      "FABRIC_ENABLED refuses the Org1 Admin certificate. Enroll the sijil-app identity (fabric/scripts/enroll-app-identity.sh) and point FABRIC_CERT_PATH and FABRIC_KEY_PATH at that user. FABRIC_ALLOW_ADMIN_IDENTITY=true is break-glass only.",
    );
    process.exit(1);
  }
  // Soft warning only: path resolution for WSL happens in ledger.factory at connect time.
  const identityCheck = fabricIdentityFilesExist({
    certPath: parsed.data.FABRIC_CERT_PATH ?? "",
    keyPath: parsed.data.FABRIC_KEY_PATH ?? "",
    tlsCertPath: parsed.data.FABRIC_TLS_CERT_PATH ?? "",
  });
  if (!identityCheck.ok) {
    console.warn(
      JSON.stringify({
        level: "warn",
        event: "fabric_identity_files_missing",
        missing: identityCheck.missing,
        hint: "FABRIC_*_PATH must resolve on this host (use WSL /home paths or \\\\wsl$\\Ubuntu\\... on Windows).",
      }),
    );
  }
}

export const env = parsed.data;

if (env.NODE_ENV === "production" && !env.ISSUER_ED25519_PRIVATE_KEY) {
  console.error("ISSUER_ED25519_PRIVATE_KEY is required in production");
  process.exit(1);
}

if (env.NODE_ENV === "production") {
  const originProblems = productionOriginProblems(env.CORS_ORIGIN, env.FRONTEND_URL);
  if (originProblems.length > 0) {
    console.error("Production web origins are not safe:", originProblems.join("; "));
    process.exit(1);
  }
}
