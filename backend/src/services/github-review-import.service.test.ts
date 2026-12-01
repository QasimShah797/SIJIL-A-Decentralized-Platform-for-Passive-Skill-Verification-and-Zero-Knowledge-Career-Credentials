import assert from "node:assert/strict";
import { test } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { importGitHubReviewsForEvidence } from "./github-review-import.service";
import { supabaseService } from "./supabase.service";

const learner = "learner";
const skillId = "declared-competency";
const repoId = 42;
const fullName = "learner/project";
const reference = `github:issue-comment:${fullName}#7:99`;

for (const actualRepoId of [repoId, 43]) {
  test(`reconciles a written-only historical GitHub review only for the exact repository (${actualRepoId})`, async (t) => {
    const updates: { entry: Record<string, unknown>; filters: Record<string, unknown> }[] = [];
    const records: Record<string, Record<string, unknown>[]> = {
      github_repos: [{ user_id: learner, repo_id: repoId, full_name: fullName, linked_skill_id: skillId }],
      declared_skills: [{ user_id: learner, id: skillId, name: "TypeScript" }],
      peer_reviews: [{
        id: "historical-review", learner_user_id: learner, skill_id: null,
        project_id: "gh-42", external_reference: reference, review_source: "github",
        status: "pending", context_status: "Context Verified",
      }],
    };
    const from = (table: string) => {
      const filters: Record<string, unknown> = {};
      const rows = () => (records[table] ?? []).filter((row) =>
        Object.entries(filters).every(([key, value]) => row[key] === value),
      );
      const query = {
        select: () => query,
        eq: (key: string, value: unknown) => { filters[key] = value; return query; },
        maybeSingle: async () => ({ data: rows()[0] ?? null }),
        upsert: async () => ({ error: null }),
        update: (entry: Record<string, unknown>) => { updates.push({ entry, filters }); return query; },
        then: (resolve: (result: unknown) => void) => resolve({ data: rows(), error: null }),
      };
      return query;
    };
    t.mock.getter(supabaseService, "client", () => ({ from }) as unknown as SupabaseClient);
    t.mock.method(globalThis, "fetch", async (input: string) => {
      const { pathname } = new URL(input);
      const responses: Record<string, unknown> = {
        [`/repos/${fullName}/contributors`]: [{ login: "collaborator" }],
        "/users/collaborator": {},
        [`/repos/${fullName}/pulls`]: [],
        [`/repos/${fullName}/pulls/7`]: {
          number: 7, user: { login: learner }, base: { repo: { id: actualRepoId } },
        },
        [`/repos/${fullName}/pulls/7/reviews`]: [],
        [`/repos/${fullName}/pulls/7/comments`]: [],
        [`/repos/${fullName}/issues/7/comments`]: [{
          id: 99, user: { login: "collaborator" }, body: "The type checks cover invalid inputs.",
          created_at: "2026-10-01T12:00:00Z",
        }],
      };
      assert.ok(pathname in responses, pathname);
      return Response.json(responses[pathname]);
    });

    const updated = await importGitHubReviewsForEvidence(learner, {
      user_id: learner, evidence_record_id: null, source: "GitHub",
      repository_name: "Project", repository_url: `https://github.com/${fullName}`,
      repo_full_name: null, github_repo_id: repoId, metadata: null,
    }, { token: "fixture-token", username: learner });

    if (actualRepoId !== repoId) {
      assert.equal(updated, 0);
      assert.deepEqual(updates, []);
      return;
    }
    assert.equal(updated, 1);
    assert.deepEqual(updates[0].filters, {
      id: "historical-review", learner_user_id: learner, project_id: "gh-42", status: "pending",
    });
    const review = updates[0].entry;
    assert.deepEqual([review.skill_id, review.status, review.context_verified, review.rating], [
      skillId, "completed", true, null,
    ]);
  });
}
