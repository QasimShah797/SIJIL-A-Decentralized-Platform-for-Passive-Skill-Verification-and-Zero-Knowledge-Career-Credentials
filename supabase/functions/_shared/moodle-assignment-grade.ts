function parseGradeValue(value: unknown): { grade: number; gradeMax: number | null } | null {
  if (typeof value !== "number" && typeof value !== "string") return null;
  const text = String(value).replace(/<[^>]*>/g, "").replace(/&nbsp;|&#160;/gi, " ").trim();
  const match = /^(\d+(?:\.\d+)?)\s*(?:\/\s*(\d+(?:\.\d+)?))?$/.exec(text);
  if (!match) return null;
  const grade = Number(match[1]);
  const gradeMax = match[2] ? Number(match[2]) : null;
  return Number.isFinite(grade) && (gradeMax === null || Number.isFinite(gradeMax))
    ? { grade, gradeMax }
    : null;
}

export function isMoodleGradeRestricted(source: Record<string, unknown> | null | undefined): boolean {
  const marked = (value: unknown) => value === true || value === 1 || value === "1" || value === "true";
  const withheld = (value: unknown) => value === false || value === 0 || value === "0" || value === "false";
  const workflow = String(source?.workflowstate ?? "").trim().toLowerCase();
  return [source?.hidden, source?.gradehidden, source?.gradeishidden].some(marked)
    || [source?.released, source?.grade_released, source?.gradereleased].some(withheld)
    || ["notmarked", "inmarking", "markingcompleted", "inreview", "readyforrelease"].includes(workflow);
}

export function readMoodleAssignmentGrade(source: Record<string, unknown> | null | undefined) {
  const raw = [source?.value, source?.grade, source?.graderaw, source?.rawgrade, source?.finalgrade]
    .map(parseGradeValue).find((value) => value !== null);
  const display = [
    source?.gradefordisplay,
    source?.gradeformatted,
    source?.gradeFormatted,
    source?.gradeformattedraw,
    source?.formatted,
    source?.strgrade,
  ].map(parseGradeValue).find((value) => value !== null);
  const max = [source?.max, source?.grademax, source?.gradeMax, source?.grademaxformatted]
    .map(parseGradeValue).find((value) => value !== null);
  return {
    grade: isMoodleGradeRestricted(source) ? null : raw?.grade ?? display?.grade ?? null,
    gradeMax: max?.grade ?? raw?.gradeMax ?? display?.gradeMax ?? null,
  };
}
