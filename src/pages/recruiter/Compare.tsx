import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  ArrowLeft,
  Bookmark,
  Box,
  CalendarClock,
  ChevronDown,
  ClipboardCheck,
  Github,
  GitCompare,
  GraduationCap,
  Layers,
  Search,
  ShieldCheck,
  Trash2,
  UsersRound,
  X,
} from "lucide-react";
import { RecruiterWorkspaceShell } from "@/components/sijil/RecruiterWorkspaceShell";
import { EmptyState } from "@/components/sijil/EmptyState";
import { SkeletonBlock } from "@/components/sijil/SkeletonLoader";
import { CandidateAvatar } from "@/components/recruiter/CandidateAvatar";
import { ScheduleInterviewDialog } from "@/components/recruiter/ScheduleInterviewDialog";
import {
  readRecruiterShortlist,
  writeRecruiterShortlist,
} from "@/components/recruiter/RecruiterDashboardPanels";
import { useCandidates } from "@/hooks/useCandidates";
import { fetchCandidateDetail } from "@/lib/db/shared-credentials";
import {
  buildCompareSections,
  commonCompetenciesForCompare,
  disclosedCompetencyNames,
  filterCompareSections,
  type CompareCandidateBundle,
  type CompareCell,
  type CompareSection,
} from "@/lib/recruiter-compare";
import { getEvidenceStats } from "@/lib/recruiter-evidence";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import {
  deleteShortlist,
  listSharedCompetencyVersions,
  listShortlist,
  saveShortlist,
} from "@/services/api/recruiter-workspace.api";
import type { CandidateView } from "@/lib/db/candidates";

const MAX_COMPARE = 3;

function matchesLearnerSearch(
  candidate: {
    name: string;
    institution?: string | null;
    topSkill?: string | null;
    verifiedSkills?: string[];
    searchableSkills?: string[];
    skillsSummary?: string | null;
  },
  needle: string,
) {
  if (!needle) return true;
  const haystack = [
    candidate.name,
    candidate.institution,
    candidate.topSkill,
    candidate.skillsSummary,
    ...(candidate.verifiedSkills ?? []),
    ...(candidate.searchableSkills ?? []),
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return haystack.includes(needle);
}

function CellView({ cell, supportRow = false }: { cell: CompareCell; supportRow?: boolean }) {
  if (cell.kind === "dash") {
    const label = supportRow ? "No Shared Credential" : "Not Disclosed";
    return (
      <TooltipProvider delayDuration={200}>
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="inline-flex cursor-help text-sm font-medium text-[#64748B] dark:text-muted-foreground">
              {label}
            </span>
          </TooltipTrigger>
          <TooltipContent side="top" className="max-w-[260px] text-xs leading-relaxed">
            {cell.detail
              || (supportRow
                ? "This candidate has not shared this competency credential."
                : "No comparable shared information is available. This is not a zero or poor performance score.")}
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
    );
  }

  if (cell.kind === "not_disclosed") {
    return (
      <span className="text-sm font-medium text-[#64748B] dark:text-muted-foreground" title={cell.detail}>
        {cell.label === "No Shared Credential" || supportRow ? "No Shared Credential" : "Not Disclosed"}
      </span>
    );
  }

  if (cell.kind === "not_assessed" || cell.kind === "unavailable" || cell.kind === "pending") {
    return (
      <span className="text-sm font-medium text-[#64748B] dark:text-muted-foreground" title={cell.detail}>
        {cell.label}
      </span>
    );
  }

  return (
    <p
      className={cn(
        "max-w-full break-words text-sm font-medium leading-snug text-[#0F172A] dark:text-foreground",
        cell.kind === "different" && "text-amber-700 dark:text-amber-300",
      )}
      title={cell.label}
    >
      {cell.label}
    </p>
  );
}

function CompareLoadingSkeleton() {
  return (
    <div className="space-y-4 pb-6" aria-busy="true" aria-label="Loading comparison">
      <SkeletonBlock className="h-8 w-56" />
      <SkeletonBlock className="h-24 w-full rounded-2xl" />
      <SkeletonBlock className="h-64 w-full rounded-2xl" />
    </div>
  );
}

const ROW_GROUPS: { id: string; title: string; icon: typeof Layers; match: (rowId: string) => boolean }[] = [
  { id: "credential", title: "Credential Information", icon: ShieldCheck, match: (id) => /:(support|cred-|growth-anchors)/.test(id) },
  { id: "practical", title: "Practical Assessment", icon: ClipboardCheck, match: (id) => id.includes(":practical-") },
  { id: "github", title: "GitHub Evidence", icon: Github, match: (id) => id.includes(":gh-") },
  { id: "moodle", title: "Moodle Evidence", icon: GraduationCap, match: (id) => id.includes(":lms-") },
  { id: "peer", title: "Peer Reviews", icon: UsersRound, match: (id) => id.includes(":peer-") },
  { id: "growth", title: "Longitudinal Skill Growth", icon: Box, match: (id) => /:(growth-first|growth-latest|growth-evidence|growth-scores)/.test(id) },
];

export default function RecruiterCompare() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { candidates, loading } = useCandidates();
  const ids = [...new Set((params.get("ids") || "").split(",").filter(Boolean))].slice(0, MAX_COMPARE);
  const [query, setQuery] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [bundles, setBundles] = useState<CompareCandidateBundle[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);
  const [shortlistMode, setShortlistMode] = useState<"account" | "browser" | "unknown">("unknown");
  const [shortlisted, setShortlisted] = useState<string[]>(() => readRecruiterShortlist());
  const [updatingShortlist, setUpdatingShortlist] = useState(false);
  const [scheduleFor, setScheduleFor] = useState<{ id: string; name: string } | null>(null);
  const [scope, setScope] = useState<"all" | "common">("all");
  const [competencyFilter, setCompetencyFilter] = useState<string>("all");
  const [differencesOnly, setDifferencesOnly] = useState(false);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const uniqueDirectory = useMemo(() => {
    const byId = new Map(candidates.map((candidate) => [candidate.id, candidate]));
    return [...byId.values()];
  }, [candidates]);

  const filteredCandidates = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return uniqueDirectory
      .filter((candidate) => !ids.includes(candidate.id))
      .filter((candidate) => matchesLearnerSearch(candidate, needle))
      .slice(0, 12);
  }, [uniqueDirectory, ids, query]);

  const setSelectedIds = useCallback((next: string[]) => {
    const updated = new URLSearchParams(params);
    const clipped = [...new Set(next)].slice(0, MAX_COMPARE);
    if (clipped.length) updated.set("ids", clipped.join(","));
    else updated.delete("ids");
    updated.delete("job");
    updated.delete("skill");
    setParams(updated, { replace: true });
  }, [params, setParams]);

  const addCandidate = (id: string) => {
    if (ids.includes(id) || ids.length >= MAX_COMPARE) return;
    setSelectedIds([...ids, id]);
    setQuery("");
    setPickerOpen(false);
  };

  const removeCandidate = (id: string) => {
    setSelectedIds(ids.filter((item) => item !== id));
  };

  useEffect(() => {
    let active = true;
    listShortlist()
      .then((result) => {
        if (!active) return;
        if (result?.available) {
          setShortlistMode("account");
          setShortlisted(result.entries.map((entry) => entry.learnerUserId));
        } else {
          setShortlistMode("browser");
        }
      })
      .catch(() => {
        if (active) setShortlistMode("browser");
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    if (ids.length === 0) {
      setBundles([]);
      return;
    }
    setDetailLoading(true);
    void Promise.all(ids.map(async (id) => {
      const directory = uniqueDirectory.find((candidate) => candidate.id === id);
      try {
        const [detail, versionsResult] = await Promise.all([
          fetchCandidateDetail(id),
          listSharedCompetencyVersions(id),
        ]);
        return {
          id,
          name: detail?.name || directory?.name || "Candidate",
          avatarUrl: directory?.avatarUrl,
          detail,
          versions: versionsResult?.versions ?? [],
          versionsAvailable: versionsResult?.available !== false,
          loadError: detail ? null : "No active disclosed share is available for this recruiter.",
        } satisfies CompareCandidateBundle;
      } catch (err) {
        return {
          id,
          name: directory?.name || "Candidate",
          avatarUrl: directory?.avatarUrl,
          detail: null,
          versions: [],
          versionsAvailable: false,
          loadError: err instanceof Error ? err.message : "Could not load disclosed share.",
        } satisfies CompareCandidateBundle;
      }
    })).then((rows) => {
      if (!active) return;
      setBundles(rows);
      setDetailLoading(false);
    });
    return () => {
      active = false;
    };
  }, [ids.join(","), uniqueDirectory]); // eslint-disable-line react-hooks/exhaustive-deps

  const allSections = useMemo(() => {
    if (bundles.length < 2) return [] as CompareSection[];
    return buildCompareSections(bundles);
  }, [bundles]);

  const commonTitles = useMemo(() => commonCompetenciesForCompare(bundles), [bundles]);

  const competencyOptions = useMemo(
    () => allSections.map((section) => section.title),
    [allSections],
  );

  const sections = useMemo(
    () => filterCompareSections(allSections, {
      mode: scope,
      competency: competencyFilter,
      differencesOnly,
      commonTitles,
    }),
    [allSections, scope, competencyFilter, differencesOnly, commonTitles],
  );

  useEffect(() => {
    setExpanded((current) => {
      const next = { ...current };
      for (const section of sections) {
        if (next[section.id] === undefined) next[section.id] = true;
      }
      return next;
    });
  }, [sections]);

  const toggleShortlist = (id: string) => {
    if (updatingShortlist || shortlistMode === "unknown") return;
    const current = shortlisted;
    const next = current.includes(id)
      ? current.filter((item) => item !== id)
      : current.length >= 4
        ? current
        : [...current, id];
    if (next.length === current.length) return;
    setShortlisted(next);
    writeRecruiterShortlist(next);
    if (shortlistMode === "account") {
      setUpdatingShortlist(true);
      const action = current.includes(id) ? deleteShortlist(id) : saveShortlist(id);
      void action
        .catch(() => {
          setShortlisted(current);
          writeRecruiterShortlist(current);
        })
        .finally(() => setUpdatingShortlist(false));
    }
  };

  if (loading) {
    return (
      <RecruiterWorkspaceShell>
        <CompareLoadingSkeleton />
      </RecruiterWorkspaceShell>
    );
  }

  const columnCount = Math.max(bundles.length, 1);

  return (
    <RecruiterWorkspaceShell>
      <div className="space-y-5 pb-6">
        <header className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
          <div>
            <h1 className="scroll-mt-20 text-2xl font-semibold tracking-tight text-[#0F172A] dark:text-foreground">
              Candidate Comparison
            </h1>
            <p className="mt-1 max-w-2xl text-sm text-[#64748B] dark:text-muted-foreground">
              Compare disclosed competencies, credentials and supporting evidence.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => navigate("/recruiter/search")}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#E2E8F0] bg-white px-3 text-xs font-semibold text-[#0F172A] transition hover:bg-[#F5F7FB] dark:border-border dark:bg-card dark:text-foreground"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Back to Directory
            </button>
            <button
              type="button"
              disabled={ids.length >= MAX_COMPARE}
              onClick={() => setPickerOpen(true)}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#0754B8] px-3 text-xs font-semibold text-white transition hover:bg-[#073D82] disabled:cursor-not-allowed disabled:opacity-50"
            >
              Add Candidate
            </button>
            <button
              type="button"
              disabled={ids.length === 0}
              onClick={() => setSelectedIds([])}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#E2E8F0] bg-white px-3 text-xs font-semibold text-[#64748B] transition hover:text-[#0F172A] disabled:opacity-40 dark:border-border dark:bg-card"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Clear Comparison
            </button>
          </div>
        </header>

        {(pickerOpen || query.trim()) && ids.length < MAX_COMPARE ? (
          <section className="relative rounded-2xl border border-[#E2E8F0] bg-white p-3 dark:border-border dark:bg-card">
            <div className="relative min-w-0">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]" />
              <input
                value={query}
                autoFocus={pickerOpen}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setPickerOpen(true);
                }}
                onFocus={() => setPickerOpen(true)}
                placeholder="Search shared profiles to add"
                className="h-10 w-full rounded-xl border border-[#E2E8F0] bg-[#F5F7FB] pl-9 pr-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-[#0754B8] dark:border-border dark:bg-background"
              />
            </div>
            {pickerOpen ? (
              <div className="mt-2 max-h-64 overflow-auto rounded-xl border border-[#E2E8F0] dark:border-border">
                {filteredCandidates.length === 0 ? (
                  <p className="px-3 py-2 text-xs text-[#64748B]">No matching shared profiles.</p>
                ) : (
                  filteredCandidates.map((candidate) => (
                    <button
                      key={candidate.id}
                      type="button"
                      className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-[#F5F7FB] dark:hover:bg-muted/40"
                      onClick={() => addCandidate(candidate.id)}
                    >
                      <CandidateAvatar
                        name={candidate.name}
                        avatarUrl={candidate.avatarUrl}
                        className="h-7 w-7 ring-1 ring-[#E2E8F0]"
                      />
                      <span className="font-medium text-[#0F172A] dark:text-foreground">{candidate.name}</span>
                    </button>
                  ))
                )}
              </div>
            ) : null}
          </section>
        ) : null}

        {uniqueDirectory.length === 0 ? (
          <EmptyState
            icon={GitCompare}
            title="No shared profiles"
            description="Learners appear here after they share credentials with your recruiter account."
            action={{ label: "Open directory", onClick: () => navigate("/recruiter/search") }}
          />
        ) : ids.length < 2 ? (
          <EmptyState
            icon={GitCompare}
            title="Select candidates to compare"
            description={`Choose 2 or ${MAX_COMPARE} shared profiles. Comparison uses every competency they have disclosed.`}
            action={{ label: "Add Candidate", onClick: () => setPickerOpen(true) }}
          />
        ) : detailLoading ? (
          <CompareLoadingSkeleton />
        ) : (
          <>
            <section className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {bundles.map((bundle) => {
                const directory = uniqueDirectory.find((row) => row.id === bundle.id);
                const competencyCount = bundle.detail
                  ? disclosedCompetencyNames(bundle.detail.sharedCredentials).length
                  : 0;
                const credentialCount = bundle.detail?.credentialCount
                  ?? directory?.credentialCount
                  ?? 0;
                const statsSource: CandidateView = directory ?? {
                  id: bundle.id,
                  name: bundle.name,
                  topSkill: "—",
                  evidence: 0,
                  reviews: 0,
                  attestation: "Pending",
                  institution: "—",
                  credentialCount,
                };
                const evidenceCount = getEvidenceStats(statsSource).evidenceTotal
                  || directory?.evidence
                  || 0;

                return (
                  <article
                    key={bundle.id}
                    className="rounded-2xl border border-[#E2E8F0] bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)] dark:border-border dark:bg-card"
                  >
                    <div className="flex items-start gap-3">
                      <CandidateAvatar
                        name={bundle.name}
                        avatarUrl={bundle.avatarUrl}
                        className="h-11 w-11 ring-1 ring-[#E2E8F0]"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-start justify-between gap-2">
                          <h2 className="truncate text-sm font-semibold text-[#0F172A] dark:text-foreground">
                            {bundle.name}
                          </h2>
                          <button
                            type="button"
                            aria-label={`Remove ${bundle.name} from comparison`}
                            className="rounded-lg p-1 text-[#64748B] hover:bg-[#F5F7FB] hover:text-[#0F172A]"
                            onClick={() => removeCandidate(bundle.id)}
                          >
                            <X className="h-4 w-4" />
                          </button>
                        </div>
                        {bundle.loadError ? (
                          <p className="mt-1 text-[11px] text-amber-700 dark:text-amber-300">{bundle.loadError}</p>
                        ) : (
                          <div className="mt-2 grid grid-cols-3 gap-2 text-center">
                            <div className="rounded-lg bg-[#F5F7FB] px-1 py-1.5 dark:bg-muted/30">
                              <p className="text-sm font-semibold text-[#0F172A] dark:text-foreground">{competencyCount}</p>
                              <p className="text-[10px] text-[#64748B]">Competencies</p>
                            </div>
                            <div className="rounded-lg bg-[#F5F7FB] px-1 py-1.5 dark:bg-muted/30">
                              <p className="text-sm font-semibold text-[#0F172A] dark:text-foreground">{credentialCount}</p>
                              <p className="text-[10px] text-[#64748B]">Credentials</p>
                            </div>
                            <div className="rounded-lg bg-[#F5F7FB] px-1 py-1.5 dark:bg-muted/30">
                              <p className="text-sm font-semibold text-[#0F172A] dark:text-foreground">{evidenceCount}</p>
                              <p className="text-[10px] text-[#64748B]">Evidence</p>
                            </div>
                          </div>
                        )}
                        <div className="mt-3 flex flex-wrap gap-2">
                          <button
                            type="button"
                            className="inline-flex items-center gap-1 rounded-lg border border-[#E2E8F0] px-2.5 py-1.5 text-[11px] font-semibold text-[#0754B8] dark:border-border"
                            disabled={updatingShortlist || shortlistMode === "unknown"}
                            onClick={() => toggleShortlist(bundle.id)}
                          >
                            <Bookmark className={cn("h-3.5 w-3.5", shortlisted.includes(bundle.id) && "fill-current")} />
                            {shortlisted.includes(bundle.id) ? "Shortlisted" : "Shortlist"}
                          </button>
                          <button
                            type="button"
                            className="inline-flex items-center rounded-lg bg-[#0754B8] px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-[#073D82]"
                            onClick={() => navigate(`/recruiter/candidate/${bundle.id}`)}
                          >
                            View Profile
                          </button>
                          <button
                            type="button"
                            className="inline-flex items-center gap-1 rounded-lg border border-[#E2E8F0] px-2.5 py-1.5 text-[11px] font-semibold text-[#0754B8] dark:border-border"
                            onClick={() => setScheduleFor({ id: bundle.id, name: bundle.name })}
                          >
                            <CalendarClock className="h-3.5 w-3.5" />
                            Interview
                          </button>
                        </div>
                      </div>
                    </div>
                  </article>
                );
              })}
            </section>

            <section className="flex flex-col gap-2 rounded-2xl border border-[#E2E8F0] bg-white p-3 dark:border-border dark:bg-card sm:flex-row sm:flex-wrap sm:items-center">
              <div className="flex rounded-xl border border-[#E2E8F0] bg-[#F5F7FB] p-0.5 dark:border-border dark:bg-background">
                {(["all", "common"] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    aria-pressed={scope === mode}
                    onClick={() => setScope(mode)}
                    className={cn(
                      "rounded-lg px-3 py-1.5 text-xs font-semibold transition",
                      scope === mode
                        ? "bg-white text-[#0754B8] shadow-sm dark:bg-card"
                        : "text-[#64748B] hover:text-[#0754B8]",
                    )}
                  >
                    {mode === "all" ? "All Competencies" : "Common Competencies"}
                  </button>
                ))}
              </div>
              <select
                aria-label="Filter by competency"
                className="h-9 rounded-xl border border-[#E2E8F0] bg-[#F5F7FB] px-2.5 text-xs font-medium text-[#0F172A] outline-none focus-visible:ring-2 focus-visible:ring-[#0754B8] dark:border-border dark:bg-background dark:text-foreground"
                value={competencyFilter}
                onChange={(event) => setCompetencyFilter(event.target.value)}
              >
                <option value="all">Individual competency</option>
                {competencyOptions.map((title) => (
                  <option key={title} value={title}>{title}</option>
                ))}
              </select>
              <button
                type="button"
                aria-pressed={differencesOnly}
                onClick={() => setDifferencesOnly((value) => !value)}
                className={cn(
                  "inline-flex h-9 items-center rounded-xl border px-3 text-xs font-semibold transition",
                  differencesOnly
                    ? "border-[#0754B8]/40 bg-[#0754B8]/5 text-[#0754B8]"
                    : "border-[#E2E8F0] bg-[#F5F7FB] text-[#0F172A] dark:border-border dark:bg-background dark:text-foreground",
                )}
              >
                Show Differences Only
              </button>
            </section>

            {sections.length === 0 ? (
              <EmptyState
                icon={GitCompare}
                title="No disclosed competencies to compare"
                description="These profiles have not shared overlapping competency evidence for the current filters."
              />
            ) : (
              <div className="overflow-auto rounded-2xl border border-[#E2E8F0] bg-white dark:border-border dark:bg-card">
                <table className="w-full min-w-[720px] table-fixed border-separate border-spacing-0 text-sm">
                  <colgroup>
                    <col style={{ width: "11rem" }} />
                    {bundles.map((bundle) => (
                      <col
                        key={bundle.id}
                        style={{ width: `${Math.floor(100 / Math.max(bundles.length, 1))}%` }}
                      />
                    ))}
                  </colgroup>
                  <thead>
                    <tr>
                      <th className="sticky left-0 top-0 z-30 border-b border-[#E2E8F0] bg-white px-3 py-3 text-left text-[11px] font-semibold uppercase tracking-wide text-[#64748B] dark:border-border dark:bg-card">
                        Criteria
                      </th>
                      {bundles.map((bundle) => (
                        <th
                          key={bundle.id}
                          className="sticky top-0 z-20 min-w-0 border-b border-l border-[#E2E8F0] bg-white px-3 py-3 text-left dark:border-border dark:bg-card"
                        >
                          <div className="flex items-center gap-2">
                            <CandidateAvatar
                              name={bundle.name}
                              avatarUrl={bundle.avatarUrl}
                              className="h-8 w-8 ring-1 ring-[#E2E8F0]"
                            />
                            <span className="truncate text-sm font-semibold text-[#0F172A] dark:text-foreground">
                              {bundle.name}
                            </span>
                          </div>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {sections.map((section) => (
                      <CompetencySection
                        key={section.id}
                        section={section}
                        columnCount={columnCount}
                        open={expanded[section.id] !== false}
                        onToggle={() => setExpanded((current) => ({
                          ...current,
                          [section.id]: !(current[section.id] !== false),
                        }))}
                      />
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </div>

      {scheduleFor ? (
        <ScheduleInterviewDialog
          open={Boolean(scheduleFor)}
          onOpenChange={(open) => {
            if (!open) setScheduleFor(null);
          }}
          candidateId={scheduleFor.id}
          candidateName={scheduleFor.name}
        />
      ) : null}
    </RecruiterWorkspaceShell>
  );
}

function CompetencySection({
  section,
  columnCount,
  open,
  onToggle,
}: {
  section: CompareSection;
  columnCount: number;
  open: boolean;
  onToggle: () => void;
}) {
  const groups = ROW_GROUPS
    .map((group) => ({
      ...group,
      rows: section.rows.filter((row) => group.match(row.id)),
    }))
    .filter((group) => group.rows.length > 0);

  return (
    <>
      <tr>
        <td
          colSpan={columnCount + 1}
          className="border-t border-[#E2E8F0] bg-[#F5F7FB] px-3 py-2 dark:border-border dark:bg-muted/30"
        >
          <button
            type="button"
            onClick={onToggle}
            className="inline-flex items-center gap-2 text-left text-xs font-semibold uppercase tracking-wide text-[#073D82] dark:text-primary"
          >
            <ChevronDown className={cn("h-4 w-4 transition", !open && "-rotate-90")} />
            <Layers className="h-3.5 w-3.5" />
            {section.title}
          </button>
        </td>
      </tr>
      {open
        ? groups.map((group) => {
          const Icon = group.icon;
          return (
            <FragmentGroup
              key={`${section.id}:${group.id}`}
              title={group.title}
              icon={Icon}
              rows={group.rows}
              columnCount={columnCount}
            />
          );
        })
        : null}
    </>
  );
}

function FragmentGroup({
  title,
  icon: Icon,
  rows,
  columnCount,
}: {
  title: string;
  icon: typeof Layers;
  rows: CompareSection["rows"];
  columnCount: number;
}) {
  return (
    <>
      <tr>
        <td
          colSpan={columnCount + 1}
          className="border-t border-[#E2E8F0]/80 bg-white px-3 py-2 text-[11px] font-semibold text-[#64748B] dark:border-border dark:bg-card"
        >
          <span className="inline-flex items-center gap-1.5">
            <Icon className="h-3.5 w-3.5 text-[#0754B8]" />
            {title}
          </span>
        </td>
      </tr>
      {rows.map((row, index) => (
        <tr key={row.id} className={cn("align-top", index % 2 === 1 && "bg-[#F5F7FB]/70 dark:bg-muted/10")}>
          <td className="sticky left-0 z-10 w-[11rem] max-w-[11rem] border-t border-[#E2E8F0]/70 bg-inherit px-3 py-2.5 text-xs font-medium text-[#64748B] dark:border-border">
            {row.label}
          </td>
          {row.cells.map((cell, cellIndex) => (
            <td key={`${row.id}:${cellIndex}`} className="min-w-0 border-t border-l border-[#E2E8F0]/70 px-3 py-2.5 dark:border-border">
              <CellView cell={cell} supportRow={row.id.endsWith(":support")} />
            </td>
          ))}
        </tr>
      ))}
    </>
  );
}
