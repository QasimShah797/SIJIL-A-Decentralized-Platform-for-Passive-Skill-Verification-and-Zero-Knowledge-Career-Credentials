import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it } from "vitest";
import { ValidationTrailCard } from "./ValidationPagePanels";
import type { ValidationSummary } from "@/lib/db/validation";

const base: ValidationSummary = {
  skillId: "java", skill: "Java", pipelineStage: "declared", currentStageLabel: "Declared",
  evidence: "", institution: "", nextStep: "", result: "", status: "", evaluatedOn: "",
  sources: [], reviewCount: 0, supportingRecords: 0, latestActivity: "", task: "",
  rows: [], evidencePackageSent: false,
};

afterEach(cleanup);

function card(changes: Partial<ValidationSummary>) {
  return render(<MemoryRouter><ValidationTrailCard summary={{ ...base, ...changes }} index={0} /></MemoryRouter>);
}

describe("competency progress", () => {
  it.each([
    [{}, "20%"],
    [{ hasEvidence: true }, "40%"],
    [{ hasEvidence: true, assessmentCompleted: true }, "60%"],
  ] as const)("derives compulsory progress from completed milestones: %j", (summary, expected) => {
    card(summary);
    expect(screen.getByText(expected)).toBeVisible();
    expect(screen.getByLabelText("Peer Review optional")).toBeVisible();
    expect(screen.queryByLabelText("Wallet complete")).toBeNull();
  });

  it("completes the optional branch and keeps an eligible credential outside the wallet", () => {
    const { container } = card({ hasEvidence: true, assessmentCompleted: true, hasEligiblePeerReview: true,
      readyForIssuance: true, pipelineStage: "wallet_ready" });
    expect(screen.getByText("Ready for Issuance")).toBeVisible();
    expect(screen.getByText("60%")).toBeVisible();
    expect(screen.getByLabelText("Peer Review complete")).toBeVisible();
    expect(container.querySelector(".cp-peer-branch")).toHaveClass("cp-stepper-line--complete");
    const stages = screen.getAllByRole("listitem").map((stage) => stage.textContent);
    expect(stages).toEqual(["Declared", "Evidence", "Assessment", "Wallet"]);
    expect(screen.queryByLabelText("Wallet complete")).toBeNull();
  });

  it("completes both paths for a signed credential while anchoring is pending", () => {
    card({ credentialId: "signed-java", anchorStatus: "pending", hasEligiblePeerReview: true });
    expect(screen.getByText("In Wallet")).toBeVisible();
    expect(screen.getByText("100%")).toBeVisible();
    expect(screen.getByLabelText("Wallet complete")).toBeVisible();
    expect(screen.getByLabelText("Peer Review complete")).toBeVisible();
    expect(screen.getByText("Blockchain anchor: pending")).toBeVisible();
  });

  it("ignores a stale wallet stage for an unissued version after remount", () => {
    const pending = { pipelineStage: "in_wallet", competencyVersionId: "version-2", credentialId: null };
    const first = card(pending);
    expect(screen.queryByText("In Wallet")).toBeNull();
    first.unmount();
    card(pending);
    expect(screen.queryByLabelText("Wallet complete")).toBeNull();
  });
});
