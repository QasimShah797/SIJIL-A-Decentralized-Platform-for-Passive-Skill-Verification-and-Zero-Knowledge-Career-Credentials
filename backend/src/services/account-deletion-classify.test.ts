import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyAccountDeletionFailure } from "./account-deletion.service";

test("classifies missing RPC as setup failure", () => {
  const result = classifyAccountDeletionFailure({ code: "PGRST202", message: "Could not find the function" });
  assert.equal(result.stage, "setup");
  assert.match(result.clientMessage, /administrator finishes setup/i);
});

test("classifies foreign-key violations without exposing table names", () => {
  const result = classifyAccountDeletionFailure({
    code: "23503",
    message: 'update or delete on table "users" violates foreign key constraint "declared_skills_user_id_fkey" on table "declared_skills"',
    details: 'Key (id)=(aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee) is still referenced from table "declared_skills".',
  });
  assert.equal(result.stage, "foreign_key");
  assert.equal(result.status, 503);
  assert.doesNotMatch(result.clientMessage, /declared_skills|aaaaaaaa|constraint/i);
  assert.match(result.clientMessage, /related records are still linked/i);
});

test("classifies leftover storage ownership safely", () => {
  const result = classifyAccountDeletionFailure({
    message: "Account still owns stored files",
  });
  assert.equal(result.stage, "storage");
  assert.match(result.clientMessage, /files could not be removed/i);
});
