import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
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
} from "@/lib/db/validation";
import { useAuth } from "@/hooks/useAuth";

export default function Validation() {
  const navigate = useNavigate();
  const { skillId } = useParams<{ skillId?: string }>();
  const { user } = useAuth();
  const { skills, loading: skillsLoading } = useDeclaredSkills();
  const queryClient = useQueryClient();
  const userId = user?.id;
  const { data: summaries, isLoading } = useQuery({
    queryKey: ["competency-progress", userId, skills],
    queryFn: () => buildAllValidationSummaries(userId!, skills, { includeAssessmentProgress: true }),
    enabled: Boolean(userId && skills.length),
    refetchInterval: 15_000,
    refetchOnWindowFocus: "always",
  });

  // Keep deep links working, but this screen is a non-clickable progress overview.
  useEffect(() => {
    if (skillId) {
      navigate("/learner/validation", { replace: true });
    }
  }, [skillId, navigate]);

  useEffect(() => {
    if (!userId) return;
    const refresh = () => {
      void queryClient.invalidateQueries({ queryKey: ["competency-progress", userId] });
    };
    const channel = supabase.channel("competency-progress:" + userId);
    for (const [table, owner] of [
      ["peer_reviews", "learner_user_id"],
      ["moodle_feedback", "user_id"],
      ["lms_evidence", "user_id"],
      ["moodle_assignments", "user_id"],
      ["github_repos", "user_id"],
      ["skill_evidence_links", "user_id"],
    ]) {
      channel.on("postgres_changes", { event: "*", schema: "public", table, filter: owner + "=eq." + userId }, refresh);
    }
    channel.subscribe((status) => { if (status === "SUBSCRIBED") refresh(); });
    return () => { void supabase.removeChannel(channel); };
  }, [queryClient, userId]);

  const listSummaries = summaries ?? skills.map(createFallbackValidationSummary);

  if (skillsLoading || isLoading) {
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
