import { fireEvent, render, screen } from "@testing-library/react";
import { it, expect, vi } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import ContextReviewRequest from "@/pages/review/ContextReviewRequest";

const api = vi.hoisted(() => ({ get: vi.fn(), submit: vi.fn() }));
vi.mock("@/services/api/client", () => ({ isApiEnabled: () => true }));
vi.mock("@/services/api/reviews.api", () => ({
  getReviewRequestByTokenApi: api.get,
  submitContextReviewApi: api.submit,
}));
vi.mock("@/hooks/use-toast", () => ({ toast: vi.fn() }));

function openForm() {
  render(<MemoryRouter initialEntries={["/review/request/fixture-token"]}>
    <Routes><Route path="/review/request/:token" element={<ContextReviewRequest />} /></Routes>
  </MemoryRouter>);
}

it("submits feedback through the public form without a SIJIL account", async () => {
  api.get.mockResolvedValueOnce({
    learnerName: "Fixture Learner", skillClaim: "Java", evidenceName: "Fixture repository",
    contextSource: "GitHub", reviewerContext: "Project Collaborator", reviewerName: "fixture-reviewer",
    requiresReviewerEmail: true, invitedGithubLogin: "fixture-reviewer",
  });
  api.submit.mockResolvedValueOnce({ id: "fixture-review" });
  openForm();
  expect(await screen.findByText("Fixture repository")).toBeVisible();
  fireEvent.change(screen.getByPlaceholderText("reviewer@example.com"), { target: { value: "fixture@example.com" } });
  fireEvent.click(screen.getByRole("button", { name: "Continue to review form" }));
  fireEvent.change(screen.getByPlaceholderText("Describe what you observed in this shared project context."), {
    target: { value: "The Java contribution includes tests." },
  });
  fireEvent.click(screen.getByRole("button", { name: "Submit review" }));
  expect(await screen.findByText("Review submitted")).toBeVisible();
  expect(api.submit).toHaveBeenCalledWith("fixture-token", expect.objectContaining({
    feedback: "The Java contribution includes tests.", reviewerEmail: "fixture@example.com",
  }));
  expect(api.submit.mock.calls[0]?.[1]).not.toHaveProperty("recommendation");
  expect(api.submit.mock.calls[0]?.[1]?.rating).toBeUndefined();
  expect(screen.queryByRole("button", { name: "Submit review" })).toBeNull();
});

it.each(["Review link has expired", "This review has already been submitted"])("blocks the form when the API says %s", async (message) => {
  api.get.mockRejectedValueOnce(new Error(message));
  openForm();
  expect(await screen.findByText(message)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Submit review" })).toBeNull();
});
