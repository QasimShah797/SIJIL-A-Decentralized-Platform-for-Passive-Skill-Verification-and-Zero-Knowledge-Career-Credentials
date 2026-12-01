function parseGradeValue(value: unknown): { grade: number; gradeMax: number | null } | null {
  if (typeof value !== "number" && typeof value !== "string") return null;
  const text = String(value)
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/,/g, "")
    .trim();
  if (!text || text === "-" || text === "—" || /^not\s*graded$/i.test(text)) return null;
  const match = /^(-?\d+(?:\.\d+)?)\s*(?:\/\s*(-?\d+(?:\.\d+)?))?$/.exec(text);
  if (!match) return null;
  const grade = Number(match[1]);
  const gradeMax = match[2] ? Number(match[2]) : null;
  if (!Number.isFinite(grade) || grade < 0) return null;
  if (gradeMax !== null && (!Number.isFinite(gradeMax) || gradeMax < 0)) return null;
  return { grade, gradeMax };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export function isMoodleGradeRestricted(source: unknown): boolean {
  const record = asRecord(source);
  if (!record) return false;
  const marked = (value: unknown) => value === true || value === 1 || value === "1" || value === "true";
  const withheld = (value: unknown) => value === false || value === 0 || value === "0" || value === "false";
  const workflow = String(record.workflowstate ?? "").trim().toLowerCase();
  return [record.hidden, record.gradehidden, record.gradeishidden].some(marked)
    || [record.released, record.grade_released, record.gradereleased].some(withheld)
    || ["notmarked", "inmarking", "markingcompleted", "inreview", "readyforrelease"].includes(workflow);
}

/**
 * Moodle returns assignment feedback.grade as a plain string ("95.00000") and
 * gradefordisplay as HTML ("95.00 / 100.00"). Gradebook / get_grades rows use objects.
 * Accept string, number, or record shapes without inventing missing marks.
 */
export function readMoodleAssignmentGrade(source: unknown) {
  if (source == null) return { grade: null as number | null, gradeMax: null as number | null };

  if (typeof source === "number" || typeof source === "string") {
    const parsed = parseGradeValue(source);
    return { grade: parsed?.grade ?? null, gradeMax: parsed?.gradeMax ?? null };
  }

  const record = asRecord(source);
  if (!record) return { grade: null, gradeMax: null };
  if (isMoodleGradeRestricted(record)) return { grade: null, gradeMax: null };

  const nestedGrade = asRecord(record.grade);
  const raw = [
    record.value,
    record.graderaw,
    record.rawgrade,
    record.finalgrade,
    // Prefer nested numeric fields before treating record.grade as a display string.
    nestedGrade?.grade,
    nestedGrade?.graderaw,
    nestedGrade?.value,
    typeof record.grade === "number" || typeof record.grade === "string" ? record.grade : null,
  ].map(parseGradeValue).find((value) => value !== null);

  const display = [
    record.gradefordisplay,
    record.gradeformatted,
    record.gradeFormatted,
    record.gradeformattedraw,
    record.formatted,
    record.strgrade,
    nestedGrade?.gradefordisplay,
    nestedGrade?.gradeformatted,
  ].map(parseGradeValue).find((value) => value !== null);

  const max = [
    record.max,
    record.grademax,
    record.gradeMax,
    record.grademaxformatted,
    nestedGrade?.max,
    nestedGrade?.grademax,
  ].map(parseGradeValue).find((value) => value !== null);

  return {
    grade: raw?.grade ?? display?.grade ?? null,
    gradeMax: max?.grade ?? max?.gradeMax ?? raw?.gradeMax ?? display?.gradeMax ?? null,
  };
}
