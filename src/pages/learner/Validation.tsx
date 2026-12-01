import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { LearnerWorkspaceShell } from "@/components/sijil/LearnerWorkspaceShell";
import { PageSkeleton } from "@/components/sijil/SkeletonLoader";
import {
  ValidationEmptyState,
  ValidationFooter,
  ValidationListHero,
  ValidationTrailCard,
} from "@/components/validation/ValidationPagePanels";
import { useDeclaredSkills } from "@/hooks/useLearnerData";
import {
  buildAllValidationSummaries,
  createFallbackValidationSummary,
  type ValidationSummary,
} from "@/lib/db/validation";
import { useAuth } from "@/hooks/useAuth";

export default function Validation() {
  const navigate = useNavigate();
  const { skillId } = useParams<{ skillId?: string }>();
  const { user } = useAuth();
  const { skills, loading: skillsLoading } = useDeclaredSkills();
  const [result, setResult] = useState<{ userId: string; summaries: ValidationSummary[] } | null>(null);
  const [loading, setLoading] = useState(true);

  // Keep deep links working, but this screen is a non-clickable progress overview.
  useEffect(() => {
    if (skillId) {
      navigate("/learner/validation", { replace: true });
    }
  }, [skillId, navigate]);

  useEffect(() => {
    if (!user) {
      setResult(null);
      setLoading(false);
      return;
    }
    if (skills.length === 0) {
      setResult(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    let refreshing = false;
    const refresh = () => {
      if (refreshing || document.visibilityState === "hidden") return;
      refreshing = true;
      void buildAllValidationSummaries(user.id, skills, { includeAssessmentProgress: true })
      .then((summaries) => {
        if (!cancelled) setResult({ userId: user.id, summaries });
      })
      .finally(() => {
        refreshing = false;
        if (!cancelled) setLoading(false);
      });
    };
    refresh();
    const timer = window.setInterval(refresh, 15_000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [user, skills]);

  const listSummaries = useMemo(
    () => (result && result.userId === user?.id ? result.summaries : skills.map(createFallbackValidationSummary)),
    [result, skills, user?.id],
  );

  if (skillsLoading || loading) {
    return (
      <LearnerWorkspaceShell variant="dashboard">
        <PageSkeleton rows={4} />
      </LearnerWorkspaceShell>
    );
  }

  return (
    <LearnerWorkspaceShell variant="dashboard">
      <ValidationListHero competencyCount={skills.length} />

      {skills.length === 0 ? (
        <ValidationEmptyState onGoProfile={() => navigate("/learner/profile")} />
      ) : (
        <div className="space-y-4">
          {listSummaries.map((summary, index) => (
            <ValidationTrailCard
              key={summary.skillId}
              summary={summary}
              index={index}
            />
          ))}
        </div>
      )}

      <ValidationFooter />
    </LearnerWorkspaceShell>
  );
}
