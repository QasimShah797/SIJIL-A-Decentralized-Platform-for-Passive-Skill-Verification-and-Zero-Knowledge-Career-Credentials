import type { CandidateView } from "@/lib/db/candidates";

export type DisclosedEvidenceSourceId = "github" | "moodle" | "practical" | "peer";

export type DisclosedEvidenceSource = {
  id: DisclosedEvidenceSourceId;
  label: string;
};

/**
 * Evidence sources a learner has actually disclosed on directory cards.
 * Never invents sources from empty/zero placeholders.
 */
export function disclosedEvidenceSources(candidate: CandidateView): DisclosedEvidenceSource[] {
  const signals = candidate.skillEvidence ?? [];
  const sources: DisclosedEvidenceSource[] = [];
  const hasGithub = signals.some((row) => (row.githubRecords ?? 0) > 0);
  const hasMoodle = signals.some((row) => (row.lmsRecords ?? 0) > 0);
  const hasPractical = signals.some((row) => row.practicalTask && row.practicalTask !== "—");
  const hasPeer = signals.some((row) => (row.reviews ?? 0) > 0);

  if (hasGithub) sources.push({ id: "github", label: "GitHub" });
  if (hasMoodle) sources.push({ id: "moodle", label: "Moodle" });
  if (hasPractical) sources.push({ id: "practical", label: "Practical Assessment" });
  if (hasPeer) sources.push({ id: "peer", label: "Peer Review" });
  return sources;
}

export function candidateHasEvidenceSource(
  candidate: CandidateView,
  source: DisclosedEvidenceSourceId | "all",
): boolean {
  if (source === "all") return true;
  return disclosedEvidenceSources(candidate).some((item) => item.id === source);
}
