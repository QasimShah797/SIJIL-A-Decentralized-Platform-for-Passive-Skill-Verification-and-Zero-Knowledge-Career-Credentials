import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as deletionApi from "./account-deletion-request";
import { AccountSettings, DeleteAccountProfileSection } from "./AccountSettings";

const getUser = vi.fn(async () => ({ data: { user: null }, error: null }));

vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: null }) }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      signOut: vi.fn(async () => undefined),
      getUser: (...args: unknown[]) => getUser(...args),
    },
  },
  supabaseAuthStorageKey: "sb-test-auth",
}));
vi.mock("@/components/recruiter/RecruiterDashboardPanels", () => ({
  writeRecruiterShortlist: vi.fn(),
}));
vi.mock("@/lib/github-env", () => ({ clearAllGitHubConnectionState: vi.fn() }));
vi.mock("@/lib/ssi/keystore", () => ({ deleteLocalSsiIdentity: vi.fn(async () => undefined) }));
vi.mock("@/lib/ssi/session", () => ({ lockIdentity: vi.fn() }));

const passwordLearner = {
  id: "learner-password",
  email: "learner-password@example.test",
  identities: [{ provider: "email" }],
};

const oauthLearner = {
  id: "learner-oauth",
  email: "learner-oauth@example.test",
  identities: [{ provider: "google" }],
  app_metadata: { provider: "google", providers: ["google"] },
};

const passwordRecruiter = {
  id: "recruiter-password",
  email: "recruiter-password@example.test",
  identities: [{ provider: "email" }],
};

const oauthRecruiter = {
  id: "recruiter-oauth",
  email: "recruiter-oauth@example.test",
  identities: [{ provider: "github" }],
  app_metadata: { provider: "github", providers: ["github"] },
};

const multiProviderLearner = {
  id: "learner-multi",
  email: "learner-multi@example.test",
  identities: [{ provider: "email" }, { provider: "google" }],
  app_metadata: { providers: ["email", "google"] },
};

async function openDeleteDialog(role: "learner" | "recruiter", user: typeof passwordLearner) {
  render(<AccountSettings role={role} user={user} />);
  fireEvent.keyDown(screen.getByRole("button", { name: "Account settings" }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Delete Account" }));
  return within(await screen.findByRole("dialog"));
}

describe("account settings deletion", () => {
  beforeEach(() => {
    getUser.mockReset();
    getUser.mockResolvedValue({ data: { user: null }, error: null });
    vi.spyOn(deletionApi, "accountDeletionApiEnabled").mockReturnValue(true);
    vi.spyOn(deletionApi, "requestAccountDeletion").mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it.each([
    ["learner", passwordLearner],
    ["recruiter", passwordRecruiter],
  ] as const)("shows password verification for email/password %s accounts", async (role, user) => {
    const dialog = await openDeleteDialog(role, user);
    expect(dialog.getByText(/permanently delete your SIJIL account/i)).toBeTruthy();
    expect(dialog.getByLabelText("Type DELETE to confirm")).toBeTruthy();
    expect(dialog.getByLabelText("Current password")).toBeTruthy();
    expect(dialog.queryByLabelText("Confirm account email")).toBeNull();
    expect(dialog.getByRole("button", { name: "Delete Account" })).toBeDisabled();
  });

  it.each([
    ["learner", oauthLearner],
    ["recruiter", oauthRecruiter],
  ] as const)("shows email confirmation for OAuth-only %s accounts", async (role, user) => {
    const dialog = await openDeleteDialog(role, user);
    expect(dialog.getByText(/permanently delete your SIJIL account/i)).toBeTruthy();
    expect(dialog.getByLabelText("Type DELETE to confirm")).toBeTruthy();
    expect(dialog.queryByLabelText("Current password")).toBeNull();
    expect(dialog.getByLabelText("Confirm account email")).toBeTruthy();
    expect(dialog.getByText(/enter the email for your (google|github) sign-in/i)).toBeTruthy();
    expect(dialog.getByRole("button", { name: "Delete Account" })).toBeDisabled();
  });

  it("requires password when multiple providers include email", async () => {
    const dialog = await openDeleteDialog("learner", multiProviderLearner);
    expect(dialog.getByLabelText("Current password")).toBeTruthy();
    expect(dialog.queryByLabelText("Confirm account email")).toBeNull();
  });

  it("keeps a consistent modal shell for password and OAuth learners", async () => {
    await openDeleteDialog("learner", passwordLearner);
    const passwordShell = await screen.findByRole("dialog");
    expect(passwordShell.className).toMatch(/sm:max-w-\[420px\]/);
    expect(within(passwordShell).getByLabelText("Current password")).toBeTruthy();
    fireEvent.click(within(passwordShell).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    cleanup();

    await openDeleteDialog("learner", oauthLearner);
    const oauthShell = await screen.findByRole("dialog");
    expect(oauthShell.className).toMatch(/sm:max-w-\[420px\]/);
    expect(within(oauthShell).getByLabelText("Confirm account email")).toBeTruthy();
    expect(within(oauthShell).getByText(/your account and personal data will be permanently removed/i)).toBeTruthy();
  });

  it("submits password accounts only after DELETE + password", async () => {
    vi.spyOn(deletionApi, "requestAccountDeletion").mockRejectedValueOnce(
      new Error("API 503: Account deletion could not finish because related records are still linked."),
    );
    const dialog = await openDeleteDialog("learner", passwordLearner);
    const remove = dialog.getByRole("button", { name: "Delete Account" });
    fireEvent.change(dialog.getByLabelText("Type DELETE to confirm"), { target: { value: "DELETE" } });
    expect(remove).toBeDisabled();
    fireEvent.change(dialog.getByLabelText("Current password"), { target: { value: "correct-password" } });
    expect(remove).toBeEnabled();
    fireEvent.click(remove);
    await waitFor(() =>
      expect(dialog.getByRole("alert")).toHaveTextContent(
        "We couldn’t delete your account right now. Please try again.",
      ),
    );
    expect(deletionApi.requestAccountDeletion).toHaveBeenCalledExactlyOnceWith({
      confirmation: "DELETE",
      password: "correct-password",
    });
  });

  it("submits OAuth accounts only after DELETE + matching email", async () => {
    vi.spyOn(deletionApi, "requestAccountDeletion").mockResolvedValueOnce({});
    const replace = vi.fn();
    vi.stubGlobal("location", { ...window.location, replace });
    const dialog = await openDeleteDialog("recruiter", oauthRecruiter);
    const remove = dialog.getByRole("button", { name: "Delete Account" });
    fireEvent.change(dialog.getByLabelText("Type DELETE to confirm"), { target: { value: "DELETE" } });
    expect(remove).toBeDisabled();
    fireEvent.change(dialog.getByLabelText("Confirm account email"), {
      target: { value: "wrong@example.test" },
    });
    expect(remove).toBeDisabled();
    fireEvent.change(dialog.getByLabelText("Confirm account email"), {
      target: { value: "recruiter-oauth@example.test" },
    });
    expect(remove).toBeEnabled();
    fireEvent.click(remove);
    await waitFor(() => expect(deletionApi.requestAccountDeletion).toHaveBeenCalledExactlyOnceWith({
      confirmation: "DELETE",
    }));
    await waitFor(() => expect(replace).toHaveBeenCalled());
    vi.unstubAllGlobals();
  });

  it("blocks duplicate submits while deletion is in flight", async () => {
    let resolveDelete: (value: unknown) => void = () => undefined;
    const replace = vi.fn();
    vi.stubGlobal("location", { ...window.location, replace });
    vi.spyOn(deletionApi, "requestAccountDeletion").mockImplementationOnce(
      () => new Promise((resolve) => {
        resolveDelete = resolve;
      }),
    );
    const dialog = await openDeleteDialog("learner", passwordLearner);
    fireEvent.change(dialog.getByLabelText("Type DELETE to confirm"), { target: { value: "DELETE" } });
    fireEvent.change(dialog.getByLabelText("Current password"), { target: { value: "correct-password" } });
    fireEvent.click(dialog.getByRole("button", { name: "Delete Account" }));
    await waitFor(() => expect(dialog.getByRole("button", { name: "Deleting…" })).toBeDisabled());
    fireEvent.click(dialog.getByRole("button", { name: "Deleting…" }));
    expect(deletionApi.requestAccountDeletion).toHaveBeenCalledTimes(1);
    resolveDelete({});
    await waitFor(() => expect(replace).toHaveBeenCalled());
    vi.unstubAllGlobals();
  });

  it("hides raw database details from the delete dialog", async () => {
    vi.spyOn(deletionApi, "requestAccountDeletion").mockRejectedValueOnce(
      new Error('API 503: update or delete on table "users" violates foreign key constraint "declared_skills_user_id_fkey"'),
    );
    const dialog = await openDeleteDialog("learner", passwordLearner);
    fireEvent.change(dialog.getByLabelText("Type DELETE to confirm"), { target: { value: "DELETE" } });
    fireEvent.change(dialog.getByLabelText("Current password"), { target: { value: "correct-password" } });
    fireEvent.click(dialog.getByRole("button", { name: "Delete Account" }));
    await waitFor(() =>
      expect(dialog.getByRole("alert")).toHaveTextContent(
        "We couldn’t delete your account right now. Please try again.",
      ),
    );
    expect(dialog.getByRole("alert").textContent).not.toMatch(/declared_skills|foreign key/i);
  });

  it("shows a subtle Delete Account control in Account Management", async () => {
    render(<DeleteAccountProfileSection role="learner" user={passwordLearner} />);
    expect(screen.getByRole("heading", { name: "Account Management" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Delete Account" }));
    expect(await screen.findByRole("dialog")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(deletionApi.requestAccountDeletion).not.toHaveBeenCalled();
  });
});
