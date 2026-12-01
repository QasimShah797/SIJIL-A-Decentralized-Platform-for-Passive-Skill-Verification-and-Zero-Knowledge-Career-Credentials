import { Router } from "express";
import { asyncHandler } from "../utils/asyncHandler";
import { githubSignIn } from "../controllers/github-signin.controller";
import { z } from "zod";
import { authMiddleware } from "../middleware/auth.middleware";
import { rateLimit } from "../middleware/rateLimit.middleware";
import { deleteAuthenticatedAccount } from "../services/account-deletion.service";

const router = Router();

router.post("/github-signin", asyncHandler(githubSignIn));
router.post("/account-deletion", authMiddleware, rateLimit({ windowMs: 60_000, max: 5 }), asyncHandler(async (req, res) => {
  z.object({ confirmation: z.literal("DELETE") }).strict().parse(req.body);
  await deleteAuthenticatedAccount(req.user!);
  res.json({ success: true, message: "Account deleted.", data: null });
}));

export default router;
