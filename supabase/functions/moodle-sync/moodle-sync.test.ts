import assert from "node:assert/strict";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.95.0";
import { isMoodleGradeRestricted, readMoodleAssignmentGrade } from "../_shared/moodle-assignment-grade.ts";
import {
  isAccessControlError,
  MOODLE_GRADE_REPORT_OPTIONAL_WARNING,
} from "./moodle-sync-core.ts";

const site = "https://sijil-lms.duckdns.org";
const email = "learner@example.test";
const userId = "learner-fixture";
const title = "Java Programming Assignment: Smart ATM Banking System";
const retainedGrade = { assignment: 2, userid: 7, grade: "95.00000", timemodified: 1795532570 };

Deno.test("grade parser accepts Moodle numbers, fractions and zero and rejects invalid or restricted marks", () => {
  for (const grade of [95, "95.00000", "95.00", "95.00 / 100.00"]) {
    assert.deepEqual(readMoodleAssignmentGrade({ grade, max: 100 }), { grade: 95, gradeMax: 100 });
    // Real Moodle mod_assign_get_submission_status returns feedback.grade as a scalar string/number.
    assert.deepEqual(readMoodleAssignmentGrade(grade), {
      grade: 95,
      gradeMax: typeof grade === "string" && grade.includes("/") ? 100 : null,
    });
  }
  for (const grade of [0, "0"]) {
    assert.equal(readMoodleAssignmentGrade({ grade }).grade, 0);
    assert.equal(readMoodleAssignmentGrade(grade).grade, 0);
  }
  for (const grade of [null, "", " ", "invalid", -1, "-1", NaN, Infinity, false]) {
    assert.equal(readMoodleAssignmentGrade({ grade }).grade, null);
    assert.equal(readMoodleAssignmentGrade(grade).grade, null);
  }
  assert.deepEqual(readMoodleAssignmentGrade({ gradefordisplay: "<span>95.00&nbsp;/&nbsp;100.00</span>" }),
    { grade: 95, gradeMax: 100 });
  assert.deepEqual(readMoodleAssignmentGrade({
    grade: "95.00000",
    gradefordisplay: "<div class=\"grade\">95.00 / 100.00</div>",
  }), { grade: 95, gradeMax: 100 });
  for (const restriction of [{ gradeishidden: 1 }, { grade_released: false }, { workflowstate: "readyforrelease" }]) {
    assert.equal(readMoodleAssignmentGrade({ ...retainedGrade, ...restriction }).grade, null);
  }
  assert.equal(isMoodleGradeRestricted("95.00000"), false);
  assert.equal(isMoodleGradeRestricted(95), false);
});

Deno.test("Moodle 'Cannot view grades' and nopermission are treated as access-control errors", () => {
  assert.equal(isAccessControlError("Cannot view grades.", "nopermission"), true);
  assert.equal(
    isAccessControlError(
      "Sorry, but you do not currently have permissions to do that (View grades).",
      "nopermission",
    ),
    true,
  );
  assert.equal(isAccessControlError("Access control exception", "accessexception"), true);
  assert.equal(isAccessControlError("simulated Moodle failure", "temporarilyunavailable"), false);
});

type Row = Record<string, unknown>;

Deno.test("Moodle sync updates the retained ATM grade in place, keeps links, and commits the timestamp last", async () => {
  Deno.env.set("MOODLE_BASE_URL", site);
  Deno.env.set("MOODLE_TOKEN", "offline-test-token");

  let submissionGrade: Row | string | number | null = retainedGrade;
  let directGrade: Row | null = null;
  let reportItem: Row | null = null;
  let failTable: string | null = null;
  let denyGradeAccess = false;
  let denyGradeReportOnly = false;
  let failMoodle = false;
  let cannotViewGrades = false;
  const writes: string[] = [];
  const tables: Record<string, Row[]> = {
    moodle_assignments: [{ id: "assignment-original", user_id: userId, moodle_assignment_id: 2,
      moodle_course_id: 2, grade: null, feedback: "Original feedback", moodle_site_url: site }],
    moodle_feedback: [{ id: "feedback-original", user_id: userId, moodle_assignment_id: 2,
      feedback_text: "Original feedback" }],
    lms_connections: [{ user_id: userId, last_synced_at: "2026-11-24T15:04:28.384Z" }],
    lms_evidence: [{ id: "lms-original", user_id: userId, evidence_hash: "moodle:learner-fixture:2:2",
      linked_skill_id: "original-skill", grade: null }],
    imported_lms_evidence: [{ id: "import-original", user_id: userId, moodle_assignment_id: 2,
      feedback_preview: "Original feedback", grade: null }],
    declared_skills: [{ id: "skill-java", user_id: userId, name: "Java" }],
    evidence_records: [{ id: "evidence-original", user_id: userId, source: "LMS",
      external_id: "moodle_assignment_2", mapped_skill_id: "original-skill",
      status: "pending", metadata: { history_marker: "keep" } }],
  };

  const json = (value: unknown, status = 200) => Response.json(value, { status });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.origin === site) {
      const params = new URLSearchParams(await request.text());
      const method = params.get("wsfunction");
      if (failMoodle && method === "gradereport_user_get_grade_items") {
        return json({ exception: "test", errorcode: "temporarilyunavailable", message: "simulated Moodle failure" }, 503);
      }
      if (cannotViewGrades && method === "gradereport_user_get_grade_items") {
        return json({
          exception: "required_capability_exception",
          errorcode: "nopermission",
          message: "Cannot view grades.",
        });
      }
      if (denyGradeReportOnly && method === "gradereport_user_get_grade_items") {
        return json({ exception: "test", errorcode: "accessexception", message: "Access denied" });
      }
      if (denyGradeAccess && ["gradereport_user_get_grade_items", "mod_assign_get_grades"].includes(method ?? "")) {
        return json({ exception: "test", errorcode: "accessexception", message: "Access denied" });
      }
      switch (method) {
        case "core_webservice_get_site_info": return json({ siteurl: site, userid: 99 });
        case "core_user_get_users": return json({ users: [{ id: 7, email }] });
        case "core_enrol_get_users_courses": return json([{ id: 2, fullname: "Java" }]);
        case "core_course_get_contents": return json([]);
        case "core_completion_get_course_completion_status": return json({ completionstatus: {} });
        case "core_competency_read_competencies_in_course": return json([]);
        case "mod_assign_get_assignments":
          return json({ courses: [{ id: 2, assignments: [{ id: 2, course: 2, cmid: 3, name: title, grade: 100 }] }] });
        case "gradereport_user_get_grade_items":
          assert.equal(params.get("userid"), "7");
          return json({ usergrades: [{ userid: 99, gradeitems: [{ itemmodule: "assign", iteminstance: 2, grade: 1 }] },
            { userid: 7, gradeitems: [
              ...(reportItem ? [{ itemmodule: "assign", iteminstance: 2, itemname: title, ...reportItem }] : []),
              { id: 11, itemmodule: "quiz", itemname: "Quiz", gradeformatted: "0 / 100" },
            ] }] });
        case "mod_assign_get_submission_status":
          assert.equal(params.get("userid"), "7");
          assert.equal(params.get("assignid"), "2");
          // Mirror production Moodle: feedback.grade is usually a string; keep object
          // support for nested grade rows used by older fixtures.
          if (!submissionGrade) return json({ lastattempt: {}, feedback: {} });
          if (typeof submissionGrade === "string" || typeof submissionGrade === "number") {
            return json({
              lastattempt: { status: "submitted", gradingstatus: "graded" },
              feedback: {
                grade: submissionGrade,
                gradefordisplay: `${Number(submissionGrade)} / 100`,
                gradeddate: 1795532570,
              },
            });
          }
          return json({ lastattempt: {}, feedback: { grade: submissionGrade } });
        case "mod_assign_get_grades":
          return json({ assignments: [{ assignmentid: 2, grades: directGrade ? [{ userid: 7, ...directGrade }] : [] }] });
        default: throw new Error(`Unexpected Moodle method: ${params.get("wsfunction")}`);
      }
    }

    assert.equal(url.origin, "https://supabase.example.test");
    const table = url.pathname.split("/").at(-1)!;
    const rows = tables[table] ??= [];
    const filters = [...url.searchParams].filter(([, value]) => value.startsWith("eq.") || value === "is.null");
    const matches = (row: Row) => filters.every(([key, value]) =>
      value === "is.null" ? row[key] == null : String(row[key]) === value.slice(3)
    );
    const result = (items: Row[]) => json(request.headers.get("accept")?.includes("vnd.pgrst.object") ? items[0] : items);
    if (request.method === "GET") return result(rows.filter(matches));
    assert.notEqual(request.method, "DELETE", `Unexpected deletion of ${table}`);
    writes.push(table);
    if (failTable === table) return json({ code: "XX001", message: "simulated database failure" }, 500);
    const payload = await request.json() as Row;
    if (request.method === "PATCH") {
      const selected = rows.filter(matches);
      selected.forEach((row) => Object.assign(row, payload));
      return result(selected);
    }
    assert.equal(request.method, "POST");
    const conflict = url.searchParams.get("on_conflict")?.split(",") ?? [];
    const existing = conflict.length ? rows.find((row) => conflict.every((key) => row[key] === payload[key])) : undefined;
    if (existing) {
      if (!request.headers.get("prefer")?.includes("ignore-duplicates")) Object.assign(existing, payload);
      return result([existing]);
    }
    if (table === "evidence_records") {
      assert.ok(!rows.some((row) => row.user_id === payload.user_id && row.external_id === payload.external_id));
    }
    const added = { id: `${table}-${rows.length + 1}`, ...payload };
    rows.push(added);
    return result([added]);
  };

  try {
    const { syncLearnerMoodleActivities } = await import("./moodle-sync-core.ts");
    const admin = createClient("https://supabase.example.test", "offline-db-key", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: globalThis.fetch },
    });
    const run = () => syncLearnerMoodleActivities(admin, userId, email, null);
    const assignment = () => tables.moodle_assignments[0];
    assert.equal((await run()).success, true);
    assert.equal(assignment().grade, 95);
    assert.equal(assignment().grade_max, 100);
    assert.equal(assignment().grade_formatted, "95 / 100");
    assert.equal(assignment().submission_status, "Graded");
    assert.notEqual(assignment().graded_at, null);
    assert.equal(tables.moodle_grades[0].grade, 0);
    assert.equal(writes.at(-1), "lms_connections");

    await run();
    for (const table of ["moodle_assignments", "moodle_feedback", "lms_evidence", "imported_lms_evidence", "evidence_records"]) {
      assert.equal(tables[table].length, 1, `duplicate ${table}`);
    }
    assert.equal(assignment().id, "assignment-original");
    assert.equal(assignment().feedback, "Original feedback");
    assert.equal(tables.moodle_feedback[0].id, "feedback-original");
    assert.equal(tables.lms_evidence[0].linked_skill_id, "original-skill");
    assert.equal(tables.evidence_records[0].mapped_skill_id, "original-skill");
    assert.equal((tables.evidence_records[0].metadata as Row).history_marker, "keep");

    // Production Moodle shape: scalar feedback.grade string + gradefordisplay.
    submissionGrade = "85.50000";
    await run();
    assert.equal(assignment().grade, 85.5);
    assert.equal(assignment().grade_formatted, "85.5 / 100");

    submissionGrade = null;
    directGrade = { grade: "0" };
    await run();
    assert.equal(assignment().grade, 0);
    assert.equal(assignment().grade_formatted, "0 / 100");
    directGrade = null;
    reportItem = { gradeformatted: "95.00 / 100.00" };
    await run();
    assert.equal(assignment().grade, 95);

    submissionGrade = retainedGrade;
    reportItem = { gradehidden: 1, grade: "95" };
    await run();
    assert.equal(assignment().grade, null);
    assert.equal(assignment().grade_released, false);
    assert.equal(assignment().submission_status, "Grade not released");
    assert.ok(!JSON.stringify(assignment().raw).includes("95.00000"));

    submissionGrade = null;
    reportItem = null;
    await run();
    assert.equal(assignment().grade, null);
    assert.notEqual(assignment().submission_status, "Grade not released");

    // Optional gradebook denial must not wipe released assignment grades.
    submissionGrade = "95.00000";
    denyGradeReportOnly = true;
    const deniedReport = await run();
    assert.equal(deniedReport.success, true);
    assert.equal(assignment().grade, 95);
    assert.equal(assignment().submission_status, "Graded");
    assert.ok(deniedReport.warnings?.includes(MOODLE_GRADE_REPORT_OPTIONAL_WARNING));
    denyGradeReportOnly = false;

    // Production Moodle phrasing that previously aborted the entire sync.
    cannotViewGrades = true;
    const cannotView = await run();
    assert.equal(cannotView.success, true);
    assert.equal(assignment().grade, 95);
    assert.equal(assignment().grade_formatted, "95 / 100");
    assert.notEqual(assignment().submission_status, "Grade access denied");
    assert.ok(cannotView.warnings?.includes(MOODLE_GRADE_REPORT_OPTIONAL_WARNING));
    cannotViewGrades = false;

    // Assignment grade APIs denied and no submission grade → access denied status.
    submissionGrade = null;
    denyGradeAccess = true;
    await run();
    assert.equal(assignment().submission_status, "Grade access denied");
    assert.equal(assignment().grade, null);
    denyGradeAccess = false;

    // Grade report outage is optional: sync still commits and keeps assign grades.
    submissionGrade = "88.00000";
    const beforeOptionalFail = tables.lms_connections[0].last_synced_at;
    failMoodle = true;
    const partial = await run();
    assert.equal(partial.success, true);
    assert.equal(assignment().grade, 88);
    assert.notEqual(tables.lms_connections[0].last_synced_at, beforeOptionalFail);
    assert.ok(partial.warnings?.includes(MOODLE_GRADE_REPORT_OPTIONAL_WARNING));
    failMoodle = false;

    const lastSuccess = tables.lms_connections[0].last_synced_at;
    failTable = "imported_lms_evidence";
    await assert.rejects(run, /simulated database failure/);
    assert.equal(tables.lms_connections[0].last_synced_at, lastSuccess);
    assert.equal(assignment().id, "assignment-original");
    assert.equal(tables.moodle_feedback[0].feedback_text, "Original feedback");
    assert.equal(tables.evidence_records[0].id, "evidence-original");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
