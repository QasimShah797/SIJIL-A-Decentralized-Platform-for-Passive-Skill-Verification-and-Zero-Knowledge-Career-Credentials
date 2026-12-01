import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import express from "express";

test("only an authenticated learner or recruiter can delete their own account without an OTP", async () => {
  process.env.SUPABASE_URL = "https://account-deletion.example.test";
  process.env.SUPABASE_ANON_KEY = "fixture-anon-key";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "fixture-service-key";
  const originalFetch = globalThis.fetch;
  const calls: { path: string; user: string }[] = [];
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    assert.equal(url.origin, "https://account-deletion.example.test");
    switch (url.pathname) {
      case "/auth/v1/user": {
        const id = request.headers.get("authorization")?.slice(7);
        if (!id || id === "invalid") return Response.json({ message: "Invalid token" }, { status: 401 });
        return Response.json({ id });
      }
      case "/rest/v1/user_roles":
        return Response.json([{ role: url.searchParams.get("user_id")?.split("-").at(-1) }]);
      case "/rest/v1/rpc/account_deletion_objects":
      case "/rest/v1/rpc/delete_own_sijil_account": {
        const payload = await request.json();
        assert.deepEqual(Object.keys(payload), ["p_user"]);
        calls.push({ path: url.pathname.split("/").at(-1)!, user: payload.p_user });
        if (payload.p_user === "fixture-missing-schema") {
          return Response.json({ code: "PGRST202", message: "Function missing" }, { status: 404 });
        }
        return Response.json(url.pathname.endsWith("objects") ? [] : true);
      }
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
      assert.equal((await remove({ confirmation: "DELETE", userId: "other-user" }, "fixture-learner")).status, 400);
      assert.equal((await remove({ confirmation: "DELETE " }, "fixture-learner")).status, 400);
      assert.equal((await remove({ confirmation: "DELETE" }, "fixture-admin")).status, 403);
      assert.equal((await remove({}, "fixture-learner", "/code")).status, 404);
      assert.deepEqual(calls, []);
      for (const user of ["fixture-learner", "fixture-recruiter"]) {
        assert.equal((await remove({ confirmation: "DELETE" }, user)).status, 200);
        assert.deepEqual(calls.slice(-2), [
          { path: "account_deletion_objects", user },
          { path: "delete_own_sijil_account", user },
        ]);
      }
      const { deleteAuthenticatedAccount } = await import("./account-deletion.service");
      const count = calls.length;
      await assert.rejects(
        deleteAuthenticatedAccount({ id: "fixture-missing-schema", roles: ["learner"] }),
        /until an administrator finishes setup/,
      );
      assert.deepEqual(calls.slice(count), [
        { path: "account_deletion_objects", user: "fixture-missing-schema" },
      ]);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});
