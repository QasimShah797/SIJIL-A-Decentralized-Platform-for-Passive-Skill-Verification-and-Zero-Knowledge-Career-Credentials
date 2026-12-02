/**
 * Zod validation schemas for skill declaration endpoints.
 */
import { z } from "zod";
import { validateCompetencyName } from "../utils/competency-name";

const competencyNameSchema = z.string().superRefine((value, ctx) => {
  const result = validateCompetencyName(value);
  if (!result.ok) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: result.error });
  }
}).transform((value) => {
  const result = validateCompetencyName(value);
  return result.ok ? result.name : value.trim();
});

export const createSkillSchema = z.object({
  name: competencyNameSchema,
  domain: z.string().optional(),
  description: z.string().optional(),
});

export const updateSkillSchema = z.object({
  name: competencyNameSchema.optional(),
  domain: z.string().optional(),
  description: z.string().optional(),
});

export const skillIdParamSchema = z.object({
  id: z.string().uuid(),
});

export const skillEventSchema = z.object({
  type: z.enum(["sync_evidence", "attestation_submitted"]),
});
