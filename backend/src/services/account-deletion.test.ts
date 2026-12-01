import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import express from "express";

const IDS = {
  learner: "00000000-0000-4000-8000-000000000001",
  recruiter: "00000000-0000-4000-8000-000000000002",
  admin: "00000000-0000-4000-8000-0000000000a1",
  passwordLearner: "00000000-0000-4000-8000-000000000011",
  oauthLearner: "00000000-0000-4000-8000-000000000012",
  missingSchema: "00000000-0000-4000-8000-0000000000f1",
  fkBlocked: "00000000-0000-4000-8000-0000000000f2",
  alreadyDeleted: "00000000-0000-4000-8000-0000000000f3",
} as const;

test("only an authenticated learner or recruiter can delete their own account", async () => {
  process.env.SUPABASE_URL = "https://account-deletion.example.test";
  process.env.SUPABASE_ANON_KEY = "fixture-anon-key";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "fixture-service-key";
  const originalFetch = globalThis.fetch;
  const calls: { path: string; user: string }[] = [];
  const passwordAttempts: string[] = [];
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    assert.equal(url.origin, "https://account-deletion.example.test");
    switch (url.pathname) {
      case "/auth/v1/user": {
        const id = request.headers.get("authorization")?.slice(7);
        if (!id || id === "invalid") return Response.json({ message: "Invalid token" }, { status: 401 });
        if (id === IDS.passwordLearner) {
          return Response.json({
            id,
            email: "password-learner@example.test",
            identities: [{ provider: "email", id: "email-1" }],
          });
        }
        if (id === IDS.oauthLearner) {
          return Response.json({
            id,
            email: "oauth-learner@example.test",
            identities: [{ provider: "google", id: "google-1" }],
          });
        }
        return Response.json({ id });
      }
      case "/auth/v1/token": {
        assert.equal(url.searchParams.get("grant_type"), "password");
        const contentType = request.headers.get("content-type") ?? "";
        let password = "";
        if (contentType.includes("application/json")) {
          const json = await request.json() as { password?: string };
          password = json.password ?? "";
        } else {
          const params = new URLSearchParams(await request.text());
          password = params.get("password") ?? "";
        }
        passwordAttempts.push(password);
        if (password === "correct-password") {
          return Response.json({
            access_token: "verified",
            token_type: "bearer",
            user: { id: IDS.passwordLearner },
          });
        }
        return Response.json({ error: "invalid_grant", error_description: "Invalid login" }, { status: 400 });
      }
      case "/rest/v1/user_roles": {
        const userId = url.searchParams.get("user_id")?.replace(/^eq\./, "") ?? "";
        const role = userId.includes("0000000000a1")
          ? "admin"
          : userId.includes("000000000002")
            ? "recruiter"
            : "learner";
        return Response.json([{ role }]);
      }
      case "/rest/v1/github_connections":
        return Response.json(null, { status: 200, headers: { "content-range": "*/0" } });
      case "/rest/v1/rpc/account_deletion_objects":
      case "/rest/v1/rpc/delete_own_sijil_account": {
        const payload = await request.json();
        assert.deepEqual(Object.keys(payload), ["p_user"]);
        calls.push({ path: url.pathname.split("/").at(-1)!, user: payload.p_user });
        if (payload.p_user === IDS.missingSchema) {
          return Response.json({ code: "PGRST202", message: "Function missing" }, { status: 404 });
        }
        if (
          url.pathname.endsWith("delete_own_sijil_account")
          && payload.p_user === IDS.fkBlocked
        ) {
          return Response.json({
            code: "23503",
            message: 'update or delete on table "users" violates foreign key constraint "declared_skills_user_id_fkey"',
            details: 'Key is still referenced from table "declared_skills".',
          }, { status: 409 });
        }
        if (
          url.pathname.endsWith("delete_own_sijil_account")
          && payload.p_user === IDS.alreadyDeleted
        ) {
          return Response.json({
            code: "PGRST301",
            message: "JWT claims conflict after prior deletion",
          }, { status: 409 });
        }
        return Response.json(url.pathname.endsWith("objects") ? [] : true);
      }
      case `/auth/v1/admin/users/${IDS.fkBlocked}`:
        return Response.json({
          id: IDS.fkBlocked,
          email: "fk-blocked@example.test",
        });
      case `/auth/v1/admin/users/${IDS.alreadyDeleted}`:
      case `/auth/v1/admin/users/${IDS.learner}`:
      case `/auth/v1/admin/users/${IDS.recruiter}`:
      case `/auth/v1/admin/users/${IDS.passwordLearner}`:
      case `/auth/v1/admin/users/${IDS.oauthLearner}`:
        return Response.json({ message: "User not found" }, { status: 404 });
      default: throw new Error("Unexpected request: " + url.pathname);
    }
  };

  try {
    const { default: router } = await import("../routes/auth.routes");
    const { errorMiddleware } = await import("../middleware/error.middleware");
    const app = express().use(express.json()).use(router).use(errorMiddleware);
    const server = app.listen(0, "127.0.0.1");
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("listening", resolve);
        server.once("error", reject);
      });
      const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
      const remove = (body: object, user?: string, suffix = "") => originalFetch(base + "/account-deletion" + suffix, {
        method: "POST",
        headers: { "content-type": "application/json", ...(user ? { authorization: "Bearer " + user } : {}) },
        body: JSON.stringify(body),
      });
      assert.equal((await remove({ confirmation: "DELETE" })).status, 401);
      assert.equal((await remove({ confirmation: "DELETE" }, "invalid")).status, 401);
      assert.equal((await remove({ confirmation: "DELETE", userId: "other-user" }, IDS.learner)).status, 400);
      assert.equal((await remove({ confirmation: "DELETE " }, IDS.learner)).status, 400);
      assert.equal((await remove({ confirmation: "DELETE" }, IDS.admin)).status, 403);
      assert.equal((await remove({}, IDS.learner, "/code")).status, 404);
      assert.deepEqual(calls, []);

      // Email/password accounts must re-enter password.
      assert.equal((await remove({ confirmation: "DELETE" }, IDS.passwordLearner)).status, 400);
      assert.equal(
        (await remove({ confirmation: "DELETE", password: "wrong-password" }, IDS.passwordLearner)).status,
        401,
      );
      assert.equal(
        (await remove({ confirmation: "DELETE", password: "correct-password" }, IDS.passwordLearner)).status,
        200,
      );
      assert.ok(passwordAttempts.includes("correct-password"));
      assert.ok(!passwordAttempts.some((value) => value === "correct-password" && value.includes(" ")));

      // OAuth accounts delete with DELETE confirmation only.
      assert.equal((await remove({ confirmation: "DELETE" }, IDS.oauthLearner)).status, 200);

      for (const user of [IDS.learner, IDS.recruiter]) {
        assert.equal((await remove({ confirmation: "DELETE" }, user)).status, 200);
        assert.deepEqual(calls.slice(-2), [
          { path: "account_deletion_objects", user },
          { path: "delete_own_sijil_account", user },
        ]);
      }
      const { deleteAuthenticatedAccount } = await import("./account-deletion.service");
      const count = calls.length;
      await assert.rejects(
        deleteAuthenticatedAccount({ id: IDS.missingSchema, roles: ["learner"] } as never),
        /until an administrator finishes setup/,
      );
      assert.deepEqual(calls.slice(count), [
        { path: "account_deletion_objects", user: IDS.missingSchema },
      ]);

      await assert.rejects(
        deleteAuthenticatedAccount({ id: IDS.fkBlocked, roles: ["learner"] } as never),
        /related records are still linked/i,
      );

      // Prior successful deletion: RPC may error, but Auth absence means recovery succeeds.
      await deleteAuthenticatedAccount({ id: IDS.alreadyDeleted, roles: ["learner"] } as never);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});
