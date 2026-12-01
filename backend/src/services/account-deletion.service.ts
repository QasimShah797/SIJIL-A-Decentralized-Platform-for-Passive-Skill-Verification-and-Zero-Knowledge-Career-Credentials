import { getServiceSupabase } from "../config/supabase";
import { AppError } from "../utils/AppError";

type Account = { id: string; roles?: string[] };

export async function deleteAuthenticatedAccount(account: Account): Promise<void> {
  if (!account.roles?.length || account.roles.some((role) => role !== "learner" && role !== "recruiter")) {
    throw new AppError("Account deletion is available to learner and recruiter accounts.", 403);
  }
  const db = getServiceSupabase();
  // Storage must be removed through the Storage API so the backing objects are erased.
  // Each batch is re-read, and the SQL transaction checks for files once more.
  let previousBatch = "";
  for (;;) {
    const { data: files, error: listError } = await db.rpc("account_deletion_objects", { p_user: account.id });
    if (listError?.code === "PGRST202") {
      console.error("Account deletion file-list function unavailable", { code: listError.code });
      throw new AppError("Account deletion is unavailable until an administrator finishes setup.", 503);
    }
    if (listError || !Array.isArray(files)) throw new AppError("Could not check account files. Try again.", 503);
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
      if (removeError) throw new AppError("Account files could not be removed. Try again.", 503);
    }
  }

  const { data: deleted, error: cleanupError } = await db.rpc("delete_own_sijil_account", {
    p_user: account.id,
  });
  if (cleanupError) {
    console.error("Account deletion transaction failed", { code: cleanupError.code });
    throw new AppError("Account deletion could not finish. Try again.", 503);
  }
  if (deleted !== true) throw new AppError("Account deletion is unavailable for this account.", 403);
}
