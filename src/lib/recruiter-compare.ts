/**
 * Competency-based recruiter comparison from disclosed shares only.
 * Never invents scores, grades, commit counts, or treats missing disclosure as zero.
 */
import {
  displayRecruiterSkillName,
  recruiterSkillCards,
  sharedEvidenceForSkill,
  type RecruiterSkillCard,
} from "@/components/recruiter/RecruiterSkillEvidence";
import { readPrivateResults } from "@/components/recruiter/SharedPrivateVerificationPanel";
import type { CandidateDetailView, SharedCredentialView } from "@/lib/shared-presentation";
import { skillsMatch } from "@/lib/recruiter-skills";
import type { SharedCompetencyVersion } from "@/services/api/recruiter-workspace.api";

export type CompareCellKind =
  | "value"
  | "not_disclosed"
  | "not_assessed"
  | "pending"
  | "unavailable"
  | "different"
  | "dash";

export type CompareCell = {
  kind: CompareCellKind;
  label: string;
  detail?: string;
  /** Stable key for pruning / sparse side-by-side alignment. */
  comparableKey?: string | null;
};

export type CompareRow = {
  id: string;
  label: string;
  cells: CompareCell[];
  detailOnly?: boolean;
};

export type CompareSection = {
  id: string;
  title: string;
  rows: CompareRow[];
};

export type CompareCandidateBundle = {
  id: string;
  name: string;
  avatarUrl?: string | null;
  detail: CandidateDetailView | null;
  versions: SharedCompetencyVersion[];
  versionsAvailable: boolean;
  loadError?: string | null;
};

const COMMON_COMPETENCIES = ["Java", "JavaScript", "TypeScript", "Python", "React"] as const;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asText(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function asNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() && !Number.isNaN(Number(value))) return Number(value);
  return null;
}

function formatDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const time = Date.parse(value);
  if (Number.isNaN(time)) return null;
  return new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" }).format(new Date(time));
}

function cell(
  kind: CompareCellKind,
  label: string,
  options?: { detail?: string; comparableKey?: string | null },
): CompareCell {
  return {
    kind,
    label,
    detail: options?.detail,
    comparableKey: options?.comparableKey === undefined ? label : options.comparableKey,
  };
}

function notDisclosed(detail = "Not included in this selective disclosure share."): CompareCell {
  return cell("not_disclosed", "Not Disclosed", { detail, comparableKey: "not_disclosed" });
}

function noSharedCredential(detail = "This candidate has not shared this competency credential."): CompareCell {
  return cell("not_disclosed", "No Shared Credential", { detail, comparableKey: "no_shared_credential" });
}

function notAssessed(detail?: string): CompareCell {
  return cell("not_assessed", "Not assessed", { detail, comparableKey: "not_assessed" });
}

function unavailable(detail?: string): CompareCell {
  return cell("unavailable", "Unavailable", { detail, comparableKey: "unavailable" });
}

function dash(): CompareCell {
  return cell("dash", "—", {
    detail: "No comparable shared information is available. This is not a zero or poor performance score.",
    comparableKey: "dash",
  });
}

function value(label: string, options?: { detail?: string; comparableKey?: string | null }): CompareCell {
  return cell("value", label, options);
}

function cellHasUsefulSignal(item: CompareCell): boolean {
  // Pending / unavailable verification noise is not useful for recruitment comparison.
  return item.kind === "value" || item.kind === "different";
}

function shortRepoName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return trimmed;
  const parts = trimmed.split("/").filter(Boolean);
  return parts[parts.length - 1] || trimmed;
}

/** Drop empty rows/sections and replace sparse undisclosed cells with a neutral dash. */
export function pruneUndisclosedRows(sections: CompareSection[]): CompareSection[] {
  return sections
    .map((section) => ({
      ...section,
      rows: section.rows.flatMap((row) => {
        if (!row.cells.some(cellHasUsefulSignal)) return [];
        return [{
          ...row,
          cells: row.cells.map((item) => (cellHasUsefulSignal(item) ? item : dash())),
        }];
      }),
    }))
    .filter((section) => section.rows.length > 0);
}

export function findSkillCard(
  credentials: SharedCredentialView[],
  skill: string,
): RecruiterSkillCard | null {
  const cards = recruiterSkillCards(credentials);
  return cards.find((card) => skillsMatch(card.name, skill)) ?? null;
}

export function disclosedCompetencyNames(credentials: SharedCredentialView[]): string[] {
  const names = recruiterSkillCards(credentials).map((card) => card.name.trim()).filter(Boolean);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const name of names) {
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out.sort((a, b) => a.localeCompare(b));
}

/** Competencies disclosed by at least one selected candidate (no invented skills). */
export function sharedCompetenciesForCompare(bundles: CompareCandidateBundle[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const bundle of bundles) {
    if (!bundle.detail) continue;
    for (const name of disclosedCompetencyNames(bundle.detail.sharedCredentials)) {
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(name);
    }
  }
  return out.sort((a, b) => a.localeCompare(b));
}

export function suggestCompareCompetencies(
  bundles: CompareCandidateBundle[],
  jobSkills: string[] = [],
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(trimmed);
  };
  for (const skill of jobSkills) push(skill);
  for (const name of sharedCompetenciesForCompare(bundles)) push(name);
  return out;
}

function skillSectionKey(skill: string): string {
  return skill.trim().toLowerCase().replace(/[^a-z0-9+#]+/g, "-") || "skill";
}

function evidenceModes(payload: Record<string, unknown>) {
  return asRecord(payload.evidenceModes) ?? {};
}

function modeFor(payload: Record<string, unknown>, field: string): string | null {
  const modes = evidenceModes(payload);
  const value = modes[field];
  return typeof value === "string" ? value : null;
}

export function competencySupportCell(
  detail: CandidateDetailView | null,
  skill: string,
): CompareCell {
  if (!detail) return unavailable();
  const card = findSkillCard(detail.sharedCredentials, skill);
  if (!card) return noSharedCredential();
  return value("Shared", { comparableKey: "support:shared" });
}

function credentialMetaCells(card: RecruiterSkillCard | null): {
  title: CompareCell;
  availability: CompareCell;
  issuedAt: CompareCell;
} {
  if (!card) {
    const empty = noSharedCredential();
    return { title: empty, availability: empty, issuedAt: empty };
  }
  const title = displayRecruiterSkillName(card.name);
  const issued = formatDate(card.createdAt);
  return {
    title: value(title, { comparableKey: `cred-title:${title.toLowerCase()}` }),
    availability: value("Shared credential", { comparableKey: "cred:available" }),
    issuedAt: issued
      ? value(issued, { comparableKey: `issued:${card.createdAt}` })
      : notDisclosed("Issue date was not included in this share."),
  };
}

function peerReviewCells(card: RecruiterSkillCard | null): {
  count: CompareCell;
  sources: CompareCell;
  summary: CompareCell;
} {
  if (!card) {
    const empty = notDisclosed();
    return { count: empty, sources: empty, summary: empty };
  }
  const mode = modeFor(card.payload, "peer_reviews");
  if (mode === "omit" || mode === "private") {
    const empty = notDisclosed();
    return { count: empty, sources: empty, summary: empty };
  }
  const { evidence } = sharedEvidenceForSkill(card);
  const summary = asRecord(evidence.peerReviews);
  const rows = Array.isArray(evidence.peerReviews) ? evidence.peerReviews : [];
  const list = Array.isArray(summary?.reviews) ? summary.reviews : rows;
  const reviewCount = asNumber(summary?.reviewCount) ?? (Array.isArray(list) ? list.length : 0);
  if (!reviewCount) {
    const empty = notAssessed("No peer reviews were disclosed for this competency.");
    return { count: empty, sources: empty, summary: empty };
  }

  const sources = new Set<string>();
  for (const row of (Array.isArray(list) ? list : []).map(asRecord)) {
    if (!row) continue;
    const source = asText(row.source) || asText(row.platform) || asText(row.channel);
    if (source) sources.add(source);
  }
  const feedback = (Array.isArray(list) ? list : [])
    .map(asRecord)
    .map((row) => asText(row?.feedback) || asText(row?.comment) || asText(row?.summary))
    .filter(Boolean)
    .slice(0, 2) as string[];

  return {
    count: value(String(reviewCount), { comparableKey: `reviews:${reviewCount}` }),
    sources: sources.size
      ? value([...sources].slice(0, 3).join(", "), { comparableKey: null })
      : notDisclosed(),
    summary: feedback.length
      ? value(feedback.join(" · "), { comparableKey: null })
      : notDisclosed(),
  };
}

function practicalCells(card: RecruiterSkillCard | null): {
  title: CompareCell;
  score: CompareCell;
  difficulty: CompareCell;
  passed: CompareCell;
  completedAt: CompareCell;
  assessmentKey: string | null;
  scoreValue: number | null;
} {
  if (!card) {
    return {
      title: notDisclosed(),
      score: notDisclosed(),
      difficulty: notDisclosed(),
      passed: notDisclosed(),
      completedAt: notDisclosed(),
      assessmentKey: null,
      scoreValue: null,
    };
  }

  const mode = modeFor(card.payload, "practical_task_result");
  if (mode === "omit") {
    const empty = notDisclosed();
    return {
      title: empty,
      score: empty,
      difficulty: empty,
      passed: empty,
      completedAt: empty,
      assessmentKey: null,
      scoreValue: null,
    };
  }
  if (mode === "private") {
    const privateResults = readPrivateResults(card.payload);
    const practical = privateResults.find((row) => row.claimType === "practical_assessment");
    if (practical?.status === "confirmed" && practical.threshold) {
      const threshold = Number(practical.threshold);
      return {
        title: value("Private assessment", { comparableKey: `zkp-title:${card.name}` }),
        score: value(`≥${practical.threshold}%`, { comparableKey: `zkp-practical:${practical.threshold}` }),
        difficulty: notDisclosed(),
        passed: value("Passed threshold", { comparableKey: "zkp-practical:met" }),
        completedAt: notDisclosed(),
        assessmentKey: `zkp:${card.name}:${practical.threshold}`,
        scoreValue: Number.isFinite(threshold) ? threshold : null,
      };
    }
    return {
      title: notDisclosed(),
      score: notDisclosed(),
      difficulty: notDisclosed(),
      passed: notDisclosed(),
      completedAt: notDisclosed(),
      assessmentKey: null,
      scoreValue: null,
    };
  }

  const { evidence, inspector } = sharedEvidenceForSkill(card);
  const summary = asRecord(evidence.practicalTask);
  if (!summary && !inspector.practicalSummary) {
    const empty = notAssessed();
    return {
      title: empty,
      score: empty,
      difficulty: empty,
      passed: empty,
      completedAt: empty,
      assessmentKey: null,
      scoreValue: null,
    };
  }

  const latest = asRecord(summary?.latestAttempt);
  const exactMetrics = asRecord(summary?.recruiterMetrics);
  const metrics = exactMetrics ?? latest ?? summary ?? {};
  const title = asText(latest?.title) || asText(summary?.title) || asText(card.name);
  const difficulty = asText(latest?.difficulty) || asText(summary?.difficulty) || asText(metrics.difficulty);
  const score = asNumber(metrics.assessmentScorePercent ?? metrics.scorePercent)
    ?? inspector.practicalSummary?.exactScorePercent
    ?? null;
  const passedRaw = latest?.passed ?? summary?.passed ?? metrics.passed;
  const submittedAt = asText(latest?.submittedAt)
    || asText(summary?.submittedAt)
    || asText(metrics.submittedAt);
  const scoreHidden = summary?.scoreHidden === true;
  const assessmentKey = [
    title ?? "",
    difficulty ?? "",
    asText(metrics.scoringCriteria) ?? asText(latest?.scoringCriteria) ?? "",
  ].join("|").toLowerCase() || null;

  return {
    title: title
      ? value(title, { comparableKey: assessmentKey ? `title:${assessmentKey}` : null })
      : notDisclosed(),
    score: scoreHidden
      ? notDisclosed()
      : score != null
        ? value(`${score}%`, {
          // Only comparable when the same disclosed assessment is shared.
          comparableKey: assessmentKey ? `score:${assessmentKey}:${score}` : null,
        })
        : notDisclosed(),
    difficulty: difficulty
      ? value(difficulty, { comparableKey: `difficulty:${difficulty.toLowerCase()}` })
      : notDisclosed(),
    passed: typeof passedRaw === "boolean"
      ? value(passedRaw ? "Passed" : "Not passed", { comparableKey: `passed:${passedRaw}` })
      : asText(passedRaw)
        ? value(String(passedRaw), { comparableKey: `passed:${String(passedRaw).toLowerCase()}` })
        : notDisclosed(),
    completedAt: formatDate(submittedAt)
      ? value(formatDate(submittedAt)!, { comparableKey: `done:${submittedAt}` })
      : notDisclosed(),
    assessmentKey,
    scoreValue: scoreHidden ? null : score,
  };
}

function githubCells(card: RecruiterSkillCard | null): Record<string, CompareCell> {
  if (!card) {
    const empty = notDisclosed();
    return {
      commits: empty,
      repos: empty,
      languages: empty,
      lastContribution: empty,
      zkp: empty,
    };
  }

  const mode = modeFor(card.payload, "github_evidence");
  const privateResults = readPrivateResults(card.payload);
  const githubZkp = privateResults.find((row) => row.claimType === "github_activity");

  if (mode === "omit") {
    const empty = notDisclosed();
    return {
      commits: empty,
      repos: empty,
      languages: empty,
      lastContribution: empty,
      zkp: empty,
    };
  }

  if (mode === "private") {
    return {
      commits: githubZkp?.status === "confirmed" && githubZkp.threshold
        ? value(`≥${githubZkp.threshold} commits`, { comparableKey: `zkp-gh:${githubZkp.threshold}` })
        : notDisclosed(),
      repos: notDisclosed(),
      languages: notDisclosed(),
      lastContribution: notDisclosed(),
      zkp: githubZkp?.status === "confirmed" && githubZkp.threshold
        ? value(`≥${githubZkp.threshold} commits`, { comparableKey: `zkp-gh:${githubZkp.threshold}` })
        : notDisclosed(),
    };
  }

  const { evidence, inspector } = sharedEvidenceForSkill(card);
  const summary = asRecord(evidence.github);
  if (!summary && inspector.githubRepos.length === 0) {
    const empty = notAssessed("No GitHub evidence was disclosed for this competency.");
    return { commits: empty, repos: empty, languages: empty, lastContribution: empty, zkp: notDisclosed() };
  }

  const sharedRepos = Array.isArray(summary?.repos) ? summary.repos : [];
  let commitTotal: number | null = null;
  let lastCommit: string | null = null;
  let commitsWithheld = false;
  for (const row of sharedRepos.map(asRecord)) {
    if (!row) continue;
    const metrics = asRecord(row.recruiterMetrics);
    if (!metrics) {
      commitsWithheld = true;
      continue;
    }
    if ("syncedCommitCount" in metrics) {
      const count = asNumber(metrics.syncedCommitCount);
      if (count != null) commitTotal = (commitTotal ?? 0) + count;
    } else {
      commitsWithheld = true;
    }
    const at = asText(metrics.lastCommitAt);
    if (at && (!lastCommit || Date.parse(at) > Date.parse(lastCommit))) lastCommit = at;
  }

  const repoNames = inspector.githubRepos.map((repo) => shortRepoName(repo.name)).filter(Boolean);
  const languages = inspector.github.languages;

  return {
    commits: commitTotal != null
      ? value(String(commitTotal), { comparableKey: `commits:${commitTotal}` })
      : commitsWithheld || sharedRepos.length > 0
        ? notDisclosed()
        : githubZkp?.status === "confirmed" && githubZkp.threshold
          ? value(`≥${githubZkp.threshold} commits`, { comparableKey: `zkp-gh:${githubZkp.threshold}` })
          : notDisclosed(),
    repos: repoNames.length
      ? value(repoNames.slice(0, 3).join(", ") + (repoNames.length > 3 ? ` +${repoNames.length - 3}` : ""), {
        comparableKey: `repos:${repoNames.map((n) => n.toLowerCase()).sort().join("|")}`,
      })
      : notDisclosed(),
    languages: languages.length
      ? value(languages.join(", "), {
        comparableKey: `langs:${[...languages].map((l) => l.toLowerCase()).sort().join("|")}`,
      })
      : notDisclosed(),
    lastContribution: formatDate(lastCommit)
      ? value(formatDate(lastCommit)!, { comparableKey: `gh-last:${lastCommit}` })
      : notDisclosed(),
    zkp: githubZkp?.status === "confirmed" && githubZkp.threshold
      ? value(`≥${githubZkp.threshold} commits`, { comparableKey: `zkp-gh:${githubZkp.threshold}` })
      : notDisclosed(),
  };
}

function moodleCells(card: RecruiterSkillCard | null): Record<string, CompareCell> {
  if (!card) {
    const empty = notDisclosed();
    return { courses: empty, results: empty, completed: empty, achievements: empty };
  }
  const mode = modeFor(card.payload, "lms_evidence");
  if (mode === "omit") {
    const empty = notDisclosed();
    return { courses: empty, results: empty, completed: empty, achievements: empty };
  }
  if (mode === "private") {
    const privateResults = readPrivateResults(card.payload);
    const moodle = privateResults.find((row) => row.claimType === "moodle_learning");
    if (moodle?.status === "confirmed" && moodle.threshold) {
      return {
        courses: notDisclosed(),
        results: value(`≥${moodle.threshold}%`, { comparableKey: `zkp-moodle:${moodle.threshold}` }),
        completed: notDisclosed(),
        achievements: notDisclosed(),
      };
    }
    return {
      courses: notDisclosed(),
      results: notDisclosed(),
      completed: notDisclosed(),
      achievements: notDisclosed(),
    };
  }

  const { evidence, inspector } = sharedEvidenceForSkill(card);
  const summary = asRecord(evidence.lms);
  if (!summary && inspector.lmsRows.length === 0) {
    const empty = notAssessed();
    return { courses: empty, results: empty, completed: empty, achievements: empty };
  }

  const courseCount = asNumber(summary?.courseCount);
  const gradesShared = summary?.gradesShared !== false;
  const scored = inspector.lmsRows.filter((row) => row.scorePercent != null);
  const completionDates = inspector.lmsRows
    .map((row) => asText((row as { completedAt?: unknown }).completedAt) || asText((row as { date?: unknown }).date))
    .filter(Boolean) as string[];
  const latestCompletion = completionDates.sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null;

  return {
    courses: courseCount != null
      ? value(String(courseCount), { comparableKey: `courses:${courseCount}` })
      : inspector.lmsRows.length
        ? value(String(inspector.lmsRows.length), { comparableKey: `lms-rows:${inspector.lmsRows.length}` })
        : notDisclosed(),
    results: !gradesShared
      ? notDisclosed()
      : scored.length
        ? value(scored.map((row) => row.scoreLabel || `${row.scorePercent}%`).slice(0, 3).join(", "), {
          comparableKey: null,
        })
        : notDisclosed(),
    completed: formatDate(latestCompletion)
      ? value(formatDate(latestCompletion)!, { comparableKey: `lms-done:${latestCompletion}` })
      : notDisclosed(),
    achievements: asText(summary?.summary)
      ? value(asText(summary?.summary)!, { comparableKey: null })
      : notDisclosed(),
  };
}

type GrowthCells = {
  first: CompareCell;
  latest: CompareCell;
  scoreChange: CompareCell;
  evidence: CompareCell;
  anchors: CompareCell;
  sparkline: number[] | null;
};

function growthCells(
  card: RecruiterSkillCard | null,
  versions: SharedCompetencyVersion[],
  versionsAvailable: boolean,
): GrowthCells {
  if (!versionsAvailable) {
    const empty = unavailable("Competency version history is unavailable for this share.");
    return {
      first: empty,
      latest: empty,
      scoreChange: empty,
      evidence: empty,
      anchors: empty,
      sparkline: null,
    };
  }

  const skillVersions = card
    ? versions.filter((version) => skillsMatch(version.skillName, card.name))
    : [];
  if (skillVersions.length === 0) {
    const empty = notDisclosed("No shared competency versions are visible for this skill.");
    return {
      first: empty,
      latest: empty,
      scoreChange: empty,
      evidence: empty,
      anchors: empty,
      sparkline: null,
    };
  }

  const ordered = [...skillVersions].sort((a, b) => a.versionNumber - b.versionNumber || Date.parse(a.createdAt) - Date.parse(b.createdAt));
  const first = ordered[0];
  const latest = ordered[ordered.length - 1];
  const confirmedAnchors = ordered.filter((version) => version.anchorStatus === "confirmed").length;
  const failedAnchors = ordered.filter((version) => version.anchorStatus === "failed").length;
  const pendingAnchors = ordered.filter((version) =>
    version.anchorStatus === "not_requested" || version.anchorStatus === "unavailable"
  ).length;
  const sourceBits = ordered
    .map((version) => version.evidenceSource)
    .filter((source): source is NonNullable<SharedCompetencyVersion["evidenceSource"]> => Boolean(source));
  const uniqueSources = [...new Set(sourceBits)];

  // Comparable scores only from disclosed practical history when present on the focused card.
  const sparkline: number[] = [];
  if (card) {
    const { evidence } = sharedEvidenceForSkill(card);
    const summary = asRecord(evidence.practicalTask);
    const history = Array.isArray(summary?.attemptHistory) ? summary.attemptHistory : [];
    for (const row of history.map(asRecord)) {
      if (!row) continue;
      const score = asNumber(row.assessmentScorePercent ?? row.scorePercent);
      if (score != null) sparkline.push(score);
    }
    const latestScore = asNumber(asRecord(summary?.recruiterMetrics)?.assessmentScorePercent)
      ?? asNumber(asRecord(summary?.latestAttempt)?.scorePercent);
    if (latestScore != null && (sparkline.length === 0 || sparkline[sparkline.length - 1] !== latestScore)) {
      sparkline.push(latestScore);
    }
  }

  const scoreChange = sparkline.length >= 2
    ? value(`${sparkline[0]}% → ${sparkline[sparkline.length - 1]}%`, {
      comparableKey: `growth:${sparkline.join("-")}`,
    })
    : sparkline.length === 1
      ? value(`${sparkline[0]}%`, { comparableKey: `growth-single:${sparkline[0]}` })
      : notDisclosed();

  const firstSource = first.evidenceSource ? ` · ${first.evidenceSource}` : "";
  const latestSource = latest.evidenceSource ? ` · ${latest.evidenceSource}` : "";
  const historyDetail = uniqueSources.length
    ? uniqueSources.join(", ")
    : undefined;

  let anchorsCell: CompareCell;
  if (confirmedAnchors > 0 && failedAnchors === 0 && pendingAnchors === 0) {
    anchorsCell = value(`${confirmedAnchors} confirmed`, {
      comparableKey: `anchors:confirmed:${confirmedAnchors}`,
    });
  } else if (confirmedAnchors + failedAnchors + pendingAnchors > 0) {
    const parts = [
      confirmedAnchors ? `${confirmedAnchors} confirmed` : null,
      pendingAnchors ? `${pendingAnchors} pending` : null,
      failedAnchors ? `${failedAnchors} failed` : null,
    ].filter(Boolean);
    anchorsCell = value(parts.join(" · "), {
      detail: "Anchor status comes from ledger verification, not issuance alone.",
      comparableKey: `anchors:mixed:${confirmedAnchors}-${pendingAnchors}-${failedAnchors}`,
    });
  } else {
    anchorsCell = notDisclosed();
  }

  return {
    first: value(`v${first.versionNumber}`, {
      detail: `${formatDate(first.createdAt) ?? first.createdAt}${firstSource}`,
      comparableKey: `first-v:${first.versionNumber}`,
    }),
    latest: value(`v${latest.versionNumber}`, {
      detail: `${formatDate(latest.createdAt) ?? latest.createdAt}${latestSource}`,
      comparableKey: `latest-v:${latest.versionNumber}`,
    }),
    scoreChange,
    evidence: value(`${ordered.length} version${ordered.length === 1 ? "" : "s"}`, {
      detail: historyDetail,
      comparableKey: `versions:${ordered.length}`,
    }),
    anchors: anchorsCell,
    sparkline: sparkline.length >= 2 ? sparkline : null,
  };
}

function buildCompetencySection(
  bundles: CompareCandidateBundle[],
  focusSkill: string,
): CompareSection | null {
  const cards = bundles.map((bundle) => (
    bundle.detail ? findSkillCard(bundle.detail.sharedCredentials, focusSkill) : null
  ));
  // Skip competencies nobody actually disclosed.
  if (!cards.some(Boolean)) return null;

  const prefix = skillSectionKey(focusSkill);
  const practical = cards.map((card) => practicalCells(card));
  const assessmentKeys = practical.map((row) => row.assessmentKey).filter(Boolean) as string[];
  const uniqueAssessments = new Set(assessmentKeys);
  const comparableScores = uniqueAssessments.size <= 1 && assessmentKeys.length === bundles.length;

  const github = cards.map((card) => githubCells(card));
  const moodle = cards.map((card) => moodleCells(card));
  const peers = cards.map((card) => peerReviewCells(card));
  const credentials = cards.map((card) => credentialMetaCells(card));
  const growth = bundles.map((bundle, index) => growthCells(cards[index], bundle.versions, bundle.versionsAvailable));

  const rows: CompareRow[] = [
    {
      id: `${prefix}:support`,
      label: "Credential availability",
      cells: bundles.map((bundle) => competencySupportCell(bundle.detail, focusSkill)),
    },
    {
      id: `${prefix}:cred-title`,
      label: "Competency title",
      cells: credentials.map((row) => row.title),
    },
    {
      id: `${prefix}:cred-issued`,
      label: "Issue date",
      cells: credentials.map((row) => row.issuedAt),
    },
    {
      id: `${prefix}:growth-anchors`,
      label: "Blockchain anchor",
      cells: growth.map((row) => row.anchors),
    },
    {
      id: `${prefix}:practical-title`,
      label: "Assessment name",
      cells: practical.map((row) => row.title),
    },
    {
      id: `${prefix}:practical-passed`,
      label: "Completion status",
      cells: practical.map((row) => row.passed),
    },
    {
      id: `${prefix}:practical-score`,
      label: "Marks / percentage",
      cells: practical.map((row) => {
        if (!comparableScores && row.score.kind === "value") {
          return value(row.score.label, { comparableKey: null });
        }
        return row.score;
      }),
    },
    {
      id: `${prefix}:practical-difficulty`,
      label: "Task difficulty",
      cells: practical.map((row) => row.difficulty),
    },
    {
      id: `${prefix}:practical-date`,
      label: "Assessment date",
      cells: practical.map((row) => row.completedAt),
    },
    {
      id: `${prefix}:gh-repos`,
      label: "Repositories",
      cells: github.map((row) => row.repos),
    },
    {
      id: `${prefix}:gh-langs`,
      label: "Languages",
      cells: github.map((row) => row.languages),
    },
    {
      id: `${prefix}:gh-last`,
      label: "Contributor activity",
      cells: github.map((row) => row.lastContribution),
    },
    {
      id: `${prefix}:gh-commits`,
      label: "Commit count",
      cells: github.map((row) => row.commits),
    },
    {
      id: `${prefix}:lms-courses`,
      label: "Moodle courses",
      cells: moodle.map((row) => row.courses),
    },
    {
      id: `${prefix}:lms-completed`,
      label: "Assignment completion",
      cells: moodle.map((row) => row.completed),
    },
    {
      id: `${prefix}:lms-results`,
      label: "Disclosed grades",
      cells: moodle.map((row) => row.results),
    },
    {
      id: `${prefix}:peer-count`,
      label: "Peer reviews",
      cells: peers.map((row) => row.count),
    },
    {
      id: `${prefix}:peer-sources`,
      label: "Review sources",
      cells: peers.map((row) => row.sources),
    },
    {
      id: `${prefix}:peer-summary`,
      label: "Feedback summary",
      cells: peers.map((row) => row.summary),
    },
    {
      id: `${prefix}:growth-first`,
      label: "First credential version",
      cells: growth.map((row) => row.first),
    },
    {
      id: `${prefix}:growth-latest`,
      label: "Latest credential version",
      cells: growth.map((row) => row.latest),
    },
    {
      id: `${prefix}:growth-evidence`,
      label: "Version history",
      cells: growth.map((row) => row.evidence),
    },
    {
      id: `${prefix}:growth-scores`,
      label: "Score change",
      cells: growth.map((row) => row.scoreChange),
    },
  ];

  const section: CompareSection = {
    id: `competency:${prefix}`,
    title: displayRecruiterSkillName(focusSkill),
    rows,
  };
  const pruned = pruneUndisclosedRows([section]);
  return pruned[0] ?? null;
}

/**
 * Compare every competency disclosed by the selected candidates.
 * Practical / GitHub / Moodle / growth stay scoped under each competency
 * so unrelated assessment scores are never mixed.
 */
export function buildCompareSections(bundles: CompareCandidateBundle[]): CompareSection[] {
  const skills = sharedCompetenciesForCompare(bundles);
  const sections: CompareSection[] = [];
  for (const skill of skills) {
    const section = buildCompetencySection(bundles, skill);
    if (section) sections.push(section);
  }
  return sections;
}

/** Competencies disclosed by every selected candidate (intersection). */
export function commonCompetenciesForCompare(bundles: CompareCandidateBundle[]): string[] {
  if (bundles.length === 0) return [];
  const sets = bundles.map((bundle) => {
    const names = bundle.detail
      ? disclosedCompetencyNames(bundle.detail.sharedCredentials)
      : [];
    return new Set(names.map((name) => name.toLowerCase()));
  });
  const [first, ...rest] = sets;
  if (!first) return [];
  return [...first]
    .filter((key) => rest.every((set) => set.has(key)))
    .map((key) => {
      for (const bundle of bundles) {
        const match = bundle.detail
          ? disclosedCompetencyNames(bundle.detail.sharedCredentials).find((name) => name.toLowerCase() === key)
          : undefined;
        if (match) return match;
      }
      return key;
    })
    .sort((a, b) => a.localeCompare(b));
}

export function sectionHasComparableDifferences(section: CompareSection): boolean {
  return section.rows.some((row) => {
    const useful = row.cells.filter((cell) => cell.kind === "value" || cell.kind === "different");
    if (useful.length < 2) return useful.length === 1 && row.cells.some((cell) => cell.kind === "dash");
    const keys = useful.map((cell) => cell.comparableKey ?? cell.label);
    return new Set(keys).size > 1;
  });
}

export function filterCompareSections(
  sections: CompareSection[],
  options: {
    mode: "all" | "common";
    competency: string | "all";
    differencesOnly: boolean;
    commonTitles: string[];
  },
): CompareSection[] {
  let next = sections;
  if (options.mode === "common") {
    const allowed = new Set(options.commonTitles.map((title) => title.toLowerCase()));
    next = next.filter((section) => allowed.has(section.title.toLowerCase()));
  }
  if (options.competency !== "all") {
    next = next.filter((section) => section.title.toLowerCase() === options.competency.toLowerCase());
  }
  if (options.differencesOnly) {
    next = next
      .map((section) => ({
        ...section,
        rows: section.rows.filter((row) => {
          const useful = row.cells.filter((cell) => cell.kind === "value" || cell.kind === "different");
          if (useful.length === 0) return false;
          if (useful.length === 1) return row.cells.some((cell) => cell.kind === "dash");
          const keys = useful.map((cell) => cell.comparableKey ?? cell.label);
          return new Set(keys).size > 1;
        }),
      }))
      .filter((section) => section.rows.length > 0);
  }
  return next;
}

/** Disclosed practical score for a competency, or null when not shared. */
export function disclosedPracticalScore(
  detail: CandidateDetailView | null,
  skill: string,
): number | null {
  if (!detail) return null;
  const card = findSkillCard(detail.sharedCredentials, skill);
  if (!card) return null;
  return practicalCells(card).scoreValue;
}

export function sparklineForBundle(
  bundle: CompareCandidateBundle,
  focusSkill: string,
): number[] | null {
  if (!bundle.detail) return null;
  const card = findSkillCard(bundle.detail.sharedCredentials, focusSkill);
  if (!card) return null;
  return growthCells(card, bundle.versions, bundle.versionsAvailable).sparkline;
}

export { COMMON_COMPETENCIES };
