import {
  Bookmark,
  ClipboardCheck,
  FileText,
  Github,
  GraduationCap,
  UsersRound,
  Wallet,
} from "lucide-react";

import { Checkbox } from "@/components/ui/checkbox";
import { CandidateAvatar } from "@/components/recruiter/CandidateAvatar";
import { displayRecruiterSkillName } from "@/components/recruiter/RecruiterSkillEvidence";
import type { CandidateView } from "@/lib/db/candidates";
import {
  disclosedEvidenceSources,
  type DisclosedEvidenceSourceId,
} from "@/lib/recruiter-directory-evidence";
import { getEvidenceStats } from "@/lib/recruiter-evidence";
import { cn } from "@/lib/utils";

export type RecruiterCandidateCardCandidate = CandidateView;

type RecruiterCandidateCardProps = {
  candidate: RecruiterCandidateCardCandidate;
  selected?: boolean;
  onSelectedChange?: () => void;
  onOpenSummary: () => void;
  embedded?: boolean;
  className?: string;
  layout?: "card" | "list";
  shortlisted?: boolean;
  onToggleShortlist?: () => void;
  shortlistDisabled?: boolean;
  compareSelected?: boolean;
  onToggleCompare?: () => void;
  compareDisabled?: boolean;
};

const SOURCE_ICON: Record<DisclosedEvidenceSourceId, typeof Github> = {
  github: Github,
  moodle: GraduationCap,
  practical: ClipboardCheck,
  peer: UsersRound,
};

function campusName(value: string | null | undefined) {
  const name = value?.trim();
  if (!name || name === "—") return null;
  return name;
}

function skillChips(candidate: CandidateView): { visible: string[]; extra: number } {
  const names = [
    ...(candidate.verifiedSkills ?? []),
    ...(candidate.searchableSkills ?? []),
    candidate.topSkill,
  ].filter((name): name is string => Boolean(name && name !== "—"));
  const seen = new Set<string>();
  const chips: string[] = [];
  for (const name of names) {
    const display = displayRecruiterSkillName(name);
    const key = display.toLowerCase();
    if (seen.has(key) || display.length > 28) continue;
    seen.add(key);
    chips.push(display);
  }
  return { visible: chips.slice(0, 4), extra: Math.max(0, chips.length - 4) };
}

export function RecruiterCandidateCard({
  candidate,
  selected = false,
  onSelectedChange,
  onOpenSummary,
  embedded = false,
  className,
  layout = "card",
  shortlisted = false,
  onToggleShortlist,
  shortlistDisabled = false,
  compareSelected = false,
  onToggleCompare,
  compareDisabled = false,
}: RecruiterCandidateCardProps) {
  const { visible, extra } = skillChips(candidate);
  const careerGoal = candidate.careerGoal?.trim();
  const campus = campusName(candidate.institution);
  const headline = careerGoal || campus;
  const evidenceStats = getEvidenceStats(candidate);
  const credentialCount = evidenceStats.credentials || candidate.credentialCount || 0;
  const evidenceDisclosed = evidenceStats.evidenceTotal > 0;
  const evidenceSources = disclosedEvidenceSources(candidate);
  const isList = layout === "list";
  const highlighted = selected || compareSelected;
  const compareControl = onToggleCompare || onSelectedChange;
  const compareChecked = onToggleCompare ? compareSelected : selected;
  const compareDisabledState = onToggleCompare
    ? compareDisabled && !compareSelected
    : false;

  const handleCompareToggle = () => {
    if (onToggleCompare) onToggleCompare();
    else onSelectedChange?.();
  };

  return (
    <article
      onClick={onOpenSummary}
      className={cn(
        "group cursor-pointer border bg-white transition duration-200 dark:bg-card",
        "border-[#E2E8F0] dark:border-border",
        embedded
          ? "rounded-2xl shadow-[0_1px_2px_rgba(15,23,42,0.04)] hover:border-[#0754B8]/35 hover:shadow-[0_8px_24px_rgba(7,61,130,0.08)]"
          : "learner-stat-card rounded-2xl hover:border-[#0754B8]/25",
        highlighted && "border-[#0754B8]/55 bg-[#F5F7FB] dark:bg-primary/10",
        isList
          ? "flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between"
          : "flex h-full w-full min-w-0 flex-col p-4",
        className,
      )}
    >
      <div className={cn("flex min-w-0 items-start gap-3", isList && "flex-1")}>
        {compareControl ? (
          <div
            className="pt-1"
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => event.stopPropagation()}
          >
            <Checkbox
              checked={compareChecked}
              disabled={compareDisabledState}
              onCheckedChange={() => handleCompareToggle()}
              aria-label={compareChecked ? "Remove from compare" : "Select to compare"}
              className="h-4 w-4 rounded border-[#0754B8] data-[state=checked]:bg-[#0754B8]"
            />
          </div>
        ) : null}

        <CandidateAvatar
          name={candidate.name}
          avatarUrl={candidate.avatarUrl}
          className="h-11 w-11 ring-1 ring-[#E2E8F0] dark:ring-border"
        />

        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <h3 className="truncate text-[15px] font-semibold leading-snug tracking-tight text-[#0F172A] dark:text-foreground">
                {candidate.name}
              </h3>
              {headline ? (
                <p className="mt-0.5 line-clamp-1 text-xs leading-snug text-[#64748B] dark:text-muted-foreground">
                  {headline}
                </p>
              ) : null}
            </div>
            {onToggleShortlist ? (
              <button
                type="button"
                aria-label={shortlisted ? "Remove from shortlist" : "Add to shortlist"}
                aria-pressed={shortlisted}
                disabled={shortlistDisabled}
                onClick={(event) => {
                  event.stopPropagation();
                  onToggleShortlist();
                }}
                className={cn(
                  "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition",
                  shortlisted
                    ? "bg-[#0754B8]/10 text-[#0754B8]"
                    : "text-[#64748B] hover:bg-[#F5F7FB] hover:text-[#0754B8] dark:hover:bg-muted",
                  shortlistDisabled && "cursor-not-allowed opacity-50",
                )}
              >
                <Bookmark className={cn("h-4 w-4", shortlisted && "fill-current")} />
              </button>
            ) : null}
          </div>

          {visible.length > 0 ? (
            <div className="mt-2.5 flex flex-wrap gap-1.5">
              {visible.map((chip) => (
                <span
                  key={chip}
                  className="rounded-md border border-[#E2E8F0] bg-[#F5F7FB] px-2 py-0.5 text-[11px] font-medium text-[#0F172A]/80 dark:border-border dark:bg-muted/40 dark:text-foreground/80"
                >
                  {chip}
                </span>
              ))}
              {extra > 0 ? (
                <span className="rounded-md border border-[#E2E8F0] bg-[#F5F7FB] px-2 py-0.5 text-[11px] font-medium text-[#64748B] dark:border-border dark:bg-muted/40">
                  +{extra}
                </span>
              ) : null}
            </div>
          ) : null}

          <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#64748B] dark:text-muted-foreground">
            <span className="inline-flex items-center gap-1">
              <Wallet className="h-3.5 w-3.5 text-[#0754B8]" aria-hidden />
              <span className="font-semibold text-[#0F172A] dark:text-foreground">{credentialCount}</span>
              {" "}credential{credentialCount === 1 ? "" : "s"}
            </span>
            {evidenceDisclosed ? (
              <span className="inline-flex items-center gap-1">
                <FileText className="h-3.5 w-3.5 text-[#0754B8]/80" aria-hidden />
                <span className="font-semibold text-[#0F172A] dark:text-foreground">{evidenceStats.evidenceTotal}</span>
                {" "}evidence
              </span>
            ) : null}
          </div>

          {evidenceSources.length > 0 ? (
            <div className="mt-2.5 flex flex-wrap items-center gap-1.5" aria-label="Disclosed evidence sources">
              {evidenceSources.map((source) => {
                const Icon = SOURCE_ICON[source.id];
                return (
                  <span
                    key={source.id}
                    title={source.label}
                    className="inline-flex h-7 items-center gap-1 rounded-md border border-[#E2E8F0] bg-white px-1.5 text-[10px] font-medium text-[#64748B] dark:border-border dark:bg-card dark:text-muted-foreground"
                  >
                    <Icon className="h-3.5 w-3.5 text-[#073D82] dark:text-primary" aria-hidden />
                    <span className="sr-only sm:not-sr-only sm:inline">{source.label === "Practical Assessment" ? "Practical" : source.label}</span>
                  </span>
                );
              })}
            </div>
          ) : null}
        </div>
      </div>

      <div className={cn(isList ? "sm:shrink-0 sm:self-center" : "mt-auto pt-3")}>
        <button
          type="button"
          className="inline-flex h-9 w-full items-center justify-center rounded-xl bg-[#0754B8] px-3 text-xs font-semibold text-white transition hover:bg-[#073D82] sm:w-auto sm:min-w-[7.5rem]"
          onClick={(event) => {
            event.stopPropagation();
            onOpenSummary();
          }}
        >
          View Profile
        </button>
      </div>
    </article>
  );
}
