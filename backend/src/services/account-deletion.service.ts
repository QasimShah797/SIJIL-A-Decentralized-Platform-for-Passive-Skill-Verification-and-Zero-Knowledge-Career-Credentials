import type { User } from "@supabase/supabase-js";
import { env } from "../config/env";
import { getServiceSupabase } from "../config/supabase";
import { AppError } from "../utils/AppError";

type Account = User & { id: string; roles?: string[]; email?: string | null };

export type AccountDeletionInput = {
  confirmation: "DELETE";
  /** Required when the account has an email/password identity. Never logged. */
  password?: string;
};

type RpcFailure = {
  code?: string;
  message?: string;
  details?: string;
  hint?: string;
};

function hasEmailPasswordIdentity(account: Account): boolean {
  const identities = account.identities ?? [];
  if (identities.some((identity) => identity.provider === "email")) return true;
  // Older sessions may omit identities; treat email-only accounts as password-backed.
  return Boolean(account.email) && identities.length === 0;
}

async function verifyPasswordForDeletion(account: Account, password: string | undefined): Promise<void> {
  if (!hasEmailPasswordIdentity(account)) return;
  if (!account.email) {
    throw new AppError("Password verification is required to delete this account.", 400);
  }
  if (!password || !password.trim()) {
    throw new AppError("Enter your current password to permanently delete your account.", 400);
  }

  // Direct GoTrue call avoids creating a persisted session on the anon client.
  const response = await fetch(`${env.SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: {
      apikey: env.SUPABASE_ANON_KEY,
      Authorization: `Bearer ${env.SUPABASE_ANON_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ email: account.email, password }),
  });
  if (!response.ok) {
    throw new AppError("Password verification failed. Check your password and try again.", 401);
  }
}

/** Best-effort GitHub token revocation — never fails the overall deletion. */
async function revokeGitHubAccessToken(userId: string): Promise<void> {
  const clientId = env.GITHUB_OAUTH_CLIENT_ID;
  const clientSecret = env.GITHUB_OAUTH_CLIENT_SECRET;
  if (!clientId || !clientSecret) return;

  const db = getServiceSupabase();
  const { data } = await db
    .from("github_connections")
    .select("access_token")
    .eq("user_id", userId)
    .maybeSingle();
  const token = typeof data?.access_token === "string" ? data.access_token.trim() : "";
  if (!token) return;

  try {
    const basic = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
    await fetch(`https://api.github.com/applications/${clientId}/token`, {
      method: "DELETE",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Basic ${basic}`,
        "Content-Type": "application/json",
        "User-Agent": "SIJIL-account-deletion",
      },
      body: JSON.stringify({ access_token: token }),
    });
  } catch {
    // External revoke is best-effort; SQL cleanup still removes the stored token.
  }
}

/** Classify PostgREST/Postgres failures without leaking schema/table names to clients. */
export function classifyAccountDeletionFailure(error: RpcFailure | null | undefined): {
  stage: "setup" | "storage" | "foreign_key" | "permission" | "transaction";
  clientMessage: string;
  status: number;
} {
  const code = String(error?.code ?? "");
  const blob = `${error?.message ?? ""} ${error?.details ?? ""} ${error?.hint ?? ""}`.toLowerCase();

  if (code === "PGRST202" || code === "42883") {
    return {
      stage: "setup",
      clientMessage: "Account deletion is unavailable until an administrator finishes setup.",
      status: 503,
    };
  }
  if (code === "23503" || blob.includes("foreign key") || blob.includes("violates foreign key")) {
    return {
      stage: "foreign_key",
      clientMessage:
        "Account deletion could not finish because related records are still linked. Try again shortly. If this continues, contact support.",
      status: 503,
    };
  }
  if (blob.includes("still owns stored files") || blob.includes("storage")) {
    return {
      stage: "storage",
      clientMessage: "Account files could not be removed. Try again.",
      status: 503,
    };
  }
  if (code === "42501" || blob.includes("permission denied")) {
    return {
      stage: "permission",
      clientMessage: "Account deletion is temporarily unavailable. Try again later.",
      status: 503,
    };
  }
  return {
    stage: "transaction",
    clientMessage: "Account deletion could not finish. Try again.",
    status: 503,
  };
}

function logDeletionFailure(
  event: string,
  accountId: string,
  error: RpcFailure | null | undefined,
  stage: string,
): void {
  console.error(event, {
    stage,
    code: error?.code ?? null,
    // Never log raw Postgres detail/hint (can include row contents); keep a short safe digest.
    messageDigest: String(error?.message ?? "")
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "[id]")
      .slice(0, 160),
    accountIdPrefix: accountId.slice(0, 8),
  });
}

export async function deleteAuthenticatedAccount(
  account: Account,
  input: AccountDeletionInput = { confirmation: "DELETE" },
): Promise<void> {
  if (!account.roles?.length || account.roles.some((role) => role !== "learner" && role !== "recruiter")) {
    throw new AppError("Account deletion is available to learner and recruiter accounts.", 403);
  }
  if (input.confirmation !== "DELETE") {
    throw new AppError("Confirmation text must be DELETE.", 400);
  }

  await verifyPasswordForDeletion(account, input.password);
  await revokeGitHubAccessToken(account.id);

  const db = getServiceSupabase();
  // Storage must be removed through the Storage API so the backing objects are erased.
  // Each batch is re-read, and the SQL transaction checks for files once more.
  let previousBatch = "";
  for (;;) {
    const { data: files, error: listError } = await db.rpc("account_deletion_objects", { p_user: account.id });
    if (listError) {
      const classified = classifyAccountDeletionFailure(listError);
      logDeletionFailure("Account deletion file-list failed", account.id, listError, classified.stage);
      throw new AppError(classified.clientMessage, classified.status);
    }
    if (!Array.isArray(files)) throw new AppError("Could not check account files. Try again.", 503);
    if (!files.length) break;
    const signature = JSON.stringify(files);
    if (signature === previousBatch) throw new AppError("Account files could not be removed. Try again.", 503);
    previousBatch = signature;
    const byBucket = new Map<string, string[]>();
    for (const file of files as { bucket_id: string; object_name: string }[]) {
      const paths = byBucket.get(file.bucket_id) ?? [];
      paths.push(file.object_name);
      byBucket.set(file.bucket_id, paths);
    }
    for (const [bucket, paths] of byBucket) {
      const { error: removeError } = await db.storage.from(bucket).remove(paths);
      if (removeError) {
        logDeletionFailure("Account deletion storage remove failed", account.id, removeError, "storage");
        throw new AppError("Account files could not be removed. Try again.", 503);
      }
    }
  }

  const { data: deleted, error: cleanupError } = await db.rpc("delete_own_sijil_account", {
    p_user: account.id,
  });
  if (cleanupError) {
    const classified = classifyAccountDeletionFailure(cleanupError);
    logDeletionFailure("Account deletion transaction failed", account.id, cleanupError, classified.stage);

    // Recoverable path: a prior successful attempt may have removed Auth already.
    // Only claim success when the auth user is confirmed absent.
    if (classified.stage !== "setup" && (await isAuthUserAbsent(db, account.id))) {
      return;
    }
    throw new AppError(classified.clientMessage, classified.status);
  }
  if (deleted !== true) throw new AppError("Account deletion is unavailable for this account.", 403);

  // Never report success while Auth still has the user.
  if (!(await isAuthUserAbsent(db, account.id))) {
    console.error("Account deletion reported success but auth user remains", {
      accountIdPrefix: account.id.slice(0, 8),
    });
    throw new AppError("Account deletion could not finish. Try again.", 503);
  }
}

async function isAuthUserAbsent(
  db: ReturnType<typeof getServiceSupabase>,
  userId: string,
): Promise<boolean> {
  const { data, error } = await db.auth.admin.getUserById(userId);
  if (data?.user) return false;
  const message = String(error?.message ?? "").toLowerCase();
  // supabase-js returns an error when the user id is unknown after deletion.
  if (!error || message.includes("not found") || message.includes("user not found")) {
    return true;
  }
  logDeletionFailure("Account deletion auth lookup failed", userId, error, "transaction");
  return false;
}
