/**
 * Semantics for active credential uniqueness under longitudinal versions.
 * Database index SQL lives in
 * supabase/migrations/20261201214500_credentials_versioned_active_skill_unique.sql
 * (not applied until approved).
 */

export type ActiveCredentialUniqueProbe = {
  userId: string;
  skillName: string;
  revokedAt: string | null;
  competencyVersionId: string | null;
};

export function normalSkillName(skillName: string): string {
  return skillName.trim().toLowerCase();
}

/**
 * Legacy path (no competency_version_id): at most one non-revoked credential
 * per learner + skill. Versioned credentials are excluded from this rule.
 */
export function conflictsLegacyActiveSkillUnique(
  existing: ActiveCredentialUniqueProbe[],
  candidate: ActiveCredentialUniqueProbe,
): boolean {
  if (candidate.revokedAt || candidate.competencyVersionId) return false;
  const skill = normalSkillName(candidate.skillName);
  if (!skill) return false;
  return existing.some((row) =>
    !row.revokedAt
    && !row.competencyVersionId
    && row.userId === candidate.userId
    && normalSkillName(row.skillName) === skill,
  );
}

/**
 * Versioned path: many active credentials for the same skill are allowed, but
 * two rows must not share the same competency_version_id.
 */
export function conflictsVersionCredentialOnce(
  existing: ActiveCredentialUniqueProbe[],
  candidate: ActiveCredentialUniqueProbe,
): boolean {
  const versionId = candidate.competencyVersionId?.trim() ?? "";
  if (!versionId) return false;
  return existing.some((row) => (row.competencyVersionId ?? "").trim() === versionId);
}

export function allowsMultipleActiveVersionedCredentials(
  existing: ActiveCredentialUniqueProbe[],
  candidate: ActiveCredentialUniqueProbe,
): boolean {
  if (!candidate.competencyVersionId || candidate.revokedAt) return false;
  if (conflictsVersionCredentialOnce(existing, candidate)) return false;
  // Same skill, different version ids, both active → allowed after index fix.
  return !conflictsLegacyActiveSkillUnique(existing, candidate);
}
