import { useNavigate } from "react-router-dom";
import { useEffect, useMemo, useState } from "react";
import {
  Bookmark,
  GitCompare,
  LayoutGrid,
  List,
  Search,
  Users,
  X,
} from "lucide-react";
import { RecruiterWorkspaceShell } from "@/components/sijil/RecruiterWorkspaceShell";
import { SkeletonBlock } from "@/components/sijil/SkeletonLoader";
import { EmptyState } from "@/components/sijil/EmptyState";
import { RecruiterCandidateCard } from "@/components/recruiter/RecruiterCandidateCard";
import { CandidateAvatar } from "@/components/recruiter/CandidateAvatar";
import {
  readRecruiterShortlist,
  writeRecruiterShortlist,
  RecruiterRecentActivity,
  RecruiterUpcomingInterviews,
} from "@/components/recruiter/RecruiterDashboardPanels";
import { displayRecruiterSkillName } from "@/components/recruiter/RecruiterSkillEvidence";
import { useCandidates } from "@/hooks/useCandidates";
import {
  candidateHasEvidenceSource,
  type DisclosedEvidenceSourceId,
} from "@/lib/recruiter-directory-evidence";
import { cn } from "@/lib/utils";
import { listInterviewsApi } from "@/services/api/interview.api";
import {
  deleteShortlist,
  listShortlist,
  saveShortlist,
} from "@/services/api/recruiter-workspace.api";
import type { ScheduledInterviewView } from "@/lib/interview";
import type { CandidateView } from "@/lib/db/candidates";

type SortOption = "recent" | "name";
type EvidenceFilter = "all" | DisclosedEvidenceSourceId;

const MAX_COMPARE = 3;

function DirectoryLoadingSkeleton() {
  return (
    <div className="space-y-5 pb-6" aria-busy="true" aria-label="Loading talent directory">
      <div className="space-y-2">
        <SkeletonBlock className="h-8 w-52" />
        <SkeletonBlock className="h-4 w-96 max-w-full" />
      </div>
      <SkeletonBlock className="h-11 w-full rounded-xl" />
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {Array.from({ length: 6 }).map((_, index) => (
          <SkeletonBlock key={index} className="h-52 rounded-2xl" />
        ))}
      </div>
    </div>
  );
}

export default function RecruiterSearch() {
  const navigate = useNavigate();
  const { candidates, loading, error, refresh } = useCandidates();
  const [interviews, setInterviews] = useState<ScheduledInterviewView[]>([]);
  const [query, setQuery] = useState("");
  const [skill, setSkill] = useState("all");
  const [evidenceSource, setEvidenceSource] = useState<EvidenceFilter>("all");
  const [shortlistedOnly, setShortlistedOnly] = useState(false);
  const [sort, setSort] = useState<SortOption>("recent");
  const [layout, setLayout] = useState<"grid" | "list">("grid");
  const [page, setPage] = useState(1);
  const [shortlistMode, setShortlistMode] = useState<"account" | "browser" | "unknown">("unknown");
  const [selected, setSelected] = useState<string[]>(() => readRecruiterShortlist());
  const [updatingShortlist, setUpdatingShortlist] = useState(false);
  const [shortlistError, setShortlistError] = useState<string | null>(null);
  const [compareIds, setCompareIds] = useState<string[]>([]);

  useEffect(() => {
    let active = true;
    listInterviewsApi()
      .then((rows) => {
        if (active) setInterviews(rows);
      })
      .catch(() => {
        if (active) setInterviews([]);
      });
    listShortlist()
      .then((result) => {
        if (!active) return;
        if (result?.available) {
          setShortlistMode("account");
          setSelected(result.entries.map((entry) => entry.learnerUserId));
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

  const uniqueCandidates = useMemo(() => {
    const byId = new Map<string, CandidateView>();
    for (const candidate of candidates) {
      if (!byId.has(candidate.id)) byId.set(candidate.id, candidate);
    }
    return [...byId.values()];
  }, [candidates]);

  const skills = useMemo(() => {
    const values = new Set<string>();
    for (const candidate of uniqueCandidates) {
      for (const item of [...(candidate.verifiedSkills ?? []), ...(candidate.searchableSkills ?? [])]) {
        const trimmed = item.trim().toLowerCase();
        if (trimmed) values.add(trimmed);
      }
    }
    return [...values].sort();
  }, [uniqueCandidates]);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return uniqueCandidates
      .filter((candidate) => {
        if (shortlistedOnly && !selected.includes(candidate.id)) return false;
        if (!candidateHasEvidenceSource(candidate, evidenceSource)) return false;

        if (skill !== "all") {
          const skillsList = [
            ...(candidate.verifiedSkills ?? []),
            ...(candidate.searchableSkills ?? []),
            candidate.topSkill,
          ];
          if (!skillsList.some((item) => item?.trim().toLowerCase() === skill)) return false;
        }

        if (!needle) return true;
        const haystack = [
          candidate.name,
          candidate.topSkill,
          candidate.careerGoal,
          candidate.institution,
          ...(candidate.searchableSkills ?? []),
          ...(candidate.verifiedSkills ?? []),
        ]
          .join(" ")
          .toLowerCase();
        return haystack.includes(needle);
      })
      .sort((left, right) => {
        if (sort === "name") return left.name.localeCompare(right.name);
        return Date.parse(right.sharedAt ?? "") - Date.parse(left.sharedAt ?? "")
          || left.name.localeCompare(right.name);
      });
  }, [uniqueCandidates, query, skill, evidenceSource, shortlistedOnly, selected, sort]);

  const pageSize = 9;
  const pageCount = Math.max(1, Math.ceil(visible.length / pageSize));
  const safePage = Math.min(page, pageCount);
  const pageItems = visible.slice((safePage - 1) * pageSize, safePage * pageSize);

  const activeFilters = useMemo(() => {
    const chips: { key: string; label: string; clear: () => void }[] = [];
    if (query.trim()) {
      chips.push({
        key: "query",
        label: `Search: ${query.trim()}`,
        clear: () => { setQuery(""); setPage(1); },
      });
    }
    if (skill !== "all") {
      chips.push({
        key: "skill",
        label: displayRecruiterSkillName(skill),
        clear: () => { setSkill("all"); setPage(1); },
      });
    }
    if (evidenceSource !== "all") {
      const labels: Record<DisclosedEvidenceSourceId, string> = {
        github: "GitHub",
        moodle: "Moodle",
        practical: "Practical Assessment",
        peer: "Peer Review",
      };
      chips.push({
        key: "evidence",
        label: labels[evidenceSource],
        clear: () => { setEvidenceSource("all"); setPage(1); },
      });
    }
    if (shortlistedOnly) {
      chips.push({
        key: "shortlist",
        label: "Shortlisted",
        clear: () => { setShortlistedOnly(false); setPage(1); },
      });
    }
    return chips;
  }, [query, skill, evidenceSource, shortlistedOnly]);

  const clearFilters = () => {
    setQuery("");
    setSkill("all");
    setEvidenceSource("all");
    setShortlistedOnly(false);
    setSort("recent");
    setPage(1);
  };

  const toggleShortlist = (id: string) => {
    if (updatingShortlist || shortlistMode === "unknown") return;
    setShortlistError(null);
    const current = selected;
    const next = current.includes(id)
      ? current.filter((item) => item !== id)
      : current.length >= 4
        ? current
        : [...current, id];
    if (next.length === current.length) {
      setShortlistError("You can shortlist up to four candidates.");
      return;
    }
    setSelected(next);
    writeRecruiterShortlist(next);
    if (shortlistMode === "account") {
      setUpdatingShortlist(true);
      const action = current.includes(id) ? deleteShortlist(id) : saveShortlist(id);
      void action
        .catch(() => {
          setSelected(current);
          writeRecruiterShortlist(current);
          setShortlistError("Could not update shortlist.");
        })
        .finally(() => setUpdatingShortlist(false));
    }
  };

  const toggleCompare = (id: string) => {
    setCompareIds((current) => {
      if (current.includes(id)) return current.filter((item) => item !== id);
      if (current.length >= MAX_COMPARE) return current;
      return [...current, id];
    });
  };

  const compareCandidates = useMemo(
    () => compareIds
      .map((id) => uniqueCandidates.find((candidate) => candidate.id === id))
      .filter((candidate): candidate is CandidateView => Boolean(candidate)),
    [uniqueCandidates, compareIds],
  );

  if (loading) {
    return (
      <RecruiterWorkspaceShell>
        <DirectoryLoadingSkeleton />
      </RecruiterWorkspaceShell>
    );
  }

  return (
    <RecruiterWorkspaceShell>
      <div className={cn("space-y-5 pb-6", compareIds.length > 0 && "pb-28")}>
        <header className="space-y-1.5">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h1 className="scroll-mt-20 text-2xl font-semibold tracking-tight text-[#0F172A] dark:text-foreground">
                Discover Talent
              </h1>
              <p className="mt-1 max-w-2xl text-sm text-[#64748B] dark:text-muted-foreground">
                Discover candidates through shared competency credentials and supporting evidence.
              </p>
            </div>
            <p className="rounded-full border border-[#E2E8F0] bg-white px-3 py-1.5 text-xs font-semibold text-[#0F172A] dark:border-border dark:bg-card dark:text-foreground">
              {uniqueCandidates.length}{" "}
              {uniqueCandidates.length === 1 ? "candidate available" : "candidates available"}
            </p>
          </div>
        </header>

        <section id="recruiter-directory" className="space-y-3">
          <div className="rounded-2xl border border-[#E2E8F0] bg-white p-3 shadow-[0_1px_2px_rgba(15,23,42,0.04)] dark:border-border dark:bg-card">
            <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center">
              <div className="relative min-w-0 flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]" />
                <input
                  value={query}
                  onChange={(event) => {
                    setQuery(event.target.value);
                    setPage(1);
                  }}
                  placeholder="Search by candidate name or competency"
                  className="h-10 w-full rounded-xl border border-[#E2E8F0] bg-[#F5F7FB] pl-9 pr-3 text-sm text-[#0F172A] outline-none transition focus-visible:ring-2 focus-visible:ring-[#0754B8] dark:border-border dark:bg-background dark:text-foreground"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="Filter by competency"
                  className="h-10 max-w-[160px] rounded-xl border border-[#E2E8F0] bg-[#F5F7FB] px-2.5 text-xs font-medium text-[#0F172A] outline-none focus-visible:ring-2 focus-visible:ring-[#0754B8] dark:border-border dark:bg-background dark:text-foreground"
                  value={skill}
                  onChange={(event) => {
                    setSkill(event.target.value);
                    setPage(1);
                  }}
                >
                  <option value="all">All competencies</option>
                  {skills.map((item) => (
                    <option key={item} value={item}>
                      {displayRecruiterSkillName(item)}
                    </option>
                  ))}
                </select>

                <select
                  aria-label="Filter by evidence source"
                  className="h-10 max-w-[170px] rounded-xl border border-[#E2E8F0] bg-[#F5F7FB] px-2.5 text-xs font-medium text-[#0F172A] outline-none focus-visible:ring-2 focus-visible:ring-[#0754B8] dark:border-border dark:bg-background dark:text-foreground"
                  value={evidenceSource}
                  onChange={(event) => {
                    setEvidenceSource(event.target.value as EvidenceFilter);
                    setPage(1);
                  }}
                >
                  <option value="all">All evidence sources</option>
                  <option value="github">GitHub</option>
                  <option value="moodle">Moodle</option>
                  <option value="practical">Practical Assessment</option>
                  <option value="peer">Peer Review</option>
                </select>

                <button
                  type="button"
                  aria-pressed={shortlistedOnly}
                  onClick={() => {
                    setShortlistedOnly((value) => !value);
                    setPage(1);
                  }}
                  className={cn(
                    "inline-flex h-10 items-center gap-1.5 rounded-xl border px-3 text-xs font-medium transition",
                    shortlistedOnly
                      ? "border-[#0754B8]/40 bg-[#0754B8]/5 text-[#0754B8]"
                      : "border-[#E2E8F0] bg-[#F5F7FB] text-[#0F172A] hover:bg-white dark:border-border dark:bg-background dark:text-foreground",
                  )}
                >
                  <Bookmark className={cn("h-3.5 w-3.5", shortlistedOnly && "fill-current")} />
                  Shortlisted
                </button>

                <select
                  aria-label="Sort candidates"
                  className="h-10 rounded-xl border border-[#E2E8F0] bg-[#F5F7FB] px-2.5 text-xs font-medium text-[#0F172A] outline-none focus-visible:ring-2 focus-visible:ring-[#0754B8] dark:border-border dark:bg-background dark:text-foreground"
                  value={sort}
                  onChange={(event) => setSort(event.target.value as SortOption)}
                >
                  <option value="recent">Recently shared</option>
                  <option value="name">Candidate name</option>
                </select>

                <div className="ml-auto flex items-center rounded-xl border border-[#E2E8F0] bg-[#F5F7FB] p-0.5 dark:border-border dark:bg-background">
                  <button
                    type="button"
                    aria-label="Grid view"
                    aria-pressed={layout === "grid"}
                    onClick={() => setLayout("grid")}
                    className={cn(
                      "inline-flex h-8 w-8 items-center justify-center rounded-lg transition",
                      layout === "grid"
                        ? "bg-white text-[#0754B8] shadow-sm dark:bg-card"
                        : "text-[#64748B] hover:text-[#0754B8]",
                    )}
                  >
                    <LayoutGrid className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    aria-label="List view"
                    aria-pressed={layout === "list"}
                    onClick={() => setLayout("list")}
                    className={cn(
                      "inline-flex h-8 w-8 items-center justify-center rounded-lg transition",
                      layout === "list"
                        ? "bg-white text-[#0754B8] shadow-sm dark:bg-card"
                        : "text-[#64748B] hover:text-[#0754B8]",
                    )}
                  >
                    <List className="h-4 w-4" />
                  </button>
                </div>
              </div>
            </div>
          </div>

          {(activeFilters.length > 0 || shortlistError) && (
            <div className="flex flex-wrap items-center gap-2">
              {activeFilters.map((chip) => (
                <button
                  key={chip.key}
                  type="button"
                  onClick={chip.clear}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[#0754B8]/20 bg-[#0754B8]/5 px-2.5 py-1 text-[11px] font-medium text-[#0754B8]"
                >
                  {chip.label}
                  <X className="h-3 w-3" />
                </button>
              ))}
              {activeFilters.length > 0 ? (
                <button
                  type="button"
                  onClick={clearFilters}
                  className="text-[11px] font-semibold text-[#64748B] underline-offset-2 hover:text-[#0F172A] hover:underline"
                >
                  Clear filters
                </button>
              ) : null}
              {shortlistError ? (
                <p className="text-[11px] font-medium text-amber-700 dark:text-amber-300">{shortlistError}</p>
              ) : null}
            </div>
          )}

          <p className="text-xs text-[#64748B] dark:text-muted-foreground">
            Showing{" "}
            <span className="font-semibold text-[#0F172A] dark:text-foreground">{visible.length}</span>
            {" "}
            of {uniqueCandidates.length}
          </p>

          <div
            className={
              layout === "grid"
                ? "grid w-full auto-rows-fr gap-4 md:grid-cols-2 xl:grid-cols-3"
                : "space-y-3"
            }
          >
            {error ? (
              <div className="md:col-span-2 xl:col-span-3">
                <EmptyState
                  icon={Users}
                  title="Could not load candidates"
                  description={error}
                  action={{ label: "Try again", onClick: () => void refresh() }}
                />
              </div>
            ) : null}

            {!error && visible.length === 0 ? (
              <div className="md:col-span-2 xl:col-span-3">
                <EmptyState
                  icon={Users}
                  title={uniqueCandidates.length === 0 ? "No shared profiles yet" : "No matching candidates"}
                  description={
                    uniqueCandidates.length === 0
                      ? "Learners appear here after they share with your account or with all SIJIL recruiters. A public link does not add them."
                      : "Try adjusting search, competency, evidence source, or shortlist filters."
                  }
                  action={
                    uniqueCandidates.length > 0
                      ? { label: "Clear filters", onClick: clearFilters }
                      : undefined
                  }
                />
              </div>
            ) : null}

            {pageItems.map((learner) => (
              <RecruiterCandidateCard
                key={learner.id}
                candidate={learner}
                embedded
                layout={layout === "list" ? "list" : "card"}
                shortlisted={selected.includes(learner.id)}
                shortlistDisabled={updatingShortlist || shortlistMode === "unknown"}
                onToggleShortlist={() => toggleShortlist(learner.id)}
                compareSelected={compareIds.includes(learner.id)}
                compareDisabled={compareIds.length >= MAX_COMPARE}
                onToggleCompare={() => toggleCompare(learner.id)}
                onOpenSummary={() => navigate(`/recruiter/candidate/${learner.id}`)}
              />
            ))}
          </div>

          {pageCount > 1 ? (
            <div className="flex items-center justify-between text-xs text-[#64748B]">
              <span>
                Page {safePage} of {pageCount}
              </span>
              <div className="flex gap-2">
                <button
                  type="button"
                  className="rounded-xl border border-[#E2E8F0] bg-white px-3 py-1.5 font-medium text-[#0F172A] disabled:opacity-40 dark:border-border dark:bg-card dark:text-foreground"
                  disabled={safePage === 1}
                  onClick={() => setPage(safePage - 1)}
                >
                  Previous
                </button>
                <button
                  type="button"
                  className="rounded-xl border border-[#E2E8F0] bg-white px-3 py-1.5 font-medium text-[#0F172A] disabled:opacity-40 dark:border-border dark:bg-card dark:text-foreground"
                  disabled={safePage === pageCount}
                  onClick={() => setPage(safePage + 1)}
                >
                  Next
                </button>
              </div>
            </div>
          ) : null}
        </section>

        <div className="grid gap-3 pt-1 lg:grid-cols-2">
          <RecruiterUpcomingInterviews
            interviews={interviews}
            onOpen={(id) => navigate(`/recruiter/candidate/${id}`)}
          />
          <RecruiterRecentActivity candidates={uniqueCandidates} interviews={interviews} />
        </div>
      </div>

      {compareIds.length > 0 ? (
        <div className="sticky bottom-3 z-30 mx-auto w-full max-w-4xl rounded-2xl border border-[#0754B8]/25 bg-white/95 px-4 py-3 shadow-[0_12px_40px_rgba(7,61,130,0.14)] backdrop-blur supports-[backdrop-filter]:bg-white/90 dark:border-primary/30 dark:bg-card/95">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              {compareCandidates.map((candidate) => (
                <span
                  key={candidate.id}
                  className="inline-flex max-w-[200px] items-center gap-2 rounded-full border border-[#E2E8F0] bg-[#F5F7FB] py-1 pl-1 pr-2 text-[11px] font-medium dark:border-border dark:bg-muted/40"
                >
                  <CandidateAvatar
                    name={candidate.name}
                    avatarUrl={candidate.avatarUrl}
                    className="h-6 w-6 ring-0 text-[9px]"
                  />
                  <span className="truncate text-[#0F172A] dark:text-foreground">{candidate.name}</span>
                  <button
                    type="button"
                    aria-label={`Remove ${candidate.name} from compare`}
                    className="rounded-full p-0.5 text-[#64748B] hover:bg-white hover:text-[#0F172A] dark:hover:bg-card"
                    onClick={() => toggleCompare(candidate.id)}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
              <button
                type="button"
                className="text-[11px] font-semibold text-[#64748B] underline-offset-2 hover:text-[#0F172A] hover:underline"
                onClick={() => setCompareIds([])}
              >
                Clear All
              </button>
            </div>
            <button
              type="button"
              disabled={compareIds.length < 2}
              className={cn(
                "inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-xl px-4 text-xs font-semibold transition",
                compareIds.length >= 2
                  ? "bg-[#0754B8] text-white hover:bg-[#073D82]"
                  : "cursor-not-allowed bg-[#E2E8F0] text-[#64748B]",
              )}
              onClick={() => navigate(`/recruiter/compare?ids=${compareIds.join(",")}`)}
            >
              <GitCompare className="h-3.5 w-3.5" />
              Compare Candidates ({compareIds.length}/{MAX_COMPARE})
            </button>
          </div>
        </div>
      ) : null}
    </RecruiterWorkspaceShell>
  );
}
