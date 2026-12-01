import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AccountSettings } from "./AccountSettings";

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "disposable-actor", email: "disposable@example.test" } }),
}));
vi.mock("@/services/api/client", () => ({ apiRequest: request }));

describe("account settings deletion", () => {
  it.each(["learner", "recruiter"] as const)("submits only exact DELETE in the %s header", async (role) => {
    request.mockReset();
    request.mockRejectedValueOnce(new Error("API 503: Account deletion could not finish. Try again."));
    render(<AccountSettings role={role} />);
    fireEvent.keyDown(screen.getByRole("button", { name: "Account settings" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete Account" }));
    const dialog = within(await screen.findByRole("dialog"));
    const remove = dialog.getByRole("button", { name: "Delete Account" });
    expect(dialog.queryByText(/verification code/i)).toBeNull();
    expect(remove).toBeDisabled();
    const input = dialog.getByLabelText("Type DELETE to confirm");
    for (const value of ["delete", "DELETE "]) {
      fireEvent.change(input, { target: { value } });
      expect(remove).toBeDisabled();
    }
    expect(request).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "DELETE" } });
    expect(remove).toBeEnabled();
    fireEvent.click(remove);
    await waitFor(() => expect(dialog.getByRole("alert")).toHaveTextContent("Account deletion could not finish. Try again."));
    expect(request).toHaveBeenCalledExactlyOnceWith("/auth/account-deletion", {
      method: "POST", body: JSON.stringify({ confirmation: "DELETE" }),
    });
    expect(remove).toBeEnabled();
    fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
