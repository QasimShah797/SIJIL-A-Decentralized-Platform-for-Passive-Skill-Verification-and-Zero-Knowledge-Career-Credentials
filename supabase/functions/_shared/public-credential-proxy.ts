import { corsHeaders, json } from "./public-credential.ts";

/** Public credential endpoints share the backend's version binding and disclosure policy. */
export async function forwardPublicCredential(
  token: string,
  competencyId?: string,
  exportPath?: "resume.pdf" | "apple-wallet" | "google-wallet",
): Promise<Response> {
  if (!/^[\w-]{16,128}$/.test(token) || (competencyId !== undefined && !/^[\w-]{1,128}$/.test(competencyId))) {
    return json({ error: "Invalid public credential link" }, 400);
  }
  const base = Deno.env.get("BACKEND_PUBLIC_URL")?.replace(/\/$/, "");
  if (!base) return json({ error: "Public credential service unavailable" }, 503);
  const path = competencyId ? `${token}/competencies/${competencyId}` : exportPath ? `${token}/${exportPath}` : token;
  try {
    const result = await fetch(`${base}/api/public/credentials/${path}`, {
      signal: AbortSignal.timeout(8_000),
      redirect: "error",
    });
    const headers = new Headers({
      ...corsHeaders(), "Content-Type": result.headers.get("Content-Type") ?? "application/json", "Cache-Control": "no-store",
    });
    const disposition = result.headers.get("Content-Disposition");
    if (disposition) headers.set("Content-Disposition", disposition);
    return new Response(result.body, {
      status: result.status,
      headers,
    });
  } catch {
    return json({ error: "Public credential service unavailable" }, 503);
  }
}
