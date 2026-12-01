/** Auth-provider helpers for the shared Delete Account modal. */

export type DeletionAuthIdentity = {
  provider?: string | null;
};

export type DeletionAuthUser = {
  id: string;
  email?: string | null;
  identities?: DeletionAuthIdentity[] | null;
  app_metadata?: {
    provider?: string | null;
    providers?: string[] | null;
  } | null;
} | null;

function normalizeProvider(value: string | null | undefined): string {
  return String(value ?? "").trim().toLowerCase();
}

/** Collect provider ids from identities and app_metadata (session payloads vary). */
export function listAuthProviders(user: DeletionAuthUser): string[] {
  if (!user) return [];
  const found = new Set<string>();
  for (const identity of user.identities ?? []) {
    const provider = normalizeProvider(identity.provider);
    if (provider) found.add(provider);
  }
  const metaProviders = user.app_metadata?.providers;
  if (Array.isArray(metaProviders)) {
    for (const provider of metaProviders) {
      const normalized = normalizeProvider(provider);
      if (normalized) found.add(normalized);
    }
  }
  const primary = normalizeProvider(user.app_metadata?.provider);
  if (primary) found.add(primary);
  return [...found];
}

/**
 * Password re-check is required when an email/password identity is linked.
 * Multi-provider accounts (email + Google/GitHub) still require the password.
 * Incomplete sessions that only expose an email (no provider metadata) default
 * to requiring a password so detection never hides verification by accident.
 */
export function accountRequiresPassword(user: DeletionAuthUser): boolean {
  if (!user) return false;
  const providers = listAuthProviders(user);
  if (providers.includes("email")) return true;
  // Session user sometimes omits identities; fail closed for email-bearing accounts.
  if (providers.length === 0 && Boolean(user.email)) return true;
  return false;
}

/** OAuth-only accounts: no email/password identity is linked. */
export function accountIsOauthOnly(user: DeletionAuthUser): boolean {
  if (!user) return false;
  if (accountRequiresPassword(user)) return false;
  return listAuthProviders(user).some((provider) => provider !== "email");
}

export function primaryOauthProviderLabel(user: DeletionAuthUser): string {
  const providers = listAuthProviders(user).filter((provider) => provider !== "email");
  const primary = providers[0] ?? "your sign-in provider";
  if (primary === "github") return "GitHub";
  if (primary === "google") return "Google";
  return primary.charAt(0).toUpperCase() + primary.slice(1);
}
