/**
 * HTTP client for the SIJIL custom backend API.
 * Falls back gracefully when VITE_API_BASE_URL is unset or the API is unreachable.
 */
import { supabase } from "@/integrations/supabase/client";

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

export async function apiRequest<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  if (!BASE_URL) throw new ApiUnavailableError("VITE_API_BASE_URL not configured");

  const headers = await getAuthHeaders();
  let res: Response;
  try {
    res = await fetch(`${BASE_URL}${path}`, {
      ...options,
      cache: "no-store",
      headers: { ...headers, ...(options.headers as Record<string, string> | undefined) },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Network error";
    if (/failed to fetch|networkerror|load failed/i.test(message)) {
      throw new ApiUnavailableError(
        "Cannot reach the SIJIL API. Start the backend with `npm run dev` in the backend folder (http://localhost:5000).",
      );
    }
    throw new ApiUnavailableError(message);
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
