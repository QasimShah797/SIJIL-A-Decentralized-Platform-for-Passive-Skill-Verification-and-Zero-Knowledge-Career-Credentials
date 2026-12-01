import { describe, expect, it } from "vitest";
import {
  accountIsOauthOnly,
  accountRequiresPassword,
  listAuthProviders,
  primaryOauthProviderLabel,
} from "./account-deletion-auth";

describe("account deletion auth detection", () => {
  it("requires password for email/password accounts", () => {
    expect(
      accountRequiresPassword({
        id: "1",
        email: "learner@example.test",
        identities: [{ provider: "email" }],
      }),
    ).toBe(true);
    expect(accountIsOauthOnly({
      id: "1",
      email: "learner@example.test",
      identities: [{ provider: "email" }],
    })).toBe(false);
  });

  it("treats OAuth-only accounts as password-free", () => {
    const googleUser = {
      id: "2",
      email: "oauth@example.test",
      identities: [{ provider: "google" }],
      app_metadata: { provider: "google", providers: ["google"] },
    };
    expect(accountRequiresPassword(googleUser)).toBe(false);
    expect(accountIsOauthOnly(googleUser)).toBe(true);
    expect(primaryOauthProviderLabel(googleUser)).toBe("Google");
  });

  it("requires password when email is linked alongside OAuth", () => {
    const linked = {
      id: "3",
      email: "multi@example.test",
      identities: [{ provider: "email" }, { provider: "github" }],
      app_metadata: { providers: ["email", "github"] },
    };
    expect(listAuthProviders(linked).sort()).toEqual(["email", "github"]);
    expect(accountRequiresPassword(linked)).toBe(true);
    expect(accountIsOauthOnly(linked)).toBe(false);
  });

  it("fails closed when identities are missing but email is present", () => {
    expect(
      accountRequiresPassword({
        id: "4",
        email: "legacy@example.test",
        identities: [],
      }),
    ).toBe(true);
  });

  it("reads providers from app_metadata when identities are omitted", () => {
    expect(
      accountRequiresPassword({
        id: "5",
        email: "meta@example.test",
        app_metadata: { provider: "email", providers: ["email"] },
      }),
    ).toBe(true);
    expect(
      accountRequiresPassword({
        id: "6",
        email: "meta-oauth@example.test",
        app_metadata: { provider: "github", providers: ["github"] },
      }),
    ).toBe(false);
  });
});
