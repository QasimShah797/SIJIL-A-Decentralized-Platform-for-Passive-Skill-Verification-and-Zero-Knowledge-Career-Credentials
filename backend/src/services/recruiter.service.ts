/**
 * Recruiter verification, candidate lookup, and search with selective disclosure.
 */
import { supabaseService } from "./supabase.service";
import { env } from "../config/env";
import { getUserSupabase } from "../config/supabase";
import { AppError } from "../utils/AppError";
import { resolveLearnerDisplayName } from "../utils/learnerDisplayName";
import { CredentialView } from "../types/credentials.types";
import type { CredentialVerifyResult } from "./credential-verify";
import { verifyPublicCredential } from "./credential-verify.service";
import {
  assertRecruiterCredentialAccess,
  classifyRecruiterCredentialAccess,
  pinnedRecruiterCredentialId,
  recruiterVerifyCredential,
} from "./recruiter-verify";
import {
  findCredentialForLearnerCompetency,
  loadCredentialByIdOrUri,
} from "./credential-verify.service";
import { canReadLearnerData, type AuthCaller } from "./learner-access";
import { DIRECT_RECRUITER_SHARE, directRecipientId, isAllRecruiterShare, shareVisibleToRecruiter } from "./share-directory";
import type { SupabaseClient } from "@supabase/supabase-js";
import { redactExactValues, recruiterShareExactPreferences } from "../utils/exact-value-redaction";
import { recruiterEvidenceForPresentation } from "./recruiter-evidence-details";
import { hasValidSharedPayloadSignature } from "./shared-zkp-verification";
import {
  DEFAULT_DISCLOSURE_PREFERENCES,
  disclosurePreferencesStore,
  type DisclosurePreferencesStore,
} from "./disclosure-preferences.service";

type ShareRow = Record<string, unknown>;
type ProfileRow = {
  user_id: string;
  first_name: string | null;
  last_name: string | null;
  username?: string | null;
  university_email?: string | null;
  institution_name: string | null;
  skills_summary?: string | null;
  career_goal?: string | null;
  avatar_url?: string | null;
};

export interface DisclosedClaim {
  id: string;
  label: string;
  value: string;
}

export interface SharedCredentialView {
  presentationId: string;
  source: "wallet_share" | "credential_share";
  title: string;
  subtitle: string | null;
  skill: string | null;
  status: "Active";
  selectedFields: string[];
  disclosedFields: DisclosedClaim[];
  disclosedPayload: Record<string, unknown>;
  hiddenFieldCount: number;
  createdAt: string;
  expiresAt: string | null;
  token: string | null;
  proofType: string | null;
  /** Issued credential id when this share covers an issued credential (opaque id only). */
  credentialId?: string | null;
}

export interface CandidateView {
  id: string;
  name: string;
  topSkill: string;
  evidence: number;
  reviews: number;
  attestation: "Approved" | "Partial" | "Pending";
  institution: string;
  credentialCount: number;
  avatarUrl?: string | null;
  skillsSummary?: string | null;
  careerGoal?: string | null;
  searchableSkills?: string[];
  verifiedSkills?: string[];
  skillEvidence?: {
    skill: string;
    githubRecords: number;
    lmsRecords: number;
    reviews: number;
    practicalTask: "Submitted" | "Auto-Submitted" | "—";
  }[];
  sharedAt?: string | null;
  /** Count of privateResults with status confirmed across active shares. */
  confirmedPrivateResults?: number;
}

export interface CandidateDetailView extends CandidateView {
  sharedCredentials: SharedCredentialView[];
}

export interface VerifyCredentialResult {
  credential: Partial<CredentialView>;
  disclosedFields: { id: string; label: string; value: string }[];
  presentationStatus: "Active" | "Expired" | "Revoked";
  candidateId?: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asText(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function isActiveShare(params: {
  revoked?: boolean | null;
  revokedAt?: string | null;
  expiresAt?: string | null;
}): boolean {
  if (params.revoked || params.revokedAt) return false;
  if (!params.expiresAt) return true;
  const expires = new Date(params.expiresAt).getTime();
  if (Number.isNaN(expires)) return true;
  return expires > Date.now();
}

function titleCaseLabel(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

function claimValue(value: unknown): string {
  if (value == null) return "—";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

function flattenDisclosedPayload(value: unknown, prefix = ""): DisclosedClaim[] {
  if (value == null) return [];
  if (Array.isArray(value)) {
    if (value.length === 0) return [];
    const primitives = value.every((item) => item == null || typeof item !== "object");
    if (primitives) {
      return [{
        id: prefix || "value",
        label: titleCaseLabel(prefix.split(".").pop() || prefix || "Value"),
        value: value.map((item) => claimValue(item)).join(", "),
      }];
    }
    return value.flatMap((item, index) =>
      flattenDisclosedPayload(item, prefix ? `${prefix}.${index}` : String(index)),
    );
  }
  const record = asRecord(value);
  if (record) {
    return Object.entries(record).flatMap(([key, nested]) =>
      flattenDisclosedPayload(nested, prefix ? `${prefix}.${key}` : key),
    );
  }
  if (prefix === "") return [];
  return [{
    id: prefix,
    label: titleCaseLabel(prefix.split(".").pop() || prefix),
    value: claimValue(value),
  }];
}

function mapWalletShare(
  row: Record<string, unknown>,
  credentialId: string | null = null,
): SharedCredentialView | null {
  if (!isActiveShare({
    revokedAt: asText(row.revoked_at),
    expiresAt: asText(row.expires_at),
  })) {
    return null;
  }

  const payload = asRecord(row.disclosed_payload) ?? {};
  const selectedFields = Array.isArray(row.selected_fields)
    ? row.selected_fields.filter((item): item is string => typeof item === "string")
    : [];
  const { recruiterEvidenceDetails: _detailSnapshot, ...claimPayload } = payload;
  const disclosedFields = flattenDisclosedPayload(claimPayload);
  if (disclosedFields.length === 0 && Object.keys(payload).length === 0) return null;

  const competency = asRecord(payload.competency);
  const skill = asText(competency?.name);

  return {
    presentationId: asText(row.id) ?? "wallet-share",
    source: "wallet_share",
    title: skill ?? "Shared competency",
    subtitle: asText(competency?.domain),
    skill,
    status: "Active",
    selectedFields,
    disclosedFields,
    disclosedPayload: payload,
    hiddenFieldCount: 0,
    createdAt: asText(row.created_at) ?? new Date().toISOString(),
    expiresAt: asText(row.expires_at),
    token: null,
    proofType: asText(row.proof_type),
    credentialId,
  };
}

function mapCredentialShare(row: Record<string, unknown>): SharedCredentialView | null {
  if (!isActiveShare({
    revoked: Boolean(row.revoked),
    expiresAt: asText(row.expires_at),
  })) {
    return null;
  }

  const disclosedFields = Array.isArray(row.disclosed_fields)
    ? row.disclosed_fields.flatMap((item) => {
        const record = asRecord(item);
        if (!record) return [];
        const id = asText(record.id);
        const label = asText(record.label);
        if (!id || !label) return [];
        return [{ id, label, value: claimValue(record.value) }];
      })
    : [];

  if (disclosedFields.length === 0) return null;

  const byId = (id: string) => disclosedFields.find((field) => field.id === id)?.value ?? null;
  const hiddenFields = Array.isArray(row.hidden_fields)
    ? row.hidden_fields.filter((item): item is string => typeof item === "string")
    : [];
  const proof = asRecord(row.proof);

  return {
    presentationId: `credential-share:${asText(row.created_at) ?? "unknown"}`,
    source: "credential_share",
    title: byId("credentialName") ?? byId("skill") ?? "Shared credential",
    subtitle: byId("issuer"),
    skill: byId("skill"),
    status: "Active",
    selectedFields: disclosedFields.map((field) => field.id),
    disclosedFields,
    disclosedPayload: Object.fromEntries(disclosedFields.map((field) => [field.id, field.value])),
    hiddenFieldCount: hiddenFields.length,
    createdAt: asText(row.created_at) ?? new Date().toISOString(),
    expiresAt: asText(row.expires_at),
    token: null,
    proofType: asText(proof?.type),
  };
}

function countDisclosedEvidence(credential: SharedCredentialView): number {
  const summary = credential.disclosedFields.find((field) => field.id === "evidenceSummary");
  if (summary) {
    const match = summary.value.match(/(\d+)/);
    if (match) return Number(match[1]);
  }
  const evidence = asRecord(credential.disclosedPayload.evidence);
  if (!evidence) return 0;
  return Object.values(evidence).reduce<number>((total, item) => {
    if (Array.isArray(item)) return total + item.length;
    const nested = asRecord(item);
    if (!nested) return total;
    return total + Object.values(nested).reduce<number>((inner, value) => (
      inner + (Array.isArray(value) ? value.length : 0)
    ), 0);
  }, 0);
}

function attestationFromShared(credentials: SharedCredentialView[]): CandidateView["attestation"] {
  if (!credentials.length) return "Pending";
  const statuses = credentials.flatMap((credential) => {
    const fromFields = credential.disclosedFields
      .filter((field) => field.id === "verification" || field.id.endsWith("verificationStatus"))
      .map((field) => field.value);
    const status = asRecord(credential.disclosedPayload.status);
    if (asText(status?.verificationStatus)) fromFields.push(String(status?.verificationStatus));
    return fromFields;
  });
  if (!statuses.length) return "Partial";
  const approved = statuses.filter((value) => /verified|approved|attested|issued/i.test(value)).length;
  if (approved === statuses.length) return "Approved";
  if (approved > 0) return "Partial";
  return "Pending";
}

function countConfirmedPrivateResults(credentials: SharedCredentialView[]): number {
  return credentials.reduce((total, credential) => {
    const raw = Array.isArray(credential.disclosedPayload.privateResults)
      ? credential.disclosedPayload.privateResults
      : [];
    return total + raw.filter((item) => {
      const record = asRecord(item);
      return record && record.status === "confirmed" && record.proofType === "Groth16";
    }).length;
  }, 0);
}

/** Recruiter directory reads bypass learner RLS — route is auth-gated in middleware. */
const DIRECTORY_PROFILE_BASE =
  "user_id, first_name, last_name, username, university_email, institution_name, avatar_url";
const DIRECTORY_PROFILE_SELECT = `${DIRECTORY_PROFILE_BASE}, skills_summary, career_goal`;

function isMissingCareerColumnError(message: string): boolean {
  return /skills_summary|career_goal|column|schema cache/i.test(message);
}

async function fetchAllDirectoryProfiles(client: SupabaseClient = supabaseService.client) {
  const result = await client.from("learner_profiles").select(DIRECTORY_PROFILE_SELECT);
  if (result.error && isMissingCareerColumnError(result.error.message)) {
    return client.from("learner_profiles").select(DIRECTORY_PROFILE_BASE);
  }
  return result;
}

async function fetchDirectoryProfilesByIds(
  ids: string[],
  client: SupabaseClient = supabaseService.client,
) {
  const uniqueIds = [...new Set(ids.filter(Boolean))];
  if (!uniqueIds.length) return { data: [] as ProfileRow[], error: null };

  const result = await client
    .from("learner_profiles")
    .select(DIRECTORY_PROFILE_SELECT)
    .in("user_id", uniqueIds);

  if (result.error && isMissingCareerColumnError(result.error.message)) {
    return client.from("learner_profiles").select(DIRECTORY_PROFILE_BASE).in("user_id", uniqueIds);
  }
  return result;
}

function profileCardFields(profile: ProfileRow | null | undefined): Pick<CandidateView, "avatarUrl" | "skillsSummary" | "careerGoal"> {
  return {
    avatarUrl: asText(profile?.avatar_url),
    skillsSummary: asText(profile?.skills_summary),
    careerGoal: asText(profile?.career_goal),
  };
}

async function fetchDirectoryProfile(learnerId: string): Promise<ProfileRow | null> {
  const { data, error } = await fetchDirectoryProfilesByIds([learnerId]);
  if (error) throw new AppError(error.message, 500);
  return (data?.[0] as ProfileRow | undefined) ?? null;
}

function extractDisclosedLearnerName(credentials: SharedCredentialView[]): string | null {
  for (const credential of credentials) {
    const learner = asRecord(credential.disclosedPayload.learner);
    const fromPayload = asText(learner?.name);
    if (fromPayload) return fromPayload;

    const fromField = credential.disclosedFields.find(
      (field) => field.id === "learner.name" || (field.id === "name" && /name/i.test(field.label)),
    );
    if (fromField?.value && fromField.value !== "—") return fromField.value;
  }
  return null;
}

function pickRecruiterDisplayName(...candidates: (string | null | undefined)[]): string {
  for (const name of candidates) {
    const trimmed = name?.trim();
    if (trimmed && trimmed !== "Learner") return trimmed;
  }
  const fallback = candidates.find((name) => name?.trim())?.trim();
  return fallback || "Learner";
}

function extractDisclosedCareerInfo(credentials: SharedCredentialView[]): {
  skillsSummary: string | null;
  careerGoal: string | null;
} {
  let skillsSummary: string | null = null;
  let careerGoal: string | null = null;

  for (const credential of credentials) {
    const learner = asRecord(credential.disclosedPayload.learner);
    if (!skillsSummary) {
      skillsSummary = asText(learner?.skillsSummary) ?? asText(learner?.skills_summary);
    }
    if (!careerGoal) {
      careerGoal = asText(learner?.careerGoal) ?? asText(learner?.career_goal);
    }

    for (const field of credential.disclosedFields) {
      const id = field.id.toLowerCase();
      if (
        !skillsSummary
        && (
          id === "learner.skillssummary"
          || id === "learner.skills_summary"
          || id === "learner_skills_summary"
          || id.endsWith(".skillssummary")
          || id.endsWith(".skills_summary")
          || /skills summary|academic interests/i.test(field.label)
        )
      ) {
        skillsSummary = asText(field.value);
      }
      if (
        !careerGoal
        && (
          id === "learner.careergoal"
          || id === "learner.career_goal"
          || id === "learner_career_goal"
          || id.endsWith(".careergoal")
          || id.endsWith(".career_goal")
          || /career goal/i.test(field.label)
        )
      ) {
        careerGoal = asText(field.value);
      }
    }

    if (skillsSummary && careerGoal) break;
  }

  return { skillsSummary, careerGoal };
}

function resolveCareerFields(
  profile: ProfileRow | null | undefined,
  shares: SharedCredentialView[],
): Pick<CandidateView, "skillsSummary" | "careerGoal"> {
  const fromProfile = profileCardFields(profile);
  const disclosed = extractDisclosedCareerInfo(shares);
  return {
    skillsSummary: fromProfile.skillsSummary ?? disclosed.skillsSummary,
    careerGoal: fromProfile.careerGoal ?? disclosed.careerGoal,
  };
}

function asRecords(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
    : [];
}

function disclosedSkillNames(shares: SharedCredentialView[]): string[] {
  const seen = new Set<string>();
  const names: string[] = [];
  const add = (value: string | null | undefined) => {
    const trimmed = value?.trim() ?? "";
    const key = trimmed.toLowerCase();
    if (!trimmed || trimmed === "—" || seen.has(key)) return;
    seen.add(key);
    names.push(trimmed);
  };

  for (const share of shares) {
    const payload = share.disclosedPayload ?? {};
    const competency = asRecord(payload.competency);
    const skillRows = asRecords(payload.skills);
    if (skillRows.length > 0) {
      for (const row of skillRows) add(asText(row.name));
    } else {
      add(share.skill ?? share.title ?? asText(competency?.name));
    }
  }

  return names;
}

function countGithubBlock(value: unknown): { count: number; languages: string[] } {
  const github = asRecord(value);
  if (!github) return { count: 0, languages: [] };
  const rows = [
    ...asRecords(github.repos),
    ...asRecords(github.evidenceRecords),
    ...asRecords(github.activities),
  ];
  return {
    count: rows.length,
    languages: rows
      .map((row) => asText(row.primary_language) ?? asText(row.language))
      .filter((item): item is string => Boolean(item)),
  };
}

function countLmsBlock(value: unknown): number {
  const lms = asRecord(value);
  if (!lms) return 0;
  return asRecords(lms.assignments).length
    + asRecords(lms.evidence).length
    + asRecords(lms.importedEvidence).length
    + asRecords(lms.grades).length
    + asRecords(lms.courses).length;
}

function skillEvidenceFromShares(shares: SharedCredentialView[]): NonNullable<CandidateView["skillEvidence"]> {
  const byName = new Map<string, NonNullable<CandidateView["skillEvidence"]>[number]>();
  const add = (
    skill: string | null,
    patch: Partial<NonNullable<CandidateView["skillEvidence"]>[number]>,
  ) => {
    const name = skill?.trim();
    if (!name || name === "—") return;
    const key = name.toLowerCase();
    const existing = byName.get(key) ?? {
      skill: name,
      githubRecords: 0,
      lmsRecords: 0,
      reviews: 0,
      practicalTask: "—" as const,
    };
    existing.githubRecords += patch.githubRecords ?? 0;
    existing.lmsRecords += patch.lmsRecords ?? 0;
    existing.reviews += patch.reviews ?? 0;
    if (existing.practicalTask === "—" && patch.practicalTask && patch.practicalTask !== "—") {
      existing.practicalTask = patch.practicalTask;
    }
    byName.set(key, existing);
  };

  for (const share of shares) {
    const payload = share.disclosedPayload ?? {};
    const fields = share.selectedFields ?? [];
    const allowGithub = fields.length === 0 || fields.includes("github_evidence") || fields.includes("complete_evidence_package");
    const allowLms = fields.length === 0 || fields.includes("lms_evidence") || fields.includes("complete_evidence_package");
    const packageEvidence = asRecord(payload.evidence) ?? asRecord(payload.complete_evidence_package) ?? {};
    const skillRows = asRecords(payload.skills);
    const rows = skillRows.length > 0
      ? skillRows
      : [{ name: share.skill ?? share.title, evidence: packageEvidence }];
    const usePackageFallback = rows.length <= 1;

    for (const row of rows) {
      const snapshot = asRecord(row.evidence);
      const github = countGithubBlock(snapshot?.github);
      const packageGithub = allowGithub ? countGithubBlock(packageEvidence.github) : { count: 0, languages: [] };
      const githubRecords = snapshot
        ? github.count
        : (usePackageFallback ? packageGithub.count : 0);
      const lmsRecords = snapshot
        ? countLmsBlock(snapshot.lms)
        : (usePackageFallback && allowLms ? countLmsBlock(packageEvidence.lms) : 0);
      const reviews = snapshot
        ? asRecords(snapshot.peerReviews).length
        : (usePackageFallback ? asRecords(packageEvidence.peerReviews).length : 0);
      const practical = snapshot
        ? asRecord(snapshot.practicalTask)
        : (usePackageFallback ? asRecord(packageEvidence.practicalTask) : null);
      const task = practical && (practical.latestAttempt || asRecords(practical.attemptHistory).length)
        ? "Submitted" as const
        : "—" as const;
      add(asText(row.name) ?? share.skill ?? share.title, {
        githubRecords,
        lmsRecords,
        reviews,
        practicalTask: task,
      });
      const languages = snapshot ? github.languages : (usePackageFallback ? packageGithub.languages : []);
      for (const language of languages) {
        add(language, { githubRecords: Math.max(1, githubRecords) });
      }
    }
  }

  return [...byName.values()];
}

function collectCandidateSearchSkills(params: {
  shares?: SharedCredentialView[];
  skillsSummary?: string | null;
  topSkill?: string | null;
}): string[] {
  const values = new Set<string>();
  const add = (value: string | null | undefined) => {
    const trimmed = value?.trim();
    if (trimmed && trimmed !== "—") values.add(trimmed);
  };

  for (const share of params.shares ?? []) {
    add(share.skill);
    add(share.title);
    add(share.subtitle);
    const competency = asRecord(share.disclosedPayload.competency);
    add(asText(competency?.name));
    add(asText(competency?.domain));
    for (const row of asRecords(share.disclosedPayload.skills)) add(asText(row.name));
  }
  for (const signal of skillEvidenceFromShares(params.shares ?? [])) add(signal.skill);

  add(params.topSkill);
  for (const token of (params.skillsSummary ?? "").split(/[,;]+/)) {
    add(token);
  }

  return [...values];
}

function candidateMatchesSkillQuery(candidate: CandidateView, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (candidate.name.toLowerCase().includes(q)) return true;
  if (candidate.topSkill.toLowerCase().includes(q)) return true;
  if (candidate.skillsSummary?.toLowerCase().includes(q)) return true;
  if (candidate.careerGoal?.toLowerCase().includes(q)) return true;
  return (candidate.searchableSkills ?? []).some((skill) => skill.toLowerCase().includes(q));
}

async function resolveDirectoryDisplayName(
  learnerId: string,
  profile?: ProfileRow | null,
): Promise<string> {
  const row = profile ?? await fetchDirectoryProfile(learnerId);
  let name = resolveLearnerDisplayName(row ?? undefined);
  if (name !== "Learner") return name;

  try {
    const { data, error } = await supabaseService.client.auth.admin.getUserById(learnerId);
    if (!error && data?.user) {
      const metaName = data.user.user_metadata?.full_name;
      if (typeof metaName === "string" && metaName.trim()) {
        return metaName.trim();
      }
      const email = data.user.email?.trim();
      if (email) {
        name = resolveLearnerDisplayName({ university_email: email });
        if (name !== "Learner") return name;
      }
    }
  } catch {
    // auth.admin requires a service-role key; ignore when unavailable in dev.
  }

  return name;
}

/** Use service role when configured; otherwise fall back to the recruiter session for RLS. */
function recruiterDb(accessToken?: string): SupabaseClient {
  const hasDedicatedServiceRole = env.SUPABASE_SERVICE_ROLE_KEY !== env.SUPABASE_ANON_KEY;
  if (hasDedicatedServiceRole) return supabaseService.client;
  if (accessToken) return getUserSupabase(accessToken);
  return supabaseService.client;
}

async function redactShareRows<T extends Record<string, unknown>>(
  rows: T[],
  learnerIdOf: (row: T) => string | null | undefined,
): Promise<T[]> {
  const prefsByLearner = new Map<string, Awaited<ReturnType<DisclosurePreferencesStore["get"]>>>();
  const asOf = new Date().toISOString();
  const out: T[] = [];
  for (const row of rows) {
    const payload = asRecord(row.disclosed_payload);
    if ((row.proof_value || payload?.shareKind === DIRECT_RECRUITER_SHARE || isAllRecruiterShare(payload))
      && !hasValidSharedPayloadSignature(row)) continue;
    if (payload && isAllRecruiterShare(payload) && payload.recruiterEvidenceConsent === "selected-details-v1") {
      const { privateResults: _privateResults, ...disclosedFields } = payload;
      const redacted = redactExactValues(disclosedFields, recruiterShareExactPreferences(payload), asOf);
      const details = recruiterEvidenceForPresentation(payload, asText(row.competency_id) ?? "", row.selected_fields);
      out.push({ ...row, disclosed_payload: details ? { ...redacted, recruiterEvidenceDetails: details } : redacted });
      continue;
    }
    const learnerId = learnerIdOf(row) ?? "";
    let prefs = prefsByLearner.get(learnerId);
    if (!prefs) {
      prefs = learnerId
        ? await disclosurePreferencesStore().get(learnerId)
        : { ...DEFAULT_DISCLOSURE_PREFERENCES };
      prefsByLearner.set(learnerId, prefs);
    }
    if (!payload) {
      out.push(row);
      continue;
    }
    const { privateResults: _privateResults, ...disclosedFields } = payload;
    out.push({ ...row, disclosed_payload: redactExactValues(disclosedFields, prefs, asOf) });
  }
  return out;
}

async function fetchActiveShareRows(db: SupabaseClient, recruiterUserId: string): Promise<ShareRow[]> {
  const { data, error } = await db
    .from("selective_disclosure_presentations")
    .select("id, learner_id, competency_id, selected_fields, selection_mode, disclosed_payload, payload_hash, proof_type, proof_value, verification_method, expires_at, revoked_at, created_at")
    .is("revoked_at", null)
    .order("created_at", { ascending: false })
    .limit(500);

  if (error) {
    if (/schema cache|does not exist|could not find the table/i.test(error.message)) return [];
    throw new AppError(error.message, 500);
  }

  const active = (data ?? []).filter((row) =>
    shareVisibleToRecruiter({
      revokedAt: asText(row.revoked_at),
      expiresAt: asText(row.expires_at),
      disclosedPayload: row.disclosed_payload,
      recruiterUserId,
    }),
  ) as ShareRow[];
  return redactShareRows(active, (row) => asText(row.learner_id));
}

function groupSharesByLearner(rows: ShareRow[]): Map<string, SharedCredentialView[]> {
  const grouped = new Map<string, SharedCredentialView[]>();
  for (const row of rows) {
    const learnerId = asText(row.learner_id);
    if (!learnerId) continue;
    const mapped = mapWalletShare(row);
    if (!mapped) continue;
    const existing = grouped.get(learnerId) ?? [];
    existing.push(mapped);
    grouped.set(learnerId, dedupeSharedCredentials(existing));
  }
  return grouped;
}

function buildCandidateFromShares(
  learnerId: string,
  shares: SharedCredentialView[],
  profile: ProfileRow | null | undefined,
  reviewCount: number,
  displayName: string,
): CandidateView {
  const topSkill = shares.find((item) => item.skill)?.skill ?? "—";
  const evidence = shares.reduce((total, item) => total + countDisclosedEvidence(item), 0);

  const cardFields = profileCardFields(profile);
  const careerFields = resolveCareerFields(profile, shares);

  return {
    id: learnerId,
    name: displayName,
    topSkill,
    evidence,
    reviews: reviewCount,
    attestation: attestationFromShared(shares),
    institution: (profile?.institution_name as string | undefined) ?? "—",
    credentialCount: shares.length,
    avatarUrl: cardFields.avatarUrl,
    skillsSummary: careerFields.skillsSummary,
    careerGoal: careerFields.careerGoal,
    searchableSkills: collectCandidateSearchSkills({
      shares,
      skillsSummary: careerFields.skillsSummary,
      topSkill,
    }),
    verifiedSkills: disclosedSkillNames(shares),
    skillEvidence: skillEvidenceFromShares(shares),
    sharedAt: shares.reduce<string | null>((latest, item) => {
      if (!latest) return item.createdAt;
      return new Date(item.createdAt).getTime() > new Date(latest).getTime() ? item.createdAt : latest;
    }, null),
    confirmedPrivateResults: countConfirmedPrivateResults(shares),
  };
}

async function listActiveSharedCredentials(
  candidateId: string,
  recruiterUserId: string,
  accessToken?: string,
): Promise<SharedCredentialView[]> {
  const db = recruiterDb(accessToken);
  const { data: walletRows, error: walletError } = await db
    .from("selective_disclosure_presentations")
    .select("id, learner_id, competency_id, selected_fields, selection_mode, disclosed_payload, payload_hash, proof_type, proof_value, verification_method, expires_at, revoked_at, created_at")
    .eq("learner_id", candidateId)
    .is("revoked_at", null);

  if (walletError && !/schema cache|does not exist|could not find the table/i.test(walletError.message)) {
    throw new AppError("Candidate sharing is temporarily unavailable", 503);
  }

  const listedRows = ((walletRows ?? []) as Record<string, unknown>[]).filter((row) =>
    shareVisibleToRecruiter({
      revokedAt: asText(row.revoked_at),
      expiresAt: asText(row.expires_at),
      disclosedPayload: row.disclosed_payload,
      recruiterUserId,
    }),
  );
  const redactedWalletRows = await redactShareRows(listedRows, () => candidateId);
  const shared = (await Promise.all(redactedWalletRows.map(async (row) => {
    const competencyId = asText(row.competency_id);
    if (!competencyId) return mapWalletShare(row);
    const pinnedId = pinnedRecruiterCredentialId(row.disclosed_payload);
    const issued = await (pinnedId ? loadCredentialByIdOrUri(pinnedId)
      : findCredentialForLearnerCompetency(candidateId, competencyId)).catch(() => null);
    const view = mapWalletShare(row, issued?.user_id === candidateId ? issued.id : null);
    if (!view || !issued || issued.user_id !== candidateId) return view;
    return {
      ...view,
      disclosedPayload: {
        ...view.disclosedPayload,
        recruiterCredentialInfo: {
          issuer: issued.issuer_name,
          issuedAt: view.selectedFields.includes("timestamps") ? issued.valid_from : null,
        },
      },
    };
  }))).filter((item): item is SharedCredentialView => item !== null);

  return dedupeSharedCredentials(
    shared.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()),
  );
}

function dedupeSharedCredentials(items: SharedCredentialView[]): SharedCredentialView[] {
  const seen = new Set<string>();
  const unique: SharedCredentialView[] = [];
  for (const item of items) {
    const key = (item.skill ?? item.title).trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
  }
  return unique;
}

async function countPeerReviews(candidateId: string, accessToken?: string): Promise<number> {
  const { count, error } = await recruiterDb(accessToken)
    .from("peer_reviews")
    .select("*", { count: "exact", head: true })
    .eq("learner_user_id", candidateId);

  if (error) return 0;
  return count ?? 0;
}

export class RecruiterService {
  async verifyCredential(
    credentialId: string,
    recruiterUserId: string,
    accessToken?: string,
  ): Promise<CredentialVerifyResult> {
    return recruiterVerifyCredential(credentialId, {
      lookupPresentation: async (token) => {
        const { data: presentation } = await supabaseService.client
          .from("presentations")
          .select("credentials ( id, credential_uri )")
          .eq("token", token)
          .maybeSingle();
        if (!presentation) return null;
        const raw = presentation.credentials as
          | { id?: string; credential_uri?: string }
          | { id?: string; credential_uri?: string }[]
          | null;
        const cred = Array.isArray(raw) ? raw[0] : raw;
        return cred?.id ?? cred?.credential_uri ?? null;
      },
      verify: async (resolvedId) => {
        await this.assertSharedCredentialAccess(resolvedId, recruiterUserId, accessToken);
        return verifyPublicCredential(resolvedId);
      },
    });
  }

  /**
   * Recruiters may verify only credentials covered by an active, authorized share.
   * Does not return undisclosed credential contents — only gates the verify call.
   */
  private async assertSharedCredentialAccess(
    credentialId: string,
    recruiterUserId: string,
    accessToken?: string,
  ): Promise<void> {
    const credential = await loadCredentialByIdOrUri(credentialId);
    if (!credential) {
      // Fall through to public verify so the caller gets a not_found result, not a leak.
      return;
    }

    const db = recruiterDb(accessToken);
    const { data, error } = await db
      .from("selective_disclosure_presentations")
      .select("id, learner_id, competency_id, expires_at, revoked_at, disclosed_payload, payload_hash, proof_value, verification_method, created_at")
      .eq("learner_id", credential.user_id)
      .order("created_at", { ascending: false })
      .limit(200);

    if (error && !/schema cache|does not exist|could not find the table/i.test(error.message)) {
      throw new AppError("Credential verification is temporarily unavailable", 503);
    }

    const shares = ((data ?? []) as Record<string, unknown>[]).filter((row) => {
      const payload = asRecord(row.disclosed_payload);
      return !(row.proof_value || isAllRecruiterShare(payload) || payload?.shareKind === DIRECT_RECRUITER_SHARE)
        || hasValidSharedPayloadSignature(row);
    }).map((row) => ({
      revokedAt: asText(row.revoked_at),
      expiresAt: asText(row.expires_at),
      disclosedPayload: row.disclosed_payload,
      competencyId: asText(row.competency_id),
    }));

    const access = classifyRecruiterCredentialAccess({
      recruiterUserId,
      credentialId: credential.id,
      skillName: credential.skill_name,
      competencyId: null,
      shares,
    });
    assertRecruiterCredentialAccess(access);
  }

  async getCandidate(
    candidateId: string,
    caller: AuthCaller,
    accessToken?: string,
  ): Promise<CandidateDetailView | null> {
    const sharedCredentials = await listActiveSharedCredentials(candidateId, caller.id, accessToken);
    const hasActiveShare = sharedCredentials.length > 0;
    if (!canReadLearnerData({ caller, ownerId: candidateId, hasActiveShare })) {
      throw new AppError("Not authorized to read this candidate", 403);
    }

    if (sharedCredentials.length === 0) return null;

    const name = extractDisclosedLearnerName(sharedCredentials) ?? "Learner";
    const topSkill = sharedCredentials.find((item) => item.skill)?.skill ?? "—";
    const evidence = sharedCredentials.reduce((total, item) => total + countDisclosedEvidence(item), 0);
    const institution = sharedCredentials
      .flatMap((item) => item.disclosedFields)
      .find((field) => field.id === "issuer" || field.id === "institution")
      ?.value ?? "—";

    return {
      id: candidateId,
      name,
      topSkill,
      evidence,
      reviews: 0,
      attestation: attestationFromShared(sharedCredentials),
      institution,
      credentialCount: sharedCredentials.length,
      confirmedPrivateResults: countConfirmedPrivateResults(sharedCredentials),
      sharedCredentials,
    };
  }

  async search(
    query: { q?: string; skill?: string; institution?: string },
    recruiterUserId: string,
    accessToken?: string,
  ): Promise<CandidateView[]> {
    const db = recruiterDb(accessToken);
    const [{ data: profiles, error: profileError }, shareRows] = await Promise.all([
      fetchAllDirectoryProfiles(),
      fetchActiveShareRows(db, recruiterUserId),
    ]);

    if (profileError) throw new AppError("Candidate search is temporarily unavailable", 503);

    const profileById = new Map<string, ProfileRow>(
      (profiles ?? []).map((row) => [row.user_id as string, row as ProfileRow]),
    );
    const walletSharesByLearner = groupSharesByLearner(shareRows);

    const learnerIds = new Set<string>(walletSharesByLearner.keys());

    if (!learnerIds.size) return [];

    const reviewCounts = await Promise.all(
      [...learnerIds].map(async (learnerId) => ({
        learnerId,
        count: await countPeerReviews(learnerId, accessToken),
      })),
    );
    const reviewsByLearner = new Map(reviewCounts.map((item) => [item.learnerId, item.count]));

    let results: CandidateView[] = await Promise.all([...learnerIds].map(async (learnerId) => {
      const profile = profileById.get(learnerId);
      const shared = (walletSharesByLearner.get(learnerId) ?? []).sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
      );
      const reviewCount = reviewsByLearner.get(learnerId) ?? 0;
      const disclosedName = extractDisclosedLearnerName(shared);
      const directoryShare = shared.some((item) => !directRecipientId(item.disclosedPayload) && !isAllRecruiterShare(item.disclosedPayload));
      const directoryName = directoryShare ? await resolveDirectoryDisplayName(learnerId, profile) : null;
      const displayName = pickRecruiterDisplayName(disclosedName, directoryName);
      const visibleProfile = directoryShare ? profile : null;

      return buildCandidateFromShares(learnerId, shared, visibleProfile, reviewCount, displayName);
    }));

    const q = query.q?.trim().toLowerCase();
    if (q) {
      results = results.filter((c) => candidateMatchesSkillQuery(c, q));
    }

    if (query.institution) {
      const inst = query.institution.toLowerCase();
      results = results.filter((c) => c.institution.toLowerCase().includes(inst));
    }

    if (query.skill) {
      results = results.filter((c) => candidateMatchesSkillQuery(c, query.skill!));
    }

    return results.sort((a, b) => {
      if (a.credentialCount !== b.credentialCount) return b.credentialCount - a.credentialCount;
      return a.name.localeCompare(b.name);
    });
  }

  async getCandidateProfileFields(
    ids: string[],
    recruiterUserId: string,
  ): Promise<Record<string, Pick<CandidateView, "avatarUrl" | "skillsSummary" | "careerGoal">>> {
    const uniqueIds = [...new Set(ids.filter(Boolean))];
    if (!uniqueIds.length) return {};

    const [{ data, error }, shareRows] = await Promise.all([
      fetchDirectoryProfilesByIds(uniqueIds),
      fetchActiveShareRows(supabaseService.client, recruiterUserId),
    ]);

    if (error) throw new AppError(error.message, 500);

    const sharesByLearner = groupSharesByLearner(
      shareRows.filter((row) => uniqueIds.includes(asText(row.learner_id) ?? "")),
    );

    const fields: Record<string, Pick<CandidateView, "avatarUrl" | "skillsSummary" | "careerGoal">> = {};
    for (const id of uniqueIds) {
      if (!sharesByLearner.has(id)) continue;
      const shares = sharesByLearner.get(id) ?? [];
      const directoryShare = shares.some((item) => !directRecipientId(item.disclosedPayload) && !isAllRecruiterShare(item.disclosedPayload));
      const profileRow = directoryShare
        ? (data ?? []).find((row) => asText((row as ProfileRow).user_id) === id) as ProfileRow | undefined
        : undefined;
      const fromProfile = profileCardFields(profileRow);
      const disclosed = extractDisclosedCareerInfo(shares);
      fields[id] = {
        avatarUrl: directoryShare ? fromProfile.avatarUrl : null,
        skillsSummary: disclosed.skillsSummary ?? (directoryShare ? fromProfile.skillsSummary : null),
        careerGoal: disclosed.careerGoal ?? (directoryShare ? fromProfile.careerGoal : null),
      };
    }
    return fields;
  }
}

export const recruiterService = new RecruiterService();
