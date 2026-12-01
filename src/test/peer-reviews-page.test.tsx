import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import type { PeerReview } from "@/lib/sijil-data";
import { loadPeerReviewPageData } from "@/lib/db/peer-review-page";
import { isApiEnabled } from "@/services/api/client";
import { createPeerReviewInviteApi, getPeerReviewContributorsApi, getPeerReviewStatsApi } from "@/services/api/peer-review.api";
import { fetchWalletCompetencyRecords, type WalletCompetencyRecordView } from "@/lib/db/wallet-competency-records";
import { fetchGitHubPrReviewsForUser } from "@/lib/github-pr-reviews";
import PeerReviewsPage from "@/pages/learner/PeerReviews";

const auth = vi.hoisted(() => ({ id: "learner-1" }));
vi.mock("@/components/sijil/LearnerWorkspaceShell", () => ({
  LearnerWorkspaceShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: auth.id } }),
}));

vi.mock("@/hooks/useLearnerData", () => ({
  useDeclaredSkills: () => ({
    skills: [{ id: "skill-typescript", name: "TypeScript" }],
    loading: false,
  }),
}));

vi.mock("@/lib/db/peer-review-page", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db/peer-review-page")>("@/lib/db/peer-review-page");
  return {
    ...actual,
    loadPeerReviewPageData: vi.fn(),
    sendPeerReviewInvite: vi.fn(),
  };
});

vi.mock("@/services/api/client", () => ({ isApiEnabled: vi.fn() }));
vi.mock("@/services/api/peer-review.api", () => ({
  getPeerReviewStatsApi: vi.fn(),
  getPeerReviewContributorsApi: vi.fn(async () => null),
  createPeerReviewInviteApi: vi.fn(),
  resendPeerReviewInvitationApi: vi.fn(),
}));
vi.mock("@/services/api/reviews.api", () => ({ importExternalReviewsApi: vi.fn() }));
vi.mock("@/lib/db/wallet-competency-records", () => ({ fetchWalletCompetencyRecords: vi.fn() }));
vi.mock("@/lib/github-pr-reviews", () => ({ fetchGitHubPrReviewsForUser: vi.fn() }));
vi.mock("@/hooks/use-toast", () => ({ toast: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: null, error: null }),
        }),
      }),
    }),
  },
}));

const localReview: PeerReview = {
  id: "local-review",
  reviewerName: "Nida Khan",
  reviewerRole: "Project Collaborator",
  source: "GitHub",
  origin: "SIJIL",
  skill: "TypeScript",
  evidenceLabel: "TypeScript",
  rating: 5,
  comment: "Clear contribution",
  date: "2026-10-17T00:00:00.000Z",
  contextStatus: "Context Verified",
  trustWeight: "High Trust",
  imported: false,
};

describe("peer reviews without a linked project", () => {
  beforeEach(() => {
    auth.id = "learner-1";
    vi.mocked(isApiEnabled).mockReturnValue(true);
    vi.mocked(fetchWalletCompetencyRecords).mockResolvedValue([]);
    vi.mocked(fetchGitHubPrReviewsForUser).mockResolvedValue({ reviews: [], errors: [] } as never);
    vi.mocked(getPeerReviewStatsApi).mockResolvedValue({
      totalReviews: 0,
      contextVerified: 0,
      imported: 0,
      fromSIJILForm: 0,
      highTrust: 0,
      pendingInvites: 0,
    });
    vi.mocked(loadPeerReviewPageData).mockResolvedValue({
      projects: [],
      reviews: [localReview],
      legacyInvitations: [],
      contextRequests: [],
    });
  });

  it("shows the local review and an integrations prompt instead of the empty project screen", async () => {
    render(
      <MemoryRouter>
        <PeerReviewsPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText("Nida Khan")).toBeTruthy();
    expect(screen.getByText("Link a GitHub repository to request contributor reviews for a project.")).toBeTruthy();
    expect(screen.queryByText("No linked projects")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Reviews$/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Verified$/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^High trust$/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Pending$/ })).toBeNull();
    expect(screen.getAllByText("TypeScript").length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole("button", { name: "Moodle (0)" }));
    expect(screen.queryByText("Nida Khan")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "GitHub (1)" }));
    expect(screen.getByText("Clear contribution")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Review Requests (0)" }));
    expect(screen.getByRole("heading", { name: "Review Requests" })).toBeVisible();
    expect(screen.getByText("No review requests yet.")).toBeVisible();
  });

  it("shows Moodle teacher feedback when a GitHub project has a different competency", async () => {
    vi.mocked(loadPeerReviewPageData).mockResolvedValue({
      projects: [{
        id: "project-1", name: "Long repository name", source: "GitHub",
        evidenceLabel: "Repository", linkedSkills: ["TypeScript"], skillLinks: [], contributors: [],
      }],
      reviews: [], legacyInvitations: [], contextRequests: [],
    });
    vi.mocked(fetchWalletCompetencyRecords).mockResolvedValue([{
      competencyName: "Java",
      evidencePackage: { teacherFeedback: [{
        moodle_assignment_id: 2, feedback_text: "ATM assignment feedback", synced_at: "2026-11-24T15:04:28.384Z",
      }] },
    } as unknown as WalletCompetencyRecordView]);

    render(<MemoryRouter><PeerReviewsPage /></MemoryRouter>);

    fireEvent.click(await screen.findByRole("button", { name: "Moodle (1)" }));
    expect(screen.getByText("ATM assignment feedback")).toBeVisible();
    expect(screen.getByText("Grader / Instructor")).toBeVisible();
    expect(screen.queryByRole("heading", { name: /Reviews for/ })).toBeNull();
  });

  it("shows only the selected repository and resets requests when the learner changes", async () => {
    vi.mocked(loadPeerReviewPageData).mockImplementation(async (userId) => ({
      projects: userId === "learner-1" ? [
        { id: "repo-a", name: "Repository A", source: "GitHub", evidenceLabel: "Repo A",
          linkedSkills: ["TypeScript"], skillLinks: [], contributors: [
            { id: "collab-a", name: "Collaborator A", handle: "collaborator-a", role: "Project Collaborator", email: "a@example.com" },
          ] },
        { id: "repo-b", name: "Repository B", source: "GitHub", evidenceLabel: "Repo B",
          linkedSkills: ["TypeScript"], skillLinks: [], contributors: [
            { id: "collab-b", name: "Collaborator B", handle: "collaborator-b", role: "Project Collaborator", email: "b@example.com" },
          ] },
      ] : [],
      reviews: [],
      legacyInvitations: [],
      contextRequests: [],
    }));
    vi.mocked(getPeerReviewContributorsApi).mockImplementation(async (projectId) => projectId === "repo-a" ? [{
      id: "collab-a", name: "Collaborator A", handle: "collaborator-a", role: "Project Collaborator",
      relationship: "contributor", verified: true, reviewStatus: "Review Pending",
    }] : []);
    const page = <MemoryRouter><PeerReviewsPage /></MemoryRouter>;
    const mounted = render(page);
    fireEvent.click(await screen.findByRole("button", { name: "Review Requests (0)" }));
    expect(await screen.findByText("collaborator-a")).toBeVisible();
    expect(screen.queryByText("collaborator-b")).toBeNull();
    const request = screen.getByText("collaborator-a").closest("article")!;
    fireEvent.click(within(request).getByRole("button", { name: /^Invite$/ }));
    const dialog = await screen.findByRole("dialog");
    const send = within(dialog).getByRole("button", { name: "Request Feedback" });
    expect(send).toBeDisabled();
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Contributor contact email" }), {
      target: { value: "manual@example.com" },
    });
    fireEvent.click(send);
    expect(createPeerReviewInviteApi).toHaveBeenCalledWith(expect.objectContaining({
      projectId: "repo-a", contributorId: "collab-a", contributorEmail: "manual@example.com",
    }), expect.any(Function));

    auth.id = "learner-2";
    mounted.rerender(<MemoryRouter><PeerReviewsPage /></MemoryRouter>);
    expect(screen.queryByText("collaborator-a")).toBeNull();
    expect(await screen.findByText("No linked projects")).toBeVisible();
    expect(loadPeerReviewPageData).toHaveBeenCalledWith("learner-2");
  });
});
