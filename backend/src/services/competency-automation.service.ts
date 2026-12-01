/** Evaluate policies for repositories linked to a declared competency. */
import { supabaseService } from "./supabase.service";
import { evaluateGitHubPolicy, githubEvidenceRef } from "./github-zkp-automation.service";
import type { ZkpPolicyStore } from "./zkp-policy-store";
import { GITHUB_POLICY_VERSION, GITHUB_ZKP_TYPE } from "./zkp-policy";

const REPO = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;

type Row = Record<string, unknown>;

export interface CompetencyAutomationDeps {
  linkedRepositories: (userId: string, skillId?: string) => Promise<Array<{ userId: string; repo: string }>>;
  evaluateGitHub: (userId: string, repo: string) => Promise<unknown>;
}

function repoName(row: Row): string | null {
  const full = typeof row.full_name === "string" ? row.full_name.trim() : "";
  return REPO.test(full) ? full : null;
}

export async function linkedRepositories(userId: string, skillId?: string): Promise<Array<{ userId: string; repo: string }>> {
  const db = supabaseService.client;
  let direct = db.from("github_repos").select("id, user_id, full_name, linked_skill_id").not("linked_skill_id", "is", null);
  if (userId) direct = direct.eq("user_id", userId);
  if (skillId) direct = direct.eq("linked_skill_id", skillId);
  let links = db.from("github_repo_skill_links").select("github_repo_id, skill_id, user_id");
  if (userId) links = links.eq("user_id", userId);
  if (skillId) links = links.eq("skill_id", skillId);

  const [{ data: directRows }, { data: linkRows }] = await Promise.all([direct, links]);
  const found = new Map<string, { userId: string; repo: string }>();
  for (const row of (directRows ?? []) as Row[]) {
    const repo = repoName(row);
    if (repo && typeof row.user_id === "string") found.set(`${row.user_id}:${repo.toLowerCase()}`, { userId: row.user_id, repo });
  }
  const repoIds = ((linkRows ?? []) as Row[])
    .map((row) => row.github_repo_id)
    .filter((id): id is string => typeof id === "string");
  if (repoIds.length > 0) {
    let linkedQuery = db.from("github_repos").select("id, user_id, full_name").in("id", repoIds);
    if (userId) linkedQuery = linkedQuery.eq("user_id", userId);
    const { data: linkedRepos } = await linkedQuery;
    for (const row of (linkedRepos ?? []) as Row[]) {
      const repo = repoName(row);
      if (repo && typeof row.user_id === "string") found.set(`${row.user_id}:${repo.toLowerCase()}`, { userId: row.user_id, repo });
    }
  }
  return [...found.values()];
}

export const defaultCompetencyAutomationDeps: CompetencyAutomationDeps = {
  linkedRepositories,
  evaluateGitHub: (userId, repo) => evaluateGitHubPolicy(userId, repo, undefined, { issueDisclosure: false }),
};

/** Runs for one learner competency; every step is idempotent and failures are recorded, not thrown. */
export async function runCompetencyAutomation(
  userId: string,
  skillId: string,
  deps: CompetencyAutomationDeps = defaultCompetencyAutomationDeps,
): Promise<{ evaluated: number }> {
  let evaluated = 0;
  try {
    for (const { repo } of await deps.linkedRepositories(userId, skillId)) {
      try {
        await deps.evaluateGitHub(userId, repo);
        evaluated += 1;
      } catch {
        // Errors are persisted on the policy row and retried by the worker.
      }
    }
  } catch {
    // Missing GitHub tables or connection: nothing to evaluate yet.
  }
  return { evaluated };
}

export function triggerCompetencyAutomation(userId: string, skillId: string): void {
  void runCompetencyAutomation(userId, skillId).catch(() => undefined);
}

/** Worker step: evaluate linked repositories that have no policy outcome yet. */
export async function scanLinkedGitHubRepositories(
  store: ZkpPolicyStore,
  limit: number,
  deps: CompetencyAutomationDeps = defaultCompetencyAutomationDeps,
): Promise<number> {
  let processed = 0;
  try {
    for (const { userId, repo } of await deps.linkedRepositories("")) {
      if (processed >= limit) break;
      const existing = await store.getByEvidence(userId, GITHUB_ZKP_TYPE, GITHUB_POLICY_VERSION, githubEvidenceRef(repo));
      if (existing) continue;
      try {
        await deps.evaluateGitHub(userId, repo);
      } catch {
        // Persisted as ERROR and retried with backoff.
      }
      processed += 1;
    }
  } catch {
    return processed;
  }
  return processed;
}
