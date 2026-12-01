import { Router } from "express";
import { asyncHandler } from "../utils/asyncHandler";
import { githubSignIn } from "../controllers/github-signin.controller";
import { z } from "zod";
import { authMiddleware } from "../middleware/auth.middleware";
import { rateLimit } from "../middleware/rateLimit.middleware";
import { deleteAuthenticatedAccount } from "../services/account-deletion.service";

const router = Router();

router.post("/github-signin", asyncHandler(githubSignIn));
// Tight limit: password re-checks and a few retries must still fit; UI also blocks in-flight duplicates.
router.post("/account-deletion", authMiddleware, rateLimit({ windowMs: 60_000, max: 12 }), asyncHandler(async (req, res) => {
  const body = z.object({
    confirmation: z.literal("DELETE"),
    password: z.string().min(1).max(200).optional(),
  }).strict().parse(req.body);
  await deleteAuthenticatedAccount(req.user!, body);
  res.json({ success: true, message: "Account deleted.", data: null });
}));

export default router;
