import { useCallback, useEffect, useState } from "react";
import { applyCandidateCardFields, fetchCandidateCardFieldsByIds, type CandidateView } from "@/lib/db/candidates";
import { apiRequest, isApiEnabled } from "@/services/api/client";
import { getCandidateProfileFieldsApi } from "@/services/api/recruiter.api";
import type { CandidateSkill } from "@/lib/sijil-data";
import { formatSupabaseError } from "@/lib/utils";

export function useCandidates() {
  const [candidates, setCandidates] = useState<CandidateView[]>([]);
  const [candidateSkills, setCandidateSkills] = useState<Record<string, CandidateSkill[]>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async (options?: { silent?: boolean }) => {
    if (!options?.silent) setLoading(true);
    setError(null);
    try {
      const candidates = await apiRequest<CandidateView[]>("/recruiter/search");

      const cardFields = new Map<string, Pick<CandidateView, "avatarUrl" | "skillsSummary" | "careerGoal">>();
      const ids = candidates.map((candidate) => candidate.id);

      if (isApiEnabled()) {
        try {
          const fromApi = await getCandidateProfileFieldsApi(ids);
          if (fromApi) {
            for (const [id, fields] of Object.entries(fromApi)) {
              cardFields.set(id, fields);
            }
          }
        } catch {
          // fall through to Supabase enrichment
        }
      }

      if (cardFields.size === 0) {
        const fromSupabase = await fetchCandidateCardFieldsByIds(ids);
        for (const [id, fields] of fromSupabase.entries()) {
          cardFields.set(id, fields);
        }
      }

      const visibleCandidates = applyCandidateCardFields(candidates, cardFields)
        .filter((candidate) => (candidate.credentialCount ?? 0) > 0);

      setCandidates(visibleCandidates);
    } catch (err) {
      setCandidates([]);
      setCandidateSkills({});
      setError(formatSupabaseError(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  useEffect(() => {
    const timer = window.setInterval(() => { void refresh({ silent: true }); }, 20_000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  return { candidates, candidateSkills, loading, error, refresh };
}
