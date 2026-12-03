import { AuthApiError } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiRequest } from "./client";

const auth = vi.hoisted(() => ({
  getSession: vi.fn(),
  refreshSession: vi.fn(),
  signOut: vi.fn(),
}));

vi.mock("@/integrations/supabase/client", () => ({ supabase: { auth } }));

const rejected = { access_token: "rejected", user: { id: "recruiter" } };
const refreshed = { ...rejected, access_token: "refreshed" };
const tokenRejected = () => Response.json({ message: "Invalid or expired token" }, { status: 401 });

describe("recruiter API session recovery", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal("fetch", fetchMock);
    auth.getSession.mockResolvedValue({ data: { session: rejected }, error: null });
    auth.signOut.mockResolvedValue({ error: null });
  });

  afterEach(() => vi.unstubAllGlobals());

  it("refreshes once for concurrent requests and retries with the new bearer token", async () => {
    auth.refreshSession.mockResolvedValue({ data: { session: refreshed }, error: null });
    fetchMock.mockImplementation(async (_url, options: RequestInit) => {
      return new Headers(options.headers).get("Authorization") === "Bearer refreshed"
        ? Response.json({ success: true, data: [] })
        : tokenRejected();
    });

    await expect(Promise.all([
      apiRequest("/recruiter/search"),
      apiRequest("/recruiter/interviews"),
      apiRequest("/recruiter/shortlist"),
    ])).resolves.toEqual([[], [], []]);
    expect(auth.refreshSession).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });

  it("signs out the local session when refresh credentials are rejected", async () => {
    fetchMock.mockResolvedValue(tokenRejected());
    auth.refreshSession.mockResolvedValue({
      data: { session: null },
      error: new AuthApiError("Invalid refresh token", 400, "refresh_token_not_found"),
    });

    await expect(apiRequest("/recruiter/search")).rejects.toMatchObject({ status: 401 });
    expect(auth.signOut).toHaveBeenCalledWith({ scope: "local" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("keeps the session when the sign-in service is unavailable", async () => {
    fetchMock.mockResolvedValue(Response.json({ message: "Sign-in service unavailable" }, { status: 503 }));

    await expect(apiRequest("/recruiter/search")).rejects.toMatchObject({ status: 503 });
    expect(auth.refreshSession).not.toHaveBeenCalled();
    expect(auth.signOut).not.toHaveBeenCalled();
  });
});
