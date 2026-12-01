import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { LearnerWorkspaceShell } from "@/components/sijil/LearnerWorkspaceShell";
import { PageSkeleton } from "@/components/sijil/SkeletonLoader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Mail, Copy, Link as LinkIcon, ExternalLink, MessageSquare, Users, ClipboardList, Plus, Clock, CircleCheck, CalendarDays, Github, GraduationCap, Folder, Code2, Star, UserRoundPlus } from "lucide-react";
import {
  type PeerReview, type ProjectContributor,
  type ReviewInvitation,
} from "@/lib/sijil-data";
import { useAuth } from "@/hooks/useAuth";
import { isDeliverableContributorEmail } from "@/lib/contributor-email";
import { deliveryToast } from "@/lib/invite-delivery";
import { useDeclaredSkills } from "@/hooks/useLearnerData";
import {
  PeerReviewNextAction,
  PeerReviewsEmptySkills,
  PeerReviewsEmptyProjects,
  PeerReviewProjectToolbar,
  ReviewFeedToolbar,
  peerReviewInitials,
} from "@/components/peer-reviews/PeerReviewsPagePanels";
import { PeerReviewContributorsBoard } from "@/components/peer-reviews/PeerReviewContributorsBoard";
import {
  coverageFromRows,
  filterContributorRows,
  filterReviews,
  isStaleInvite,
  nextAction,
  type ContributorViewFilter,
  type ReviewSort,
} from "@/lib/peer-review-insights";
import { filterReviewsForDeclaredSkills, normalizeSkillName } from "@/lib/skill-review-filter";
import { fetchWalletCompetencyRecords, type WalletCompetencyRecordView } from "@/lib/db/wallet-competency-records";
import {
  loadPeerReviewPageData,
  buildContributorRows,
  contextRequestToInvitation,
  type PeerReviewProject,
  type ContextReviewRequestDisplay,
} from "@/lib/db/peer-review-page";
import {
  importExternalReviewsApi,
} from "@/services/api/reviews.api";
import {
  createPeerReviewInviteApi,
  getPeerReviewStatsApi,
  getPeerReviewContributorsApi,
  resendPeerReviewInvitationApi,
  type PeerReviewStatsApi,
} from "@/services/api/peer-review.api";
import { isApiEnabled } from "@/services/api/client";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "@/hooks/use-toast";

type InviteReviewer = {
  id?: string;
  name: string;
  githubUsername: string | null;
  role: ProjectContributor["role"];
};

function reviewPlatform(review: PeerReview) {
  return review.source === "LMS" ? "Moodle" : review.source;
}

function reviewDate(value: string) {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat("en-US", { dateStyle: "medium" }).format(date) : "";
}

function mergeUniqueReviews(
  ...groups: Array<Array<PeerReview | (PeerReview & Record<string, unknown>)>>
): PeerReview[] {
  const seen = new Set<string>();
  const merged: PeerReview[] = [];
  for (const group of groups) {
    for (const review of group) {
      const id = String(review.id ?? "");
      if (!id || seen.has(id)) continue;
      seen.add(id);
      merged.push(review);
    }
  }
  return merged;
}

function mapWalletRecordsToReviews(records: WalletCompetencyRecordView[]): PeerReview[] {
  return records.flatMap((record) => [
    ...(record.evidencePackage?.teacherFeedback ?? []).map((feedback: Record<string, unknown>, index: number) => ({
      id: String(`teacher-${feedback.id ?? feedback.evidence_record_id ?? feedback.moodle_assignment_id ?? index}`),
      reviewerName: "Teacher",
      reviewerRole: "Teacher" as const,
      comment: String(feedback.feedback_text ?? feedback.feedback ?? "Teacher feedback"),
      source: "LMS" as const,
      origin: "LMS Teacher" as const,
      skill: record.competencyName,
      date: String(feedback.reviewed_at ?? feedback.synced_at ?? ""),
      evidenceLabel: record.competencyName,
      imported: true,
      trustWeight: "Medium Trust" as const,
      contextStatus: "Context Verified" as const,
      rating: null,
    })),
    ...(record.evidencePackage?.github?.reviews ?? []).map((review: Record<string, unknown>, index: number) => ({
      id: String(`github-wallet-${review.id ?? index}`),
      reviewerName: String(review.comment_author ?? review.author ?? review.reviewer_name ?? "GitHub Reviewer"),
      reviewerRole: "Project Collaborator" as const,
      comment: String(review.comment_body ?? review.body ?? review.comment ?? review.review_text ?? "GitHub review"),
      source: "GitHub" as const,
      origin: "GitHub PR" as const,
      skill: record.competencyName,
      date: String(review.comment_created_at ?? review.created_at ?? ""),
      projectName: review.repository_name != null ? String(review.repository_name) : undefined,
      evidenceLabel: String(review.repository_name ?? review.repo_name ?? record.competencyName),
      imported: true,
      trustWeight: "Medium Trust" as const,
      contextStatus: "Context Verified" as const,
      rating: null,
    })),
  ]);
}

/** Contributor GitHub login only — never the repo owner / learner login. */
function contributorToInviteReviewer(
  contributor: ProjectContributor,
  learnerGithubLogin: string | null,
): InviteReviewer {
  const rawLogin =
    contributor.handle?.replace("@", "").trim()
    || null;
  const learnerLogin = learnerGithubLogin?.replace("@", "").trim().toLowerCase() || null;
  const loginLower = rawLogin?.toLowerCase() ?? null;
  const isLearnerLogin = Boolean(loginLower && learnerLogin && loginLower === learnerLogin);

  return {
    id: contributor.id,
    name: contributor.name,
    githubUsername: rawLogin && !isLearnerLogin ? rawLogin : null,
    role: contributor.role,
  };
}

function inviteDeliveryToast(
  status: string,
  _email: string,
  resend: boolean,
  skillName?: string,
  projectName?: string,
  delivery?: string | null,
): { title: string; description: string; variant?: "destructive" } {
  return deliveryToast({
    requestStatus: status,
    delivery,
    resend,
    skillName,
    projectName,
  });
}

export default function PeerReviewsPage() {
  const { user } = useAuth();
  return user ? <LearnerPeerReviews key={user.id} /> : null;
}

function LearnerPeerReviews() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { skills: declaredSkills, loading: skillsLoading } = useDeclaredSkills();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [projects, setProjects] = useState<PeerReviewProject[]>([]);
  const [reviews, setReviews] = useState<PeerReview[]>([]);
  const [legacyInvitations, setLegacyInvitations] = useState<ReviewInvitation[]>([]);
  const [contextRequests, setContextRequests] = useState<ContextReviewRequestDisplay[]>([]);

  const [apiStats, setApiStats] = useState<PeerReviewStatsApi | null>(null);

  const invitations = useMemo(
    () => [
      ...contextRequests.map(contextRequestToInvitation),
      ...legacyInvitations,
    ],
    [contextRequests, legacyInvitations],
  );

  const [selectedProjectId, setSelectedProjectId] = useState<string>("");
  const [contributorLookup, setContributorLookup] = useState<{
    projectId: string;
    contributors: ProjectContributor[] | null;
  } | null>(null);
  const selectedProject = useMemo(() => {
    const project = projects.find((p) => p.id === selectedProjectId);
    if (project?.source !== "GitHub" || !isApiEnabled()) return project;
    return {
      ...project,
      contributors: contributorLookup?.projectId === project.id ? contributorLookup.contributors ?? [] : [],
    };
  }, [contributorLookup, projects, selectedProjectId]);
  const [skillForProject, setSkillForProject] = useState<string>("");
  const [view, setView] = useState<"reviews" | "requests">("reviews");
  const [sourceFilter, setSourceFilter] = useState("All");
  const [reviewSearch, setReviewSearch] = useState("");
  const [reviewSort, setReviewSort] = useState<ReviewSort>("newest");
  const [contributorFilter, setContributorFilter] = useState<ContributorViewFilter>("all");
  const [bulkBusy, setBulkBusy] = useState(false);
  const [githubSyncing, setGithubSyncing] = useState(false);
  const loadGenRef = useRef(0);
  const walletReviewsRef = useRef<PeerReview[]>([]);
  const skillKey = declaredSkills.map((skill) => skill.id).join("|");
  const firstDeclaredSkillName = declaredSkills[0]?.name ?? "";

  const applyPageData = useCallback((
    data: {
      projects: PeerReviewProject[];
      reviews: PeerReview[];
      legacyInvitations: ReviewInvitation[];
      contextRequests: ContextReviewRequestDisplay[];
    },
    stats: PeerReviewStatsApi | null,
    extraReviews: PeerReview[] = [],
  ) => {
    const merged = mergeUniqueReviews(data.reviews, extraReviews);
    setProjects(data.projects);
    setReviews(merged);
    setLegacyInvitations(data.legacyInvitations);
    setContextRequests(data.contextRequests);
    if (stats) setApiStats(stats);
    setSelectedProjectId((current) =>
      data.projects.some((project) => project.id === current) ? current : data.projects[0]?.id ?? "",
    );
    setSkillForProject((current) =>
      current || data.projects[0]?.linkedSkills[0] || firstDeclaredSkillName || "",
    );
    return merged;
  }, [firstDeclaredSkillName]);

  const reload = useCallback(async (opts?: { silent?: boolean; skipGithub?: boolean }) => {
    if (!user?.id) return;
    const gen = ++loadGenRef.current;
    const userId = user.id;

    if (!opts?.silent) {
      setLoading(true);
      setLoadError("");
    }

    try {
      const [data, stats, githubConn] = await Promise.all([
        loadPeerReviewPageData(userId),
        isApiEnabled() ? getPeerReviewStatsApi().catch(() => null) : Promise.resolve(null),
        Promise.resolve(
          supabase
            .from("github_connections")
            .select("github_username")
            .eq("user_id", userId)
            .maybeSingle(),
        )
          .then(({ data: row }) => row?.github_username ?? null)
          .catch(() => null),
      ]);
      if (gen !== loadGenRef.current) return;

      applyPageData(data, stats, walletReviewsRef.current);
      setLearnerGithub(githubConn);
      setLoadError("");
      setLoading(false);


      if (!opts?.skipGithub) {
        void fetchWalletCompetencyRecords(userId)
          .then((evidenceReviews) => {
            if (gen !== loadGenRef.current) return;
            const walletReviews = mapWalletRecordsToReviews(evidenceReviews);
            walletReviewsRef.current = walletReviews;
            if (!walletReviews.length) return;
            setReviews((prev) => mergeUniqueReviews(prev, walletReviews));
          })
          .catch(() => undefined);
      }
    } catch (err) {
      if (gen !== loadGenRef.current) return;
      setLoading(false);
      setLoadError(err instanceof Error ? err.message : "Could not load peer reviews");
      throw new Error("load failed");
    }
  }, [applyPageData, user?.id]);

  useEffect(() => {
    if (!user?.id || skillsLoading) return;
    void reload().catch(() => {
      toast({
        title: "Could not load reviews",
        description: "Check that the backend is running and GitHub is connected on Integrations, then refresh.",
        variant: "destructive",
      });
    });
  }, [user?.id, skillsLoading, skillKey, reload]);

  useEffect(() => {
    if (selectedProject && !skillForProject) {
      setSkillForProject(selectedProject.linkedSkills[0] ?? declaredSkills[0]?.name ?? "");
    }
  }, [selectedProject, skillForProject, declaredSkills]);

  useEffect(() => {
    if (!selectedProjectId || !isApiEnabled()) return;
    let cancelled = false;
    setContributorLookup(null);
    getPeerReviewContributorsApi(selectedProjectId)
      .then((contributors) => {
        if (cancelled) return;
        setContributorLookup({
          projectId: selectedProjectId,
          contributors: contributors?.map((contributor) => ({
            ...contributor,
            role: contributor.role as ProjectContributor["role"],
          })) ?? null,
        });
      })
      .catch(() => {
        if (!cancelled) setContributorLookup({ projectId: selectedProjectId, contributors: null });
      });
    return () => { cancelled = true; };
  }, [selectedProjectId]);

  const contributorRows = useMemo(
    () => (selectedProject
      ? buildContributorRows(selectedProject, reviews, contextRequests, legacyInvitations)
      : []),
    [selectedProject, reviews, contextRequests, legacyInvitations],
  );

  const visibleContributorRows = useMemo(
    () => filterContributorRows(contributorRows, contributorFilter),
    [contributorRows, contributorFilter],
  );

  const coverage = useMemo(() => coverageFromRows(contributorRows), [contributorRows]);
  const insightAction = useMemo(
    () => nextAction(contributorRows, reviews, invitations),
    [contributorRows, reviews, invitations],
  );
  const [focusedReviewId, setFocusedReviewId] = useState<string | null>(null);

  const skillScopedReviews = useMemo(() => {
    // Moodle feedback belongs to the learner's courses, independently of the selected GitHub project.
    const moodle = reviews.filter((review) => review.source === "LMS");
    if (!skillForProject) return moodle;
    const selectedSkill = declaredSkills.find(
      (skill) => normalizeSkillName(skill.name) === normalizeSkillName(skillForProject),
    );
    if (selectedSkill) {
      return mergeUniqueReviews(filterReviewsForDeclaredSkills(reviews, [selectedSkill]), moodle);
    }
    const target = normalizeSkillName(skillForProject);
    return reviews.filter((review) => review.source === "LMS" || normalizeSkillName(review.skill) === target);
  }, [declaredSkills, reviews, skillForProject]);

  const visibleReviews = useMemo(
    () => filterReviews(skillScopedReviews, "all", "all", reviewSearch, reviewSort),
    [skillScopedReviews, reviewSearch, reviewSort],
  );

  const [inviteOpen, setInviteOpen] = useState(false);
  const [manualEmail, setManualEmail] = useState("");
  const [inviteResend, setInviteResend] = useState(false);
  const [inviteResendId, setInviteResendId] = useState<string | null>(null);
  const [inviteResendSource, setInviteResendSource] = useState<"peer" | "request" | "legacy">("peer");
  const [inviteContrib, setInviteContrib] = useState<ProjectContributor | null>(null);
  const [inviteSkill, setInviteSkill] = useState<string>(skillForProject);
  const [generatedLink, setGeneratedLink] = useState<string | null>(null);
  const [learnerGithub, setLearnerGithub] = useState<string | null>(null);
  const [sendingInviteId, setSendingInviteId] = useState<string | null>(null);
  const [selectedContributorIds, setSelectedContributorIds] = useState<string[]>([]);

  const selectedReviewer = useMemo(
    () => (inviteContrib ? contributorToInviteReviewer(inviteContrib, learnerGithub) : null),
    [inviteContrib, learnerGithub],
  );

  const openInvite = (c: ProjectContributor) => {
    setManualEmail("");
    setInviteResend(false);
    setInviteResendId(null);
    setInviteResendSource("peer");
    setInviteContrib(c);
    setInviteSkill(skillForProject);
    setGeneratedLink(null);
    setInviteOpen(true);
  };

  const openResendInvite = (c: ProjectContributor, projectId?: string) => {
    const targetProjectId = projectId ?? selectedProject?.id;
    const pendingInvite = invitations.find(
      (i) => i.projectId === targetProjectId
        && i.contributorId === c.id
        && i.status !== "Completed",
    );
    setInviteResend(true);
    setManualEmail(pendingInvite?.contributorEmail ?? "");
    setInviteResendId(pendingInvite?.id ?? null);
    setInviteResendSource(pendingInvite?.recordSource ?? "peer");
    setInviteContrib(c);
    setInviteSkill(pendingInvite?.skill ?? skillForProject);
    setGeneratedLink(null);
    setInviteOpen(true);
  };

  const resolveInviteSkill = (project: PeerReviewProject, skillName: string) => {
    const skillLink = project.skillLinks.find((s) => s.skillName === skillName)
      ?? project.skillLinks[0];
    const declaredSkill = declaredSkills.find((s) => s.name === skillName)
      ?? declaredSkills.find((s) => s.name === skillForProject);
    return {
      skillId: skillLink?.skillId ?? declaredSkill?.id ?? null,
      skillName: skillLink?.skillName ?? declaredSkill?.name ?? skillName,
    };
  };

  const resolveInvitationLink = (invitation: ReviewInvitation) => {
    if (invitation.reviewLink) return invitation.reviewLink;
    const ctx = contextRequests.find((r) => r.id === invitation.id);
    const token = invitation.token ?? ctx?.token;
    if (token) return `${window.location.origin}/review/request/${token}`;
    return `${window.location.origin}/review/${invitation.id}`;
  };

  const rememberSentInvite = (
    contributor: ProjectContributor,
    email: string,
    skillName: string,
    skillId: string | null,
    result: { inviteId: string; token: string; status: string; emailDeliveryStatus?: string },
  ) => {
    if (!selectedProject || !result.inviteId) return;
    const alreadyListed = contextRequests.some((item) =>
      item.id === result.inviteId
      || (
        item.projectId === selectedProject.id
        && item.contributorId === contributor.id
        && item.status !== "Completed"
      ),
    );
    if (!alreadyListed && result.status === "sent") {
      setApiStats((stats) => (
        stats ? { ...stats, pendingInvites: stats.pendingInvites + 1 } : stats
      ));
    }
    const next: ContextReviewRequestDisplay = {
      id: result.inviteId,
      token: result.token,
      projectId: selectedProject.id,
      projectName: selectedProject.name,
      source: selectedProject.source,
      contributorId: contributor.id,
      contributorName: contributor.name,
      contributorEmail: email,
      contributorRole: contributor.role,
      skill: skillName,
      skillId,
      status: "Sent",
      emailDeliveryStatus: result.emailDeliveryStatus,
      sentAt: new Date().toISOString(),
      recordSource: "peer",
    };
    setContextRequests((prev) => [
      next,
      ...prev.filter((item) => item.id !== next.id && !(
        item.projectId === next.projectId
        && item.contributorId === next.contributorId
        && item.status !== "Completed"
      )),
    ]);
  };

  const resendInvitationFromList = async (invitation: ReviewInvitation) => {
    const source = invitation.recordSource ?? "peer";
    if (source === "legacy") {
      const link = resolveInvitationLink(invitation);
      await navigator.clipboard.writeText(link);
      toast({
        title: "Link copied",
        description: "Older invitations must be shared manually. Link copied to clipboard.",
      });
      return;
    }

    let apiError = "";
    const result = await resendPeerReviewInvitationApi(invitation.id, source, (msg) => {
      apiError = msg;
    });

    if (!result) {
      toast({
        title: "Resend failed",
        description: apiError.includes("Failed to fetch") || apiError.includes("unavailable")
          ? "Backend is offline. Start it with npm run dev in backend/ for email delivery, or ensure VITE_API_BASE_URL is correct."
          : apiError || "Could not resend the review invitation.",
        variant: "destructive",
      });
      return;
    }

    if (result.status !== "resend_blocked") {
      setContextRequests((prev) => prev.map((item) => (
        item.id === invitation.id
          ? { ...item, token: result.token, status: "Sent", sentAt: new Date().toISOString() }
          : item
      )));
    }
    toast(inviteDeliveryToast(
      result.status,
      invitation.contributorEmail,
      true,
      invitation.skill,
      undefined,
      result.emailDeliveryStatus,
    ));
  };

  const quickSendInvite = async (c: ProjectContributor) => {
    if (!selectedProject || !user?.id) return;

    const email = (c.email ?? "").trim().toLowerCase();
    if (!email) {
      toast({
        title: "Email unavailable",
        description: "GitHub has not published a profile email for this contributor. No invitation was created.",
      });
      return;
    }

    const { skillId, skillName } = resolveInviteSkill(selectedProject, skillForProject);
    if (!skillId) {
      toast({
        title: "Skill required",
        description: "Select a declared skill or link this repository to a skill on Integrations.",
      });
      return;
    }

    setSendingInviteId(c.id);
    try {
      if (isApiEnabled()) {
        let apiError = "";
        const result = await createPeerReviewInviteApi({
          projectId: selectedProject.id,
          contributorId: c.id,
          skillId,
          contributorEmail: email,
        }, (msg) => { apiError = msg; });

        if (result?.alreadyReviewed) {
          toast({
            title: "Review already exists",
            description: `${c.name} has already submitted a review for this project.`,
          });
          return;
        }

        if (result) {
          rememberSentInvite(c, email, skillName, skillId, result);
          toast(inviteDeliveryToast(result.status, email, false, undefined, undefined, result.emailDeliveryStatus));
          return;
        }

        if (apiError) {
          toast({
            title: "Request failed",
            description: apiError,
            variant: "destructive",
          });
          return;
        }
        return;
      }

      toast({
        title: "Backend required",
        description: "Contributor invitations are created only after the backend confirms a public GitHub profile email.",
        variant: "destructive",
      });
      return;
    } finally {
      setSendingInviteId(null);
    }
  };

  const sendInvite = async () => {
    if (!selectedProject) return;
    if (!inviteContrib) return;
    const storedEmail = isDeliverableContributorEmail(inviteContrib.email)
      ? inviteContrib.email!.trim().toLowerCase()
      : manualEmail.trim().toLowerCase();
    if (!inviteResend && !isDeliverableContributorEmail(storedEmail)) {
      toast({
        title: "Email unavailable",
        description: "Enter a valid contact email for this contributor.",
      });
      return;
    }
    const normalizedEmail = storedEmail;

    const contributorId = inviteContrib.id;
    const inviteTargetName = inviteContrib.name;
    const { skillId, skillName: inviteSkillName } = resolveInviteSkill(selectedProject, inviteSkill);

    if (inviteResend && inviteResendId) {
      let apiError = "";
      const result = await resendPeerReviewInvitationApi(
        inviteResendId,
        inviteResendSource,
        (msg) => { apiError = msg; },
      );

      if (!result) {
        toast({
          title: "Resend failed",
          description: apiError.includes("Failed to fetch") || apiError.includes("unavailable")
            ? "Backend is offline. Start it with npm run dev in backend/ for email delivery."
            : apiError || "Could not resend the review invitation.",
          variant: "destructive",
        });
        return;
      }

      if (result.status !== "resend_blocked") {
        setGeneratedLink(result.reviewLink);
        setContextRequests((prev) => prev.map((item) => (
          item.id === result.inviteId
            ? { ...item, token: result.token, status: "Sent", sentAt: new Date().toISOString() }
            : item
        )));
      }
      toast(inviteDeliveryToast(result.status, normalizedEmail, true, inviteSkillName, selectedProject.name, result.emailDeliveryStatus));
      return;
    }

    if (!skillId) {
      toast({
        title: "Skill required",
        description: "Select a declared skill or link this repository to a skill on Integrations.",
      });
      return;
    }

    setSendingInviteId(contributorId);
    try {
      if (isApiEnabled()) {
        let apiError = "";
        const result = await createPeerReviewInviteApi({
          projectId: selectedProject.id,
          contributorId,
          skillId,
          contributorEmail: normalizedEmail,
          resend: inviteResend,
        }, (msg) => { apiError = msg; });

        if (!result) {
          toast({
            title: "Request failed",
            description: apiError || "Could not send review invitation. Check that the backend is running.",
            variant: "destructive",
          });
          return;
        }

        if (result.alreadyReviewed) {
          toast({
            title: "Review already exists",
            description: `${inviteTargetName} has already submitted a review for this project.`,
          });
          return;
        }

        setGeneratedLink(result.reviewLink);
        rememberSentInvite(inviteContrib, normalizedEmail, inviteSkillName, skillId, result);
        toast(inviteDeliveryToast(result.status, normalizedEmail, inviteResend, inviteSkillName, selectedProject.name, result.emailDeliveryStatus));
        return;
      }

      toast({
        title: "Backend required",
        description: "Contributor invitations are created only after the backend confirms a public GitHub profile email.",
        variant: "destructive",
      });
    } finally {
      setSendingInviteId(null);
    }
  };

  const importExisting = async () => {
    if (!selectedProject || !isApiEnabled()) {
      toast({
        title: "Backend required",
        description: "Ensure VITE_API_BASE_URL is set and the backend is running.",
        variant: "destructive",
      });
      return;
    }
    if (selectedProject.source !== "GitHub") {
      toast({
        title: "GitHub only",
        description: "GitHub REST import is available for synced GitHub repositories.",
      });
      return;
    }

    setGithubSyncing(true);
    let apiError = "";
    let result: Awaited<ReturnType<typeof importExternalReviewsApi>> = null;
    try {
      result = await importExternalReviewsApi({
        evidenceId: selectedProject.evidenceRecordId,
        projectId: selectedProject.id,
      }, (msg) => { apiError = msg; });
    } finally {
      setGithubSyncing(false);
    }

    if (!result) {
      toast({
        title: "Import failed",
        description: apiError || "Could not reach the import API. Is the backend running?",
        variant: "destructive",
      });
      return;
    }

    await reload({ silent: true, skipGithub: true });
    const imported = result.imported ?? 0;
    if (imported > 0) {
      toast({ title: "Reviews imported", description: `${imported} public GitHub review(s) imported for this repository.` });
    } else {
      toast({
        title: "No external reviews found",
        description: "No public PR reviews or comments were found on this repository.",
      });
    }
  };

  const requestSelectedFeedback = async () => {
    const selected = contributorRows.filter((row) => selectedContributorIds.includes(row.contributor.id));
    if (!selected.length) {
      toast({ title: "Select contributors", description: "Choose one or more contributors, then request feedback." });
      return;
    }
    const needsEmail = selected.find((row) => !isDeliverableContributorEmail(row.contributor.email));
    const ready = selected.filter((row) => isDeliverableContributorEmail(row.contributor.email));
    if (needsEmail && ready.length === 0) {
      toast({
        title: "Email unavailable",
        description: "No invitation was created. GitHub has not published a profile email for the selected contributors.",
      });
      return;
    }
    setBulkBusy(true);
    try {
      for (const row of ready) {
        await quickSendInvite(row.contributor);
      }
    } finally {
      setBulkBusy(false);
      setSelectedContributorIds([]);
    }
    if (needsEmail) {
      toast({
        title: "Email unavailable",
        description: "Contributors without a public GitHub profile email were skipped. No invitation was created for them.",
      });
    }
  };

  const inviteRemaining = async () => {
    const pending = contributorRows.filter((row) => row.status === "Review Pending");
    const ready = pending.filter((row) => isDeliverableContributorEmail(row.contributor.email));
    const skipped = pending.length - ready.length;
    if (!ready.length) {
      toast({
        title: "Email unavailable",
        description: "No invitation was created. GitHub has not published a profile email for these contributors.",
      });
      return;
    }
    setBulkBusy(true);
    try {
      for (const row of ready) {
        await quickSendInvite(row.contributor);
      }
    } finally {
      setBulkBusy(false);
    }
    if (skipped > 0) {
      toast({
        title: "Email unavailable",
        description: "Contributors without a public GitHub profile email were skipped.",
      });
    }
  };

  const resendStale = async () => {
    const staleRows = contributorRows.filter(
      (row) => row.status === "Invite Sent" && isStaleInvite(row.lastInviteAt),
    );
    if (staleRows[0]) {
      openResendInvite(staleRows[0].contributor);
      return;
    }
    const staleInvite = invitations.find((invitation) => invitation.status !== "Completed");
    if (staleInvite) await resendInvitationFromList(staleInvite);
  };

  const skillOptions = selectedProject?.linkedSkills.length
    ? selectedProject.linkedSkills
    : declaredSkills.map((skill) => skill.name);

  const scrollToReview = (reviewId: string) => {
    setView("reviews");
    setSourceFilter("All");
    setFocusedReviewId(reviewId);
    window.setTimeout(() => {
      document.getElementById(`review-${reviewId}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 50);
  };

  const selectedInvitations = invitations.filter((invite) => !selectedProjectId || (
    invite.projectId === selectedProjectId && (!skillForProject || normalizeSkillName(invite.skill) === normalizeSkillName(skillForProject))
  ));
  const pendingInvitations = invitations.filter((invite) => invite.status === "Sent"
    && (!invite.expiresAt || Date.parse(invite.expiresAt) > Date.now())
    && (!invite.emailDeliveryStatus || invite.emailDeliveryStatus === "sent"));
  const requestRows = selectedInvitations.map((invitation) => ({
    id: invitation.id,
    name: invitation.contributorName,
    role: invitation.contributorRole,
    projectName: invitation.projectName,
    skill: invitation.skill,
    due: invitation.expiresAt,
    avatarUrl: projects.find((project) => project.id === invitation.projectId)?.contributors.find((contributor) => contributor.id === invitation.contributorId)?.avatarUrl,
    complete: invitation.status === "Completed",
    statusLabel: invitation.status === "Completed" ? "Reviewed"
      : invitation.status === "Expired" || (invitation.expiresAt && Date.parse(invitation.expiresAt) <= Date.now()) ? "Expired"
      : pendingInvitations.includes(invitation) ? "Awaiting Review" : "Email not sent",
    sending: false,
    actionLabel: "Resend",
    action: invitation.status === "Completed" ? undefined : () => void resendInvitationFromList(invitation).catch(() => {
      toast({ title: "Could not resend the invitation", variant: "destructive" });
    }),
  }));
  if (selectedProject) {
    const project = selectedProject;
    const projectReviews = reviews.filter((review) => normalizeSkillName(review.skill) === normalizeSkillName(skillForProject));
    for (const row of buildContributorRows(project, projectReviews, contextRequests.filter((invite) => !skillForProject || normalizeSkillName(invite.skill) === normalizeSkillName(skillForProject)), selectedInvitations)) {
      if (!row.contributor.handle || row.contributor.handle.trim().toLowerCase().replace(/^@/, "") === learnerGithub?.trim().toLowerCase().replace(/^@/, "")) continue;
      const reviewed = row.status === "Review Received" || row.status === "Imported Review Found";
      if (selectedInvitations.some((invite) => invite.contributorId === row.contributor.id)
        || (!reviewed && row.status !== "Review Pending")) continue;
      requestRows.push({
        id: `${project.id}:${row.contributor.id}`,
        name: row.contributor.handle || row.contributor.name,
        role: row.contributor.role,
        avatarUrl: row.contributor.avatarUrl,
        projectName: project.name,
        skill: skillForProject,
        due: undefined,
        complete: false,
        statusLabel: reviewed ? "Reviewed" : "",
        sending: sendingInviteId === row.contributor.id,
        actionLabel: "Invite",
        action: reviewed ? undefined : () => {
          if (project.id === selectedProjectId && isDeliverableContributorEmail(row.contributor.email)) {
            void quickSendInvite(row.contributor);
            return;
          }
          openInvite(row.contributor);
        },
      });
    }
  }

  return (
    <LearnerWorkspaceShell variant="dashboard">
      {loading ? (
        <div className="mb-6"><PageSkeleton rows={4} /></div>
      ) : loadError && projects.length === 0 && reviews.length === 0 ? (
        <div className="learner-stat-card mb-6 px-6 py-10 text-center">
          <p className="font-semibold text-[#0f172a]">Peer reviews could not load</p>
          <p className="mt-1 text-sm text-[#64748b]">
            Start the backend with FABRIC_ENABLED=false, then refresh this page.
          </p>
          <Button
            className="mt-4 rounded-xl bg-sijil-blue hover:bg-sijil-blue"
            onClick={() => void reload().catch(() => undefined)}
          >
            Retry
          </Button>
        </div>
      ) : declaredSkills.length === 0 ? (
        <PeerReviewsEmptySkills onGoProfile={() => navigate("/learner/my-profile")} />
      ) : projects.length === 0 && reviews.length === 0 && invitations.length === 0 ? (
        <PeerReviewsEmptyProjects onGoIntegrations={() => navigate("/learner/integrations")} />
      ) : (
        <>
          <section className="pr-screen">
            <header className="pr-heading">
              <span>{view === "reviews" ? <Users /> : <Mail />}</span>
              <div>
                <h1>{view === "reviews" ? "Peer Reviews" : "Review Requests"}</h1>
                <p>{view === "reviews" ? "Feedback from project collaborators and reviewers for your linked projects and competencies." : "Review invitations from project collaborators to provide feedback on their work."}</p>
              </div>
            </header>
            <div className="pr-navigation">
              <div className="pr-tabs" aria-label="Peer review views">
                <button type="button" aria-pressed={view === "reviews"} onClick={() => setView("reviews")}><ClipboardList /> My Reviews ({skillScopedReviews.length})</button>
                <button type="button" aria-pressed={view === "requests"} onClick={() => setView("requests")}><Mail /> Review Requests ({invitations.length})</button>
              </div>
              {view === "reviews" && projects.length > 0 && <button type="button" className="pr-primary" onClick={() => setView("requests")}><Plus /> Invite Reviewer</button>}
            </div>
            <div className="pr-metrics">
              <div className="pr-metric pr-metric-blue"><span>{view === "reviews" ? <MessageSquare /> : <Mail />}</span><div><strong>{view === "reviews" ? skillScopedReviews.length : invitations.length}</strong>{view === "reviews" ? "Reviews Received" : "Review Requests"}</div></div>
              <div className="pr-metric pr-metric-amber"><span><Clock /></span><div><strong>{pendingInvitations.length}</strong>{view === "reviews" ? "Pending Review" : "Pending"}</div></div>
              {view === "requests" && <div className="pr-metric pr-metric-green"><span><CircleCheck /></span><div><strong>{invitations.filter((invite) => invite.status === "Completed").length}</strong>Completed</div></div>}
            </div>
            {view === "reviews" ? (
              <section className="pr-feed">
                {!selectedProject && skillForProject && <span className="pr-source-badge">{skillForProject}</span>}
                <div className="pr-filters">
                  <div className="pr-sources" aria-label="Review source">
                    {["All", "Moodle", "GitHub", ...skillScopedReviews.filter((review) => !["LMS", "GitHub"].includes(review.source)).map((review) => review.source)].filter((source, index, sources) => sources.indexOf(source) === index).map((source) => (
                      <button type="button" key={source} aria-pressed={sourceFilter === source} onClick={() => setSourceFilter(source)}>
                        {source === "Moodle" ? <GraduationCap /> : source === "GitHub" ? <Github /> : null}
                        {source} ({skillScopedReviews.filter((review) => source === "All" || reviewPlatform(review) === source).length})
                      </button>
                    ))}
                  </div>
                  <select aria-label="Sort reviews" value={reviewSort} onChange={(event) => setReviewSort(event.target.value as ReviewSort)}>
                    <option value="newest">Newest first</option><option value="oldest">Oldest first</option><option value="trust">Highest trust</option>
                  </select>
                </div>
                <div className="pr-list">
                  {visibleReviews.filter((review) => sourceFilter === "All" || reviewPlatform(review) === sourceFilter).map((review) => {
                    const platform = reviewPlatform(review);
                    const moodle = platform === "Moodle";
                    const rating = review.rating;
                    return (
                      <article key={review.id} id={`review-${review.id}`} className={`pr-entry ${moodle ? "pr-entry-moodle" : ""} ${focusedReviewId === review.id ? "pr-entry-focused" : ""}`}>
                        <div className="pr-entry-top">
                          <span className="pr-avatar">{platform === "GitHub" ? <Github /> : peerReviewInitials(review.reviewerName)}</span>
                          <div className="pr-person"><div><strong>{review.reviewerName}</strong><span className="pr-source-badge">{moodle ? <GraduationCap /> : platform === "GitHub" ? <Github /> : null}{platform} Review</span></div><span>{moodle && review.reviewerRole === "Teacher" ? "Grader / Instructor" : review.reviewerRole}</span></div>
                          {reviewDate(review.date) && <time dateTime={review.date}><CalendarDays /> {reviewDate(review.date)}</time>}
                        </div>
                        {typeof rating === "number" && rating >= 1 && rating <= 5 && (
                          <div className="pr-rating" aria-label={`${rating} out of 5`}>
                            <span aria-hidden="true">{Array.from({ length: 5 }, (_, index) => <Star key={index} fill={index < rating ? "currentColor" : "none"} />)}</span>
                            <strong>{rating.toFixed(1)}{rating === 5 ? " (Excellent)" : ""}</strong>
                          </div>
                        )}
                        {(review.skill || review.projectName || review.evidenceLabel) && <p className="mt-2 text-sm">{[review.skill, review.projectName || review.evidenceLabel].filter((value, index, labels) => value && labels.indexOf(value) === index).join(" ? ")}</p>}
                        {review.comment && <p className="pr-comment">{review.comment}</p>}
                      </article>
                    );
                  })}
                  {!visibleReviews.some((review) => sourceFilter === "All" || reviewPlatform(review) === sourceFilter) && <p className="pr-empty">No reviews match this view.</p>}
                </div>
              </section>
            ) : (
              <>
              {selectedProject && <PeerReviewProjectToolbar projects={projects} selectedProjectId={selectedProjectId} onSelectProject={(id) => { setSelectedProjectId(id); setSkillForProject(projects.find((project) => project.id === id)?.linkedSkills[0] ?? firstDeclaredSkillName); }} skillValue={skillForProject} onSkillChange={setSkillForProject} skillOptions={skillOptions} selectedProject={selectedProject} />}
              <div className="pr-list pr-request-list">
                {requestRows.map((row) => (
                  <article className="pr-request" key={row.id}>
                    <div className="pr-entry-top">
                      <span className="pr-avatar">{row.avatarUrl ? <img src={row.avatarUrl} alt="" className="h-full w-full rounded-full object-cover" referrerPolicy="no-referrer" /> : peerReviewInitials(row.name)}</span>
                      <div className="pr-person"><strong>{row.name}</strong><span>{row.role}</span></div>
                    </div>
                    <div className="pr-request-project"><Folder /> <strong>{row.projectName}</strong>{row.skill && <span className="pr-source-badge"><Code2 /> {row.skill}</span>}</div>
                    {row.due && reviewDate(row.due) ? <time dateTime={row.due}><CalendarDays /> Due: {reviewDate(row.due)}</time> : <span />}
                    <div className="flex flex-wrap items-center gap-2">
                      {row.statusLabel && <span className="pr-source-badge">{row.statusLabel}</span>}
                      {row.action && <button type="button" className="pr-primary" disabled={row.sending} onClick={row.action}><UserRoundPlus /> {row.sending ? "Sending..." : row.actionLabel}</button>}
                    </div>
                  </article>
                ))}
                {!requestRows.length && <p className="pr-empty">{
                  selectedProject?.source === "GitHub" && isApiEnabled() && !contributorLookup
                    ? "Loading project collaborators…"
                    : contributorLookup?.projectId === selectedProjectId && contributorLookup.contributors === null
                      ? "Could not load project collaborators."
                      : "No review requests yet."
                }</p>}
              </div>
              </>
            )}
            {projects.length === 0 && (
              <div className="pr-empty flex flex-wrap items-center justify-between gap-3">
                <p>Link a GitHub repository to request contributor reviews for a project.</p>
                <Button variant="outline" onClick={() => navigate("/learner/integrations")}>Open integrations</Button>
              </div>
            )}
            <details className="pr-controls">
              <summary>Review tools</summary>
              <div className="mt-3">
                <div className="mb-3 flex flex-wrap items-center gap-3">
                  {selectedProject && <Button variant="outline" disabled={githubSyncing} onClick={() => void importExisting()}>{githubSyncing ? "Importing..." : "Import GitHub reviews"}</Button>}
                  <ReviewFeedToolbar search={reviewSearch} onSearch={(value) => { setReviewSearch(value); setView("reviews"); }} sort={reviewSort} onSort={setReviewSort} />
                </div>
                <PeerReviewNextAction
                  action={insightAction}
                  busy={bulkBusy}
                  onInviteRemaining={() => void inviteRemaining()}
                  onResendStale={() => void resendStale()}
                  onImport={() => void importExisting()}
                />
                {projects.length === 0 ? (
                  <div className="mb-6 space-y-3">
                    {skillOptions.length > 0 && (
                      <div className="rounded-xl border border-[#e2e8f0] bg-white px-4 py-3">
                        <Label className="text-[11px] font-semibold uppercase tracking-wide text-[#64748b]">
                          Skill
                        </Label>
                        <Select
                          value={skillOptions.includes(skillForProject) ? skillForProject : undefined}
                          onValueChange={setSkillForProject}
                        >
                          <SelectTrigger className="mt-1.5 max-w-sm rounded-xl border-[#e2e8f0]">
                            <SelectValue placeholder="Select a skill" />
                          </SelectTrigger>
                          <SelectContent>
                            {skillOptions.filter(Boolean).map((name) => (
                              <SelectItem key={name} value={name}>{name}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    )}
                  </div>
                ) : (
                  <PeerReviewProjectToolbar
                    projects={projects}
                    selectedProjectId={selectedProjectId}
                    onSelectProject={(id) => {
                      setSelectedProjectId(id);
                      const next = projects.find((project) => project.id === id);
                      if (next) setSkillForProject(next.linkedSkills[0] ?? skillForProject);
                    }}
                    skillValue={skillForProject}
                    onSkillChange={setSkillForProject}
                    skillOptions={skillOptions}
                    selectedProject={selectedProject}
                  />
                )}

                <div className="space-y-6">
                  {projects.length > 0 && (
                  <PeerReviewContributorsBoard
                    rows={contributorRows}
                    selectedIds={selectedContributorIds}
                    onToggleSelect={(id) => setSelectedContributorIds((current) => (
                      current.includes(id) ? current.filter((item) => item !== id) : [...current, id]
                    ))}
                    onRequestSelected={() => void requestSelectedFeedback()}
                    visibleRows={visibleContributorRows}
                    coverage={coverage}
                    filter={contributorFilter}
                    onFilter={setContributorFilter}
                    learnerGithub={learnerGithub}
                    sendingId={sendingInviteId}
                    onViewReview={scrollToReview}
                    onResend={openResendInvite}
                    onInvite={(contributor) => {
                      if (isDeliverableContributorEmail(contributor.email)) {
                        void quickSendInvite(contributor);
                        return;
                      }
                      openInvite(contributor);
                    }}
                  />
                  )}

                </div>
              </div>
            </details>
          </section>
        </>
      )}

      <Dialog open={inviteOpen} onOpenChange={setInviteOpen}>
        <DialogContent className="pr-invite-dialog gap-0 p-0 sm:rounded-2xl">
          <DialogHeader className="border-b border-[#e2e8f0] px-6 py-4">
            <DialogTitle className="text-sijil-blue">
              {inviteResend ? "Resend invite" : "Invite reviewer"}
            </DialogTitle>
          </DialogHeader>
          {selectedProject && inviteContrib && (
            <div className="space-y-4 px-6 py-4 text-sm">
              <p className="text-[#64748b]">
                {inviteResend ? (
                  <>Resend to <span className="font-medium text-[#0f172a]">{inviteContrib.name}</span>.</>
                ) : (
                  <>Invite <span className="font-medium text-[#0f172a]">{inviteContrib.name}</span> from <span className="font-medium text-[#0f172a]">{selectedProject.name}</span>.</>
                )}
              </p>
              {selectedReviewer && (
                <div>
                  <Label className="text-[11px] font-semibold uppercase tracking-wide text-[#64748b]">Reviewer</Label>
                  <div className="mt-1.5 rounded-xl border border-[#e2e8f0] bg-[#f8fafc] p-3">
                    <div className="font-medium text-[#0f172a]">{selectedReviewer.name}</div>
                    {selectedReviewer.githubUsername ? (
                      <p className="text-xs text-[#64748b]">@{selectedReviewer.githubUsername}</p>
                    ) : isDeliverableContributorEmail(inviteContrib.email) ? (
                      <p className="text-xs text-[#64748b]">{inviteContrib.email}</p>
                    ) : (
                      <p className="text-xs text-[#64748b]">Email unavailable</p>
                    )}
                    <div className="mt-0.5 text-xs text-[#94a3b8]">{selectedReviewer.role}</div>
                  </div>
                </div>
              )}
              <div>
                <Label className="text-[11px] font-semibold uppercase tracking-wide text-[#64748b]">Contact email</Label>
                {isDeliverableContributorEmail(inviteContrib.email) ? (
                  <Input
                    className="mt-1.5 rounded-xl border-[#e2e8f0]"
                    value={inviteContrib.email}
                    readOnly
                  />
                ) : (
                  <Input aria-label="Contributor contact email" type="email" value={manualEmail}
                    onChange={(event) => setManualEmail(event.target.value)}
                    readOnly={inviteResend} className="mt-1.5 rounded-xl" />
                )}
                <p className="mt-1 text-xs text-[#94a3b8]">
                  {isDeliverableContributorEmail(inviteContrib.email)
                    ? "This address comes from the public GitHub profile and cannot be changed."
                    : "Use the contributor’s contact email when their GitHub profile does not publish one."}
                </p>
              </div>
              <div>
                <Label className="text-[11px] font-semibold uppercase tracking-wide text-[#64748b]">Skill</Label>
                <Select
                  value={skillOptions.includes(inviteSkill) ? inviteSkill : undefined}
                  onValueChange={setInviteSkill}
                >
                  <SelectTrigger className="mt-1.5 rounded-xl border-[#e2e8f0]"><SelectValue placeholder="Select a skill" /></SelectTrigger>
                  <SelectContent>
                    {skillOptions.filter(Boolean).map((name) => (
                      <SelectItem key={name} value={name}>{name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {generatedLink && (
                <div className="rounded-xl border border-[#bbf7d0] bg-[#ecfdf5] p-3 text-xs">
                  <div className="flex items-center gap-1 font-semibold text-[#059669]">
                    <LinkIcon className="h-3 w-3" /> Review link ready
                  </div>
                  <div className="mt-1 break-all font-mono text-[#334155]">{generatedLink}</div>
                  <div className="mt-2 flex gap-2">
                    <Button size="sm" variant="outline" className="rounded-lg border-[#e2e8f0]" onClick={() => { navigator.clipboard.writeText(generatedLink); toast({ title: "Link copied" }); }}>
                      <Copy className="mr-1 h-3 w-3" />Copy
                    </Button>
                    <Button size="sm" variant="outline" className="rounded-lg border-[#e2e8f0]" onClick={() => window.open(generatedLink, "_blank")}>
                      <ExternalLink className="mr-1 h-3 w-3" />Open form
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}
          <DialogFooter className="border-t border-[#e2e8f0] px-6 py-4">
            <Button variant="outline" className="rounded-xl border-[#e2e8f0]" onClick={() => setInviteOpen(false)}>Close</Button>
            {!generatedLink && (
              <Button
                className="rounded-xl bg-sijil-blue hover:bg-sijil-blue"
                onClick={() => void sendInvite()}
                disabled={
                  Boolean(sendingInviteId)
                  || !inviteContrib
                  || (!inviteResend && !isDeliverableContributorEmail(inviteContrib.email || manualEmail))
                }
              >
                <Mail className="mr-1.5 h-4 w-4" />
                {inviteResend ? "Resend email" : "Request Feedback"}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </LearnerWorkspaceShell>
  );
}

export { PeerReviewCard as ReviewCard } from "@/components/peer-reviews/PeerReviewsPagePanels";
