import { ZKP_UI_ENABLED } from "@/lib/zkp-ui";
import { SharedPrivateVerificationPanel } from "@/components/recruiter/SharedPrivateVerificationPanel";
import { Award, CalendarDays, ChartNoAxesColumnIncreasing, ChevronDown, GitCommitHorizontal, Target, ClipboardCheck, ExternalLink, FileText, Github, GraduationCap, Star, UsersRound } from "lucide-react";
import { buildEvidenceLedger, inspectorViewFromLedger } from "@/lib/public-credential";
import type { SharedCredentialView } from "@/lib/shared-presentation";
import { SsiVerifyCredentialCard } from "@/components/recruiter/SsiVerifyCredentialCard";

export type RecruiterSkillCard = {
  id: string;
  name: string;
  domain: string | null;
  createdAt: string;
  expiresAt: string | null;
  competencyId: string;
  selectedFields: string[];
  payload: Record<string, unknown>;
  presentationId: string;
  credentialId: string | null;
  token?: string | null;
  proofType?: string | null;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function asText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function recruiterSkillCards(credentials: SharedCredentialView[]): RecruiterSkillCard[] {
  const seen = new Set<string>();
  const cards: RecruiterSkillCard[] = [];

  for (const credential of credentials) {
    const payload = credential.disclosedPayload ?? {};
    const competency = asRecord(payload.competency) ?? {};
    const skillRows = Array.isArray(payload.skills)
      ? payload.skills.filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === "object")
      : [];
    const rows = skillRows.length > 0
      ? skillRows
      : [{
          competencyId: competency.competencyId ?? credential.presentationId,
          name: credential.skill ?? credential.title,
          domain: competency.domain ?? credential.subtitle,
        }];

    for (const row of rows) {
      const name = asText(row.name) || credential.skill || credential.title;
      const key = name.toLowerCase();
      if (!name || seen.has(key)) continue;
      seen.add(key);
      cards.push({
        id: `${credential.presentationId}:${asText(row.competencyId) || name}`,
        name,
        domain: asText(row.domain) || credential.subtitle,
        createdAt: credential.createdAt,
        expiresAt: credential.expiresAt,
        competencyId: asText(row.competencyId) || asText(competency.competencyId) || name,
        selectedFields: credential.selectedFields,
        payload,
        presentationId: credential.presentationId,
        token: credential.token,
        proofType: credential.proofType,
        credentialId: asText(credential.credentialId) || null,
      });
    }
  }

  return cards;
}

export function displayRecruiterSkillName(name: string) {
  const trimmed = name.trim();
  if (!trimmed || trimmed !== trimmed.toLowerCase()) return trimmed;
  return trimmed.replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export function RecruiterCompetencyDetail({
  card,
  section = "all",
  credentialId = null,
}: {
  card: RecruiterSkillCard;
  section?: "all" | "evidence" | "verify";
  /** Issued credential id from shared competency versions (selective disclosure). */
  credentialId?: string | null;
}) {
  const showEvidence = section === "all" || section === "evidence";
  const showVerify = section === "all" || section === "verify";
  const issuedCredentialId = credentialId || card.credentialId;

  return (
    <div className="space-y-4">
      {showEvidence && <SharedEvidenceRows card={card} />}

      {showVerify && ZKP_UI_ENABLED ? (
        <SharedPrivateVerificationPanel
          payload={card.payload}
          competencyName={displayRecruiterSkillName(card.name)}
          selectedFields={card.selectedFields}
          createdAt={card.createdAt}
          expiresAt={card.expiresAt}
          proofType={card.proofType ?? null}
          verifyHref={card.token ? `/recruiter/verify/${encodeURIComponent(card.token)}` : undefined}
        />
      ) : null}
      {showVerify ? (
        <SsiVerifyCredentialCard
          payload={card.payload}
          versionCredentialId={issuedCredentialId}
          sharedAt={card.createdAt}
        />
      ) : null}
    </div>
  );
}

const PROFILE_EVIDENCE = [
  { source: "github", field: "github_evidence", key: "github", label: "GitHub Projects", icon: Github },
  { source: "lms", field: "lms_evidence", key: "lms", label: "Moodle Learning", icon: GraduationCap },
  { source: "practical_task", field: "practical_task_result", key: "practicalTask", label: "Practical Task", icon: ClipboardCheck },
  { source: "peer_review", field: "peer_reviews", key: "peerReviews", label: "Peer Reviews", icon: UsersRound },
] as const;

export function sharedEvidenceForSkill(card: RecruiterSkillCard) {
  const parent = asRecord(card.payload.competency);
  const rows = Array.isArray(card.payload.skills) ? card.payload.skills : [];
  const skill = rows.map(asRecord).find((row) => row?.competencyId === card.competencyId);
  const rootEvidence = asRecord(card.payload.evidence) ?? {};
  const primary = parent?.competencyId === card.competencyId || (!parent?.competencyId && (!skill || skill.primary === true));
  const evidence = asRecord(skill?.evidence) ?? (primary ? asRecord(rootEvidence.completeEvidencePackage) ?? rootEvidence : {});
  const modes = asRecord(card.payload.evidenceModes);
  const snapshot = asRecord(card.payload.recruiterEvidenceDetails);
  const current = snapshot?.version === 1 && snapshot.competencyId === card.competencyId;
  const records = (value: unknown) => Array.isArray(value) ? value.flatMap((row) => asRecord(row) ?? []) : [];
  const moodle = current ? records(snapshot?.moodle).filter((row) =>
    asText(row.course) && asText(row.activity) && numberOrNull(row.obtainedMarks) != null
    && (numberOrNull(row.maximumMarks) ?? 0) > 0 && numberOrNull(row.percentage) != null) : [];
  const reviews = current ? records(snapshot?.reviews).filter((row) =>
    ["GitHub Contributor", "Moodle Teacher", "SIJIL Peer Review"].includes(asText(row.source))
    && formatCommitDate(row.submittedAt)) : [];
  const peerSummary = asRecord(evidence.peerReviews);
  const peerOptions = asRecord(card.payload.peerReviewShareOptions);
  const hasPeerOptions = peerOptions != null;
  const peerDetailsRequested = modes?.peer_reviews === "details" && (
    peerSummary?.feedbackShared === true
    || (hasPeerOptions && peerOptions.includeFeedback !== false)
  );
  const peerSummaryCount = numberOrNull(peerSummary?.reviewCount)
    ?? (Array.isArray(evidence.peerReviews) ? evidence.peerReviews.length : 0);
  // Share details mode freezes a count/summary; snapshot review rows are optional and
  // only appear when eligible submitted reviews (or Moodle teacher feedback) were disclosed.
  const peerDisclosed = reviews.length > 0
    || peerSummaryCount > 0
    || (Array.isArray(evidence.peerReviews) && evidence.peerReviews.length > 0)
    || (card.selectedFields.includes("peer_reviews") && peerDetailsRequested);
  const categories = PROFILE_EVIDENCE.filter(({ key, field }) => {
    const value = evidence[key];
    if (modes?.[field] === "omit" || modes?.[field] === "private") return false;
    if (key === "lms") return card.selectedFields.includes(field) && moodle.length > 0;
    // Details shares put a summary in evidence.peerReviews; snapshot rows are optional.
    if (key === "peerReviews") return card.selectedFields.includes(field) && peerDisclosed;
    return (card.selectedFields.includes(field) || card.selectedFields.includes("complete_evidence_package"))
      && (Array.isArray(value) ? value.length > 0 : Object.keys(asRecord(value) ?? {}).length > 0);
  });
  const selected = categories.map(({ field }) => field);
  const scopedPayload = {
    competency: { competencyId: card.competencyId },
    evidence: Object.fromEntries(categories.map(({ key }) => [key, evidence[key]])),
  };
  const ledger = buildEvidenceLedger(scopedPayload, card.competencyId, selected);
  return {
    categories,
    evidence,
    ledger,
    inspector: inspectorViewFromLedger(ledger),
    moodle,
    reviews,
    peerDetailsRequested,
  };
}

function SharedEvidenceRows({ card }: { card: RecruiterSkillCard }) {
  const { categories, evidence, ledger, inspector, moodle, reviews, peerDetailsRequested } = sharedEvidenceForSkill(card);
  const courseCount = new Set(moodle.map((row) => asText(row.course))).size;
  return (
    <section className="candidate-evidence" aria-label="Shared evidence">
      <h3>Shared Evidence ({categories.length})</h3>
      {categories.length === 0 && <p className="p-3 text-sm text-slate-600">No evidence was disclosed for this skill.</p>}
      {categories.map(({ source, key, label, icon: Icon }) => {
        const rows = ledger.filter((item) => item.source === source);
        const summary = asRecord(evidence[key]);
        const peerCount = reviews.length > 0
          ? reviews.length
          : (numberOrNull(summary?.reviewCount) ?? 0);
        const description = source === "practical_task" ? "Completed assessment"
          : source === "peer_review"
            ? (reviews.length > 0
              ? `${peerCount} shared ${peerCount === 1 ? "review" : "reviews"}`
              : peerDetailsRequested
                ? (peerCount > 0
                  ? `${peerCount} ${peerCount === 1 ? "review" : "reviews"} · details unavailable`
                  : "Detailed sharing authorized · no eligible reviews")
                : peerCount > 0
                  ? `${peerCount} ${peerCount === 1 ? "review" : "reviews"} · summary only`
                  : asText(summary?.summary) || "Peer review evidence shared")
          : source === "lms"
            ? `${countLabel(courseCount, "course")} · ${gradedCountLabel(moodle)}`
            : asText(summary?.summary) || rows[0]?.detail || asText(summary?.status) || "Shared evidence";
        const repositoryCount = typeof summary?.repositoryCount === "number" ? summary.repositoryCount : inspector.github.repos;

        return (
          <details className="candidate-evidence-row" key={card.id + ":" + source} open>
            <summary>
              <Icon className="size-6 shrink-0 text-sijil-blue" aria-hidden="true" />
              <span className="min-w-0 flex-1">
                <strong className="block break-words text-slate-900">{label}</strong>
                <span className="block break-words text-xs text-slate-600">
                  {source === "github" && repositoryCount > 0
                    ? repositoryCount + (repositoryCount === 1 ? " repository" : " repositories") + (inspector.github.languages.length ? " · " + inspector.github.languages.join(", ") : "")
                    : description}
                </span>
              </span>
              {source === "github" && rows.length > 0 && (
                <span className="hidden shrink-0 rounded-full bg-blue-50 px-2.5 py-1 text-xs font-semibold text-sijil-blue md:inline">
                  View Repositories
                </span>
              )}
              <ChevronDown className="candidate-evidence-chevron size-4 shrink-0 text-sijil-blue" aria-hidden="true" />
            </summary>
            {source === "github" && inspector.githubRepos.length ? (
              <SharedGithubTable repos={inspector.githubRepos} summary={summary} />
            ) : source === "practical_task" ? (
              <SharedPracticalStats summary={summary ?? {}} fallback={inspector.practicalSummary} />
            ) : source === "lms" ? (
              <SharedMoodleGrades rows={moodle} />
            ) : source === "peer_review" ? (
              <SharedPeerReviews
                rows={reviews}
                summary={summary}
                competencyName={displayRecruiterSkillName(card.name)}
                detailsRequested={peerDetailsRequested}
              />
            ) : rows.length ? (
              <ul className="space-y-2 border-t border-blue-100 px-4 py-3 text-sm">
                {rows.map((item) => (
                  <li key={item.id} className="break-words">
                    {item.url && (item.url.startsWith("https://") || item.url.startsWith("http://")) ? (
                      <a href={item.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-semibold text-sijil-blue hover:underline">
                        {item.title} <ExternalLink className="size-3 shrink-0" aria-hidden="true" />
                      </a>
                    ) : <strong>{item.title}</strong>}
                    {item.detail && <p className="text-xs text-slate-600">{item.detail}</p>}
                  </li>
                ))}
              </ul>
            ) : <p className="border-t border-blue-100 px-4 py-3 text-sm text-slate-600">{description}</p>}
          </details>
        );
      })}
    </section>
  );
}

function countLabel(count: number, singular: string) {
  return `${count} ${singular}${count === 1 ? "" : "s"}`;
}

function gradedCountLabel(rows: Record<string, unknown>[]) {
  if (rows.every((row) => row.kind === "assignment")) return countLabel(rows.length, "graded assignment");
  if (rows.every((row) => row.kind === "quiz")) return `${rows.length} graded ${rows.length === 1 ? "quiz" : "quizzes"}`;
  return `${rows.length} graded ${rows.length === 1 ? "activity" : "activities"}`;
}

function SharedMoodleGrades({ rows }: { rows: Record<string, unknown>[] }) {
  const courses = new Map<string, typeof rows>();
  for (const row of rows) {
    const course = asText(row.course);
    const group = courses.get(course) ?? [];
    group.push(row);
    courses.set(course, group);
  }
  return <div className="candidate-shared-details">
    {[...courses].map(([course, grades]) => {
      const showFeedback = grades.some((row) => asText(row.feedback));
      return <section key={course}>
        <h4 className="candidate-grade-course"><span><GraduationCap size={18} aria-hidden="true" />{course}</span><small>{gradedCountLabel(grades)}</small></h4>
        <div className="candidate-commit-table candidate-grade-table" tabIndex={0} role="region" aria-label={`${course} grades`}>
          <table aria-label={`Shared Moodle grades for ${course}`}>
            <thead><tr>
              <th scope="col">Activity</th><th scope="col">Marks</th><th scope="col">Percentage</th>
              <th scope="col">Status</th><th scope="col">Graded On</th>{showFeedback && <th scope="col">Teacher Feedback</th>}
            </tr></thead>
            <tbody>{grades.map((row, index) => <tr key={index}>
              <td><span className="candidate-detail-inline"><FileText size={15} aria-hidden="true" /><strong>{asText(row.activity)}</strong></span></td>
              <td className="whitespace-nowrap font-semibold">{numberOrNull(row.obtainedMarks)} / {numberOrNull(row.maximumMarks)}</td>
              <td><span className="candidate-graded-badge">{numberOrNull(row.percentage)}%</span></td>
              <td><span className="candidate-graded-badge">Graded</span></td>
              <td>{formatCommitDate(row.gradedOn)}</td>
              {showFeedback && <td className="candidate-shared-feedback">{asText(row.feedback)}</td>}
            </tr>)}</tbody>
          </table>
        </div>
      </section>;
    })}
  </div>;
}

function SharedPeerReviews({
  rows,
  summary,
  competencyName,
  detailsRequested = false,
}: {
  rows: Record<string, unknown>[];
  summary: Record<string, unknown> | null;
  competencyName: string;
  detailsRequested?: boolean;
}) {
  if (rows.length === 0) {
    const count = numberOrNull(summary?.reviewCount) ?? 0;
    return (
      <div className="candidate-shared-details border-t border-blue-100 px-4 py-3 text-sm text-slate-700">
        <p className="font-semibold text-slate-900">
          {detailsRequested
            ? "Detailed peer-review sharing was authorized, but no eligible review details were available for this credential."
            : "Review details are private. The learner has shared only the review summary."}
        </p>
        <ul className="mt-2 space-y-1 text-xs text-slate-600">
          <li>Related competency: {competencyName}</li>
          <li>Review status: {detailsRequested ? "Details unavailable" : "Shared summary"}</li>
          {count > 0 ? <li>{count} {count === 1 ? "review" : "reviews"} disclosed</li> : null}
        </ul>
      </div>
    );
  }

  return (
    <div className="candidate-shared-details candidate-peer-list">
      {rows.map((row, index) => {
        const reviewer = asText(row.reviewer) || "Anonymous Reviewer";
        const source = asText(row.source);
        const role = asText(row.role)
          || (source === "Moodle Teacher" ? "Grader / Instructor"
            : source === "GitHub Contributor" ? "Project Collaborator" : "");
        const rating = numberOrNull(row.rating);
        const recommendation = asText(row.recommendation);
        const feedback = asText(row.feedback);
        const status = asText(row.status) || "Completed";
        const submitted = formatCommitDate(row.submittedAt);
        const hasRating = rating != null && Number.isInteger(rating) && rating >= 1 && rating <= 5;
        return (
          <details className="candidate-peer-detail" key={index} open>
            <summary className="candidate-peer-summary">
              <div className="candidate-peer-identity">
                <span aria-hidden="true">{reviewer[0]?.toUpperCase() || "A"}</span>
                <div>
                  <strong>{reviewer}</strong>
                  <p>{[role || source || "Peer Review", submitted].filter(Boolean).join(" · ")}</p>
                </div>
              </div>
              <span className="candidate-graded-badge">{status}</span>
              <ChevronDown className="candidate-evidence-chevron size-4 shrink-0 text-sijil-blue" aria-hidden="true" />
            </summary>
            <div className="candidate-peer-body">
              <dl className="candidate-peer-meta">
                <div><dt>Related competency</dt><dd>{asText(row.competency) || competencyName}</dd></div>
                {asText(row.project) ? (
                  <div>
                    <dt>{source === "Moodle Teacher" ? "Course" : "Project"}</dt>
                    <dd>{asText(row.project)}</dd>
                  </div>
                ) : null}
                {source ? <div><dt>Review source</dt><dd>{source}</dd></div> : null}
                {role ? <div><dt>Reviewer role</dt><dd>{role}</dd></div> : null}
                {submitted ? <div><dt>Review date</dt><dd>{submitted}</dd></div> : null}
                <div><dt>Review status</dt><dd>{status}</dd></div>
                {hasRating ? (
                  <div>
                    <dt>Rating</dt>
                    <dd className="candidate-peer-rating">
                      <span aria-hidden="true">
                        {[1, 2, 3, 4, 5].map((star) => (
                          <Star key={star} size={17} className={star <= rating ? "fill-amber-500 text-amber-500" : "text-slate-400"} />
                        ))}
                      </span>
                      <strong>{rating} / 5</strong>
                    </dd>
                  </div>
                ) : null}
                {recommendation ? (
                  <div>
                    <dt>Recommendation</dt>
                    <dd>
                      <span className={/^(support|recommended)$/i.test(recommendation) ? "candidate-graded-badge" : "candidate-review-badge"}>
                        {recommendation}
                      </span>
                    </dd>
                  </div>
                ) : null}
              </dl>
              {feedback ? (
                <p className="candidate-peer-feedback"><strong>Review Feedback:</strong> {feedback}</p>
              ) : (
                <p className="candidate-peer-feedback candidate-peer-feedback-muted">No review feedback was included in this share.</p>
              )}
            </div>
          </details>
        );
      })}
    </div>
  );
}

function numberOrNull(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function formatCommitDate(value: unknown) {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) return null;
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(value));
}

function SharedGithubTable({ repos, summary }: {
  repos: ReturnType<typeof inspectorViewFromLedger>["githubRepos"];
  summary: Record<string, unknown> | null;
}) {
  const sharedRepos = Array.isArray(summary?.repos) ? summary.repos : [];
  return (
    <div className="candidate-commit-table">
      <table aria-label="Shared GitHub repositories">
        <thead>
          <tr>
            <th scope="col">Repository</th>
            <th scope="col">Language</th>
            <th scope="col" title="Commits authored by the learner in this repository">Learner commits</th>
            <th scope="col">Latest learner commit</th>
          </tr>
        </thead>
        <tbody>
          {repos.map((repo, index) => {
            const matched = sharedRepos.map(asRecord).find((row) => (asText(row?.full_name) || asText(row?.repo_name)) === repo.name);
            const metrics = asRecord(matched?.recruiterMetrics);
            const count = numberOrNull(metrics?.syncedCommitCount);
            const date = formatCommitDate(metrics?.lastCommitAt);
            return (
              <tr key={repo.name + ":" + index}>
                <td>{repo.url && (repo.url.startsWith("https://") || repo.url.startsWith("http://")) ? (
                  <a href={repo.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-semibold text-sijil-blue hover:underline">
                    {repo.name} <ExternalLink className="size-3 shrink-0" aria-hidden="true" />
                  </a>
                ) : repo.name}</td>
                <td>{repo.language ? <span className="rounded-full bg-blue-100 px-2 py-0.5 text-sijil-blue">{repo.language}</span> : "Unavailable"}</td>
                <td>{count != null ? <span className="inline-flex items-center gap-1 font-semibold"><GitCommitHorizontal className="size-3.5" aria-hidden="true" />{count}</span> : missingMetric(metrics, "syncedCommitCount")}</td>
                <td>{date ? <span className="inline-flex items-center gap-1 whitespace-nowrap"><CalendarDays className="size-3.5" aria-hidden="true" />{date}</span> : count === 0 ? "No commits" : missingMetric(metrics, "lastCommitAt")}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function missingMetric(metrics: Record<string, unknown> | null, key: string) {
  if (!metrics) return "Not included in this share";
  return key in metrics ? "Unavailable" : "Not shared";
}

function SharedPracticalStats({ summary, fallback }: {
  summary: Record<string, unknown>;
  fallback: ReturnType<typeof inspectorViewFromLedger>["practicalSummary"];
}) {
  const latest = asRecord(summary.latestAttempt);
  const exactMetrics = asRecord(summary.recruiterMetrics);
  const metrics = exactMetrics ?? latest ?? summary;
  const correct = numberOrNull(metrics.correctCount);
  const total = numberOrNull(metrics.totalQuestions);
  const score = numberOrNull(metrics.assessmentScorePercent ?? metrics.scorePercent) ?? fallback?.exactScorePercent ?? null;
  const attempts = numberOrNull(summary.attemptCount) ?? fallback?.sittings ?? null;
  const cards = [
    { label: "Total Attempts", value: attempts, empty: "Unavailable", icon: Target },
    { label: "Latest Attempt Marks", value: correct != null && total != null && total > 0 ? correct + " / " + total : null, empty: summary.scoreHidden ? "Not shared" : missingMetric(exactMetrics, "correctCount"), icon: Award },
    { label: "Latest Score", value: score != null ? score + "%" : null, empty: summary.scoreHidden ? "Not shared" : missingMetric(exactMetrics, "assessmentScorePercent"), icon: ChartNoAxesColumnIncreasing },
  ];
  return (
    <dl className="candidate-task-stats">
      {cards.map(({ label, value, empty, icon: Icon }) => (
        <div key={label}>
          <Icon className="size-5 shrink-0 text-sijil-blue" aria-hidden="true" />
          <div>
            <dt>{label}</dt>
            <dd className={value == null ? "candidate-stat-withheld" : undefined}>{value ?? empty}</dd>
          </div>
        </div>
      ))}
    </dl>
  );
}
