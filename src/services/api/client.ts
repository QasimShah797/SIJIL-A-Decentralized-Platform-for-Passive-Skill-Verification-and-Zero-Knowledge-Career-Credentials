/**
 * HTTP client for the SIJIL custom backend API.
 * Falls back gracefully when VITE_API_BASE_URL is unset or the API is unreachable.
 */
import { supabase } from "@/integrations/supabase/client";
import { isAuthApiError, type Session } from "@supabase/supabase-js";

const BASE_URL = import.meta.env.VITE_API_BASE_URL?.trim().replace(/\/$/, "") || (import.meta.env.DEV ? "/api" : "");

export function isApiEnabled(): boolean {
  return Boolean(BASE_URL);
}

export async function getAuthHeaders(): Promise<Record<string, string>> {
  const { data: { session } } = await supabase.auth.getSession();
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (session?.access_token) {
    headers.Authorization = `Bearer ${session.access_token}`;
  }
  return headers;
}

export interface ApiResponse<T> {
  success: boolean;
  message: string;
  data: T;
}

export class ApiUnavailableError extends Error {
  constructor(message = "Backend API unavailable", public readonly status?: number) {
    super(message);
    this.name = "ApiUnavailableError";
  }
}

const recruiterSessionRecoveries = new Map<string, Promise<Session | null>>();

function recoverRecruiterSession(rejected: Session): Promise<Session | null> {
  const userId = rejected.user.id;
  const pending = recruiterSessionRecoveries.get(userId);
  if (pending) return pending;
  const recovery = (async () => {
    const { data, error: sessionError } = await supabase.auth.getSession();
    if (sessionError && !isRejectedAuthError(sessionError)) {
      throw new ApiUnavailableError("Could not refresh your sign-in session. Please try again.");
    }
    const current = data.session;
    if (current?.user.id !== userId) return null;
    if (current.access_token !== rejected.access_token) return current;

    const { data: refreshed, error } = await supabase.auth.refreshSession();
    if (error && !isRejectedAuthError(error)) {
      throw new ApiUnavailableError("Could not refresh your sign-in session. Please try again.");
    }
    if (error) await clearRejectedSession(rejected);
    return refreshed.session?.user.id === userId ? refreshed.session : null;
  })().finally(() => { recruiterSessionRecoveries.delete(userId); });
  recruiterSessionRecoveries.set(userId, recovery);
  return recovery;
}

function isRejectedAuthError(error: unknown): boolean {
  return isAuthApiError(error) && [400, 401, 403, 404].includes(error.status ?? 0);
}

async function clearRejectedSession(rejected: Session): Promise<void> {
  const { data } = await supabase.auth.getSession();
  if (data.session?.access_token === rejected.access_token) {
    const { error } = await supabase.auth.signOut({ scope: "local" });
    if (error) throw new ApiUnavailableError("Could not clear your sign-in session. Please sign out and sign in again.");
  }
}

async function isRejectedSession(response: Response): Promise<boolean> {
  if (response.status !== 401) return false;
  const body = await response.clone().json().catch(() => null);
  return body?.message === "Invalid or expired token";
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  if (!BASE_URL) throw new ApiUnavailableError("VITE_API_BASE_URL not configured");

  const { data: { session }, error: sessionError } = await supabase.auth.getSession();
  const headers = new Headers({ "Content-Type": "application/json" });
  if (session?.access_token) headers.set("Authorization", `Bearer ${session.access_token}`);
  const overrides = new Headers(options.headers);
  overrides.forEach((value, name) => headers.set(name, value));
  const usesRecruiterSession = path.startsWith("/recruiter/") && !overrides.has("Authorization");
  if (usesRecruiterSession && !session) {
    throw new ApiUnavailableError(
      sessionError ? "Could not load your sign-in session. Please try again or sign in again." : "Please sign in again.",
      401,
    );
  }

  const send = async () => {
    try {
      return await fetch(`${BASE_URL}${path}`, { ...options, cache: "no-store", headers });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Network error";
      if (/failed to fetch|networkerror|load failed/i.test(message)) {
        throw new ApiUnavailableError(
          "Cannot reach the SIJIL API. Start the backend with `npm run dev` in the backend folder (http://localhost:5000).",
        );
      }
      throw new ApiUnavailableError(message);
    }
  };

  let res = await send();
  if (usesRecruiterSession && session && await isRejectedSession(res)) {
    // Authentication middleware rejects the request before the route can make changes.
    const refreshed = await recoverRecruiterSession(session);
    if (!refreshed) throw new ApiUnavailableError("Your session expired. Please sign in again.", 401);
    headers.set("Authorization", `Bearer ${refreshed.access_token}`);
    res = await send();
    if (await isRejectedSession(res)) {
      await clearRejectedSession(refreshed);
      throw new ApiUnavailableError("Your session expired. Please sign in again.", 401);
    }
  }

  if (!res.ok) {
    let detail = res.statusText;
    try {
      const errJson = (await res.json()) as { message?: string; errors?: unknown };
      if (errJson.message) detail = errJson.message;
    } catch {
      // ignore non-JSON bodies
    }
    throw new ApiUnavailableError(`API ${res.status}: ${detail}`, res.status);
  }

  const json = (await res.json()) as ApiResponse<T>;
  if (!json.success) {
    throw new ApiUnavailableError(json.message || "API request failed");
  }

  return json.data;
}

/** Try backend API; return null on failure. Pass `onError` to surface the message. */
export async function tryApiRequest<T>(
  path: string,
  options: RequestInit = {},
  onError?: (message: string) => void,
): Promise<T | null> {
  if (!isApiEnabled()) return null;
  try {
    return await apiRequest<T>(path, options);
  } catch (err) {
    if (onError && err instanceof Error) onError(err.message);
    return null;
  }
}
