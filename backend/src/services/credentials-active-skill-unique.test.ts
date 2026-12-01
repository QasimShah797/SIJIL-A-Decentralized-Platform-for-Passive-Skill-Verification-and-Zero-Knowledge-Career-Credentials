import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  allowsMultipleActiveVersionedCredentials,
  conflictsLegacyActiveSkillUnique,
  conflictsVersionCredentialOnce,
  type ActiveCredentialUniqueProbe,
} from "./credentials-active-skill-unique";

const learner = "learner-1";

function row(
  partial: Partial<ActiveCredentialUniqueProbe> & Pick<ActiveCredentialUniqueProbe, "skillName">,
): ActiveCredentialUniqueProbe {
  return {
    userId: learner,
    revokedAt: null,
    competencyVersionId: null,
    ...partial,
  };
}

describe("credentials active skill uniqueness (version-aware)", () => {
  it("still blocks a second legacy active credential for the same skill", () => {
    const existing = [row({ skillName: "Java" })];
    assert.equal(
      conflictsLegacyActiveSkillUnique(existing, row({ skillName: "Java" })),
      true,
    );
  });

  it("allows a new versioned credential beside an earlier version of the same skill", () => {
    const existing = [
      row({ skillName: "Java", competencyVersionId: "version-1" }),
    ];
    const candidate = row({ skillName: "Java", competencyVersionId: "version-2" });
    assert.equal(conflictsLegacyActiveSkillUnique(existing, candidate), false);
    assert.equal(conflictsVersionCredentialOnce(existing, candidate), false);
    assert.equal(allowsMultipleActiveVersionedCredentials(existing, candidate), true);
  });

  it("rejects replaying the same competency_version_id", () => {
    const existing = [
      row({ skillName: "Java", competencyVersionId: "version-1" }),
    ];
    const candidate = row({ skillName: "Java", competencyVersionId: "version-1" });
    assert.equal(conflictsVersionCredentialOnce(existing, candidate), true);
    assert.equal(allowsMultipleActiveVersionedCredentials(existing, candidate), false);
  });

  it("does not treat revoked historical credentials as conflicts", () => {
    const existing = [
      row({ skillName: "Java", competencyVersionId: "version-1", revokedAt: "2026-01-01T00:00:00.000Z" }),
      row({ skillName: "Java" }),
    ];
    assert.equal(
      conflictsLegacyActiveSkillUnique(existing, row({ skillName: "Java" })),
      true,
      "one active legacy row still blocks another legacy row",
    );
    assert.equal(
      allowsMultipleActiveVersionedCredentials(
        existing,
        row({ skillName: "Java", competencyVersionId: "version-2" }),
      ),
      true,
    );
  });
});
