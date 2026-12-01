import { corsHeaders, json, parseTokenFromUrl } from "../_shared/public-credential.ts";
import { forwardPublicCredential } from "../_shared/public-credential-proxy.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders() });
  if (req.method !== "GET") return json({ error: "Method not allowed" }, 405);
  const url = new URL(req.url);
  const parts = url.pathname.split("/").filter(Boolean);
  const index = parts.indexOf("public-competency");
  const token = parseTokenFromUrl(req, "public-competency");
  const competencyId = index >= 0 && parts[index + 2] ? decodeURIComponent(parts[index + 2])
    : url.searchParams.get("competencyId");
  if (!token || !competencyId) return json({ error: "shareToken and competencyId are required" }, 400);
  return forwardPublicCredential(token, competencyId);
});
