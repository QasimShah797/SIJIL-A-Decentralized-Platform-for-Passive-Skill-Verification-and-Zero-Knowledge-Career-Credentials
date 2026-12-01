import {
  declaredCompetencyKey,
  declaredCompetencyNamesEqual,
  githubLanguageToCanonical,
  isProgrammingLanguageSkill,
  matchesCompetencyToken,
} from "./competency-matching.ts";

export type CompetencyMatch = {
  id: string;
  label: string;
  skills: string[];
  preferVerified: boolean;
};

const FRONTEND = ["frontend development", "javascript", "typescript", "react", "html", "css", "next.js", "vue", "ui"];
const BACKEND = ["node", "java", "api", "rest", "express", "python"];
const DATABASE = ["sql", "postgres", "mongodb", "supabase"];
const MOBILE = ["dart", "flutter", "android", "kotlin", "swift", "mobile app development"];

const TAXONOMY: { id: string; label: string; skills: string[] }[] = [
  { id: "frontend", label: "frontend", skills: FRONTEND },
  { id: "backend", label: "backend", skills: BACKEND },
  { id: "database", label: "database", skills: DATABASE },
  { id: "mobile", label: "mobile", skills: MOBILE },
  { id: "full-stack", label: "full-stack", skills: [...FRONTEND, ...BACKEND, ...DATABASE] },
];

export function normalizeSkill(value: string): string {
  return declaredCompetencyKey(value);
}

function normalizeSemantic(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9+#]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Compare declared competency labels for recruiter search/matching.
 * Programming languages: exact canonical keys + token rules (no Java ⊂ JavaScript).
 * Other competencies: case-insensitive equality with controlled substring overlap.
 */
export function skillsMatch(left: string, right: string): boolean {
  const a = left.trim();
  const b = right.trim();
  if (!a || !b) return false;

  if (declaredCompetencyNamesEqual(a, b)) return true;

  const aIsLang = isProgrammingLanguageSkill(a);
  const bIsLang = isProgrammingLanguageSkill(b);

  if (aIsLang || bIsLang) {
    if (aIsLang && bIsLang) {
      return githubLanguageToCanonical(a) === githubLanguageToCanonical(b);
    }
    if (matchesCompetencyToken(a, b) || matchesCompetencyToken(b, a)) return true;
    return false;
  }

  const have = normalizeSemantic(a);
  const want = normalizeSemantic(b);
  if (have === want) return true;
  if (want.length < 3 || have.length < 3) return false;
  return have.includes(want) || want.includes(have);
}

function normalizeQuestionText(question: string): string {
  return normalizeSemantic(question);
}

export function competencyFromQuestion(question: string): CompetencyMatch {
  const text = normalizeQuestionText(question);
  const preferVerified = text.includes("verified");
  const mentioned = TAXONOMY.filter((entry) => {
    if (entry.id === "full-stack") return text.includes("full stack") || text.includes("fullstack");
    return skillsMatch(text, entry.label) || entry.skills.some((skill) => skillsMatch(text, skill));
  });
  const specific = mentioned.find((entry) => entry.id !== "full-stack") ?? mentioned[0];
  if (specific) return { ...specific, preferVerified };
  return { id: "shared", label: "shared evidence", skills: [], preferVerified };
}

export function matchedSkillNames(skillNames: string[], competency: CompetencyMatch): string[] {
  if (!competency.skills.length) return [];
  const matched: string[] = [];
  for (const name of skillNames) {
    if (!competency.skills.some((skill) => skillsMatch(name, skill))) continue;
    if (matched.some((existing) => skillsMatch(existing, name))) continue;
    matched.push(name);
  }
  return matched;
}

const DISPLAY_NAMES: Record<string, string> = {
  typescript: "TypeScript",
  javascript: "JavaScript",
  java: "Java",
  react: "React",
  html: "HTML",
  css: "CSS",
  dart: "Dart",
  node: "Node.js",
  "node.js": "Node.js",
  sql: "SQL",
  "frontend development": "Frontend Development",
  "mobile app development": "Mobile App Development",
  postgres: "PostgreSQL",
  postgresql: "PostgreSQL",
  mongodb: "MongoDB",
  supabase: "Supabase",
  python: "Python",
  flutter: "Flutter",
  vue: "Vue",
  "next.js": "Next.js",
  express: "Express",
  api: "API",
  rest: "REST",
  android: "Android",
  kotlin: "Kotlin",
  swift: "Swift",
  ui: "UI",
};

export function displaySkill(value: string): string {
  const key = normalizeSkill(value);
  if (!key) return "";
  if (DISPLAY_NAMES[key]) return DISPLAY_NAMES[key];
  return key.replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
}

function covers(declared: string[], skill: string): boolean {
  const want = normalizeSkill(skill);
  return declared.some((name) => normalizeSkill(name) === want || skillsMatch(name, skill));
}

const COMPETENCY_LABELS = new Set(["frontend", "backend", "database", "mobile", "full stack", "fullstack", "full-stack"]);

export type CountMetric = "skills" | "credentials" | "evidence" | "verifiedEvidence";
export type CountOperator = ">=" | ">" | "<=" | "<" | "=";

export type CountFilter = {
  metric: CountMetric;
  operator: CountOperator;
  value: number;
};

export type PracticalScoreFilter = {
  /** Named skill when present; otherwise any disclosed practical score. */
  skill: string | null;
  operator: CountOperator;
  value: number;
};

export type MatchQuery = {
  intent: "filter" | "rank" | "compare" | "gap" | "summary" | "filter_count";
  requiredSkills: string[];
  competencies: string[];
  verifiedOnly: boolean;
  count: CountFilter | null;
  practicalScore: PracticalScoreFilter | null;
};

const ROLE_COMPETENCY_HINTS: { pattern: RegExp; competencyId: string }[] = [
  { pattern: /\b(frontend|front end|front-end)\b/, competencyId: "frontend" },
  { pattern: /\b(backend|back end|back-end)\b/, competencyId: "backend" },
  { pattern: /\b(full[\s-]?stack)\b/, competencyId: "full-stack" },
  { pattern: /\b(mobile|android|ios)\b/, competencyId: "mobile" },
  // Broad software roles only when a more specific track was not named.
  { pattern: /\bsoftware\s+(?:engineer|developer)\b/, competencyId: "backend" },
];

/** Experience adjectives are ignored — they are not treated as disclosed skills. */
const EXPERIENCE_NOISE = /\b(junior|senior|mid[\s-]?level|entry[\s-]?level|strong|excellent|good|experienced)\b/g;

function parseCountFilter(text: string): CountFilter | null {
  let metric: CountMetric | null = null;
  if (/verified evidence/.test(text)) metric = "verifiedEvidence";
  else if (/\bevidence\b/.test(text)) metric = "evidence";
  else if (/\bcredentials?\b/.test(text)) metric = "credentials";
  else if (/\bskills?\b/.test(text)) metric = "skills";
  if (!metric) return null;

  const atLeast = text.match(/at least (\d+)/);
  const orMore = text.match(/(\d+)\s+or more/);
  const plus = text.match(/(\d+)\s*\+/);
  const moreThan = text.match(/more than (\d+)/);
  const fewer = text.match(/(?:fewer|less) than (\d+)/);
  const orFewer = text.match(/(\d+)\s+or fewer/);
  const exactly = text.match(/exactly (\d+)/);
  const bare = text.match(/(?:have|has|with)\s+(\d+)\s+(?:skills?|evidence|credentials?|verified)/);
  if (atLeast) return { metric, operator: ">=", value: Number(atLeast[1]) };
  if (orMore) return { metric, operator: ">=", value: Number(orMore[1]) };
  if (plus) return { metric, operator: ">=", value: Number(plus[1]) };
  if (moreThan) return { metric, operator: ">", value: Number(moreThan[1]) };
  if (fewer) return { metric, operator: "<", value: Number(fewer[1]) };
  if (orFewer) return { metric, operator: "<=", value: Number(orFewer[1]) };
  if (exactly) return { metric, operator: "=", value: Number(exactly[1]) };
  if (bare) return { metric, operator: ">=", value: Number(bare[1]) };
  return null;
}

function parsePracticalScoreFilter(text: string, knownSkills: string[] = []): PracticalScoreFilter | null {
  const match = text.match(
    /(?:([a-z0-9+#.]+(?:\s+[a-z0-9+#.]+){0,2})\s+)?practical\s+scores?\s+(above|over|greater than|more than|at least|below|under|less than|>=|>|<=|<)\s+(\d+)\s*%?/,
  );
  if (!match) return null;
  const opRaw = match[2];
  let operator: CountOperator = ">=";
  if (opRaw === "above" || opRaw === "over" || opRaw === "greater than" || opRaw === "more than" || opRaw === ">") operator = ">";
  else if (opRaw === "at least" || opRaw === ">=") operator = ">=";
  else if (opRaw === "below" || opRaw === "under" || opRaw === "less than" || opRaw === "<") operator = "<";
  else if (opRaw === "<=") operator = "<=";
  const value = Number(match[3]);
  if (!Number.isFinite(value)) return null;

  const skillRaw = (match[1] ?? "").trim();
  let skill: string | null = null;
  if (skillRaw && !COMPETENCY_LABELS.has(skillRaw) && !/^(with|have|has|find|need|strong)$/.test(skillRaw)) {
    const pool = [...knownSkills, ...TAXONOMY.flatMap((entry) => entry.skills)];
    const named = pool.find((item) => normalizeSkill(item) === normalizeSkill(skillRaw) || skillsMatch(item, skillRaw));
    skill = displaySkill(named ?? skillRaw);
  }
  return { skill, operator, value };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** True when `token` appears as its own word(s), not merely as a substring. */
function hasWordToken(text: string, token: string): boolean {
  const needle = normalizeSemantic(token);
  if (!needle) return false;
  return new RegExp(`(^|\\s)${escapeRegExp(needle)}(\\s|$)`).test(text);
}

/**
 * Strip explicitly extracted skill phrases before taxonomy / role scanning.
 * Prevents "mobile" inside "Mobile App Development" from becoming the mobile track.
 */
function textWithoutNamedSkills(text: string, skills: { name: string }[]): string {
  let remaining = text;
  const phrases = skills
    .map((skill) => normalizeSemantic(skill.name))
    .filter((phrase) => phrase.length >= 3)
    .sort((left, right) => right.length - left.length);
  for (const phrase of phrases) {
    remaining = remaining.replace(new RegExp(`(^|\\s)${escapeRegExp(phrase)}(?=\\s|$)`, "g"), "$1");
  }
  return remaining.replace(/\s+/g, " ").trim();
}

export function taxonomySkills(id: string): string[] {
  return TAXONOMY.find((entry) => entry.id === id)?.skills ?? [];
}

/** Explicit skill names in the question win. Taxonomy expands only when none are named. */
export function parseMatchQuery(question: string, knownSkills: string[] = []): MatchQuery {
  const text = normalizeQuestionText(question).replace(EXPERIENCE_NOISE, " ").replace(/\s+/g, " ").trim();
  const practicalScore = parsePracticalScoreFilter(text, knownSkills);
  const count = parseCountFilter(text);
  // Practical score filters take priority over generic evidence counts.
  if (count && !practicalScore) {
    return {
      intent: "filter_count",
      requiredSkills: [],
      competencies: [],
      verifiedOnly: count.metric === "verifiedEvidence",
      count,
      practicalScore: null,
    };
  }
  const verifiedOnly = /\bverified\b/.test(text);
  const rankAsked = /\b(rank|best|strongest|better|stronger)\b/.test(text);
  const compareAsked = /\b(compare|versus)\b/.test(text) || /\bvs\b/.test(text);
  const gapAsked = /\b(gap|missing|without)\b/.test(text);
  const filterAsked = /\b(show|with|who has|have|having|find|need|looking for|looking for|hire|recruit)\b/.test(text);
  const pool = [...knownSkills, ...TAXONOMY.flatMap((entry) => entry.skills)];
  const phrases = [...new Set(pool.map((skill) => normalizeSkill(skill)).filter((skill) => skill.length >= 3 && !COMPETENCY_LABELS.has(skill)))]
    .sort((left, right) => right.length - left.length);
  const required: { name: string; at: number }[] = [];
  for (const phrase of phrases) {
    const at = text.search(new RegExp(`(^|\\s)${escapeRegExp(phrase)}(\\s|$)`));
    if (at < 0) continue;
    if (required.some((existing) => skillsMatch(existing.name, phrase))) continue;
    required.push({ name: displaySkill(phrase), at });
  }
  if (practicalScore?.skill && !required.some((item) => skillsMatch(item.name, practicalScore.skill!))) {
    required.unshift({ name: practicalScore.skill, at: 0 });
  }
  required.sort((left, right) => left.at - right.at);
  // Scan role/taxonomy on text with named skills removed so skill phrases cannot
  // leak generic track keywords (e.g. "mobile" from "Mobile App Development").
  const scanText = textWithoutNamedSkills(text, required);
  const roleCompetencies = ROLE_COMPETENCY_HINTS
    .filter((hint) => hint.pattern.test(scanText))
    .map((hint) => hint.competencyId);
  const competencies = TAXONOMY
    .filter((entry) => {
      if (roleCompetencies.includes(entry.id)) return true;
      if (entry.id === "full-stack") return scanText.includes("full stack") || scanText.includes("fullstack");
      // Word-boundary only — never substring-match the whole question via skillsMatch.
      return hasWordToken(scanText, entry.id) || hasWordToken(scanText, entry.label);
    })
    .map((entry) => entry.id)
    .filter((id) => id !== "full-stack" || !competenciesHasSpecific(scanText));
  const namedCompetencies = required.length
    ? competencies.filter((id) => id === "full-stack" || hasWordToken(scanText, id) || roleCompetencies.includes(id))
    : competencies;
  let intent: MatchQuery["intent"] = "summary";
  if (practicalScore) intent = "filter";
  else if (compareAsked) intent = "compare";
  else if (rankAsked) intent = "rank";
  else if (filterAsked && required.length) intent = "filter";
  else if (gapAsked) intent = "gap";
  else if (required.length) intent = "filter";
  else if (namedCompetencies.length) intent = "rank";
  return {
    intent,
    requiredSkills: required.map((skill) => skill.name),
    // Keep explicitly named role tracks (frontend/backend/…) even when skills are listed.
    competencies: intent === "filter" && required.length && !practicalScore
      ? namedCompetencies.filter((id) => roleCompetencies.includes(id))
      : namedCompetencies,
    verifiedOnly,
    count: null,
    practicalScore,
  };
}

function competenciesHasSpecific(text: string): boolean {
  return TAXONOMY.some((entry) => entry.id !== "full-stack" && hasWordToken(text, entry.id));
}

export function missingSkillNames(skillNames: string[], competency: CompetencyMatch): string[] {
  if (!competency.skills.length) return [];
  const groups = competency.id === "full-stack" ? [FRONTEND, BACKEND, DATABASE] : [competency.skills];
  const queues = groups.map((skills) => skills.filter((skill) => !covers(skillNames, skill)));
  const missing: string[] = [];
  while (missing.length < 4 && queues.some((queue) => queue.length > 0)) {
    for (const queue of queues) {
      const next = queue.shift();
      if (!next || covers(skillNames, next)) continue;
      missing.push(displaySkill(next));
      if (missing.length === 4) break;
    }
  }
  return missing;
}
