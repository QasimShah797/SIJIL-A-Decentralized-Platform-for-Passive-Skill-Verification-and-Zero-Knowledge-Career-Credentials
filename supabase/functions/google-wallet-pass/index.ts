import { corsHeaders, json, parseTokenFromUrl } from "../_shared/public-credential.ts";
import { forwardPublicCredential } from "../_shared/public-credential-proxy.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders() });
  if (req.method !== "GET") return json({ error: "Method not allowed" }, 405);
  const token = parseTokenFromUrl(req, "google-wallet-pass");
  if (!token) return json({ error: "shareToken is required" }, 400);
  return forwardPublicCredential(token, undefined, "google-wallet");
});
