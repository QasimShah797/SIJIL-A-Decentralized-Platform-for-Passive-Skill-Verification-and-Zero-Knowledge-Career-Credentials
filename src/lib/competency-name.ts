/**
 * Validates learner-declared competency names so numbers, person names,
 * and placeholder gibberish cannot be saved as skills.
 */

export const COMPETENCY_NAME_ERROR =
  "Enter a real skill or competency (for example React or Project Management)—not a number, person name, or placeholder.";

/** Short skills that are valid even as a single letter/token. */
const KNOWN_SHORT_SKILLS = new Set([
  "c",
  "r",
  "go",
  "ui",
  "ux",
  "qa",
  "ai",
  "ml",
  "sql",
  "css",
  "html",
  "php",
  "js",
  "ts",
  "c#",
  "c++",
  "f#",
  "r+",
  "aws",
  "gcp",
  "ios",
  "db",
  "bi",
  "hr",
  "pr",
  "seo",
  "api",
  "nlp",
  "cv",
  "vr",
  "ar",
]);

const FILLER_OR_PLACEHOLDER = new Set([
  "a",
  "b",
  "x",
  "y",
  "z",
  "aa",
  "abc",
  "abcd",
  "abcdef",
  "asdf",
  "asdfg",
  "qwer",
  "qwerty",
  "qwertyuiop",
  "zxcv",
  "zxcvbn",
  "xxx",
  "xxxx",
  "xyz",
  "test",
  "testing",
  "tester",
  "dummy",
  "sample",
  "example",
  "temp",
  "tmp",
  "none",
  "null",
  "undefined",
  "n/a",
  "na",
  "nil",
  "foo",
  "bar",
  "baz",
  "foobar",
  "hello",
  "hi",
  "hey",
  "ok",
  "okay",
  "yes",
  "no",
  "name",
  "skill",
  "skills",
  "competency",
  "competencies",
  "something",
  "anything",
  "whatever",
  "idk",
  "lol",
  "haha",
  "blah",
  "bla",
  "misc",
  "other",
  "unknown",
  "string",
  "value",
  "word",
  "words",
  "title",
  "label",
]);

/**
 * Common given names (incl. South Asian) that learners sometimes type instead of a skill.
 * Keep lowercase; matching uses a normalized key.
 */
const PERSONAL_NAMES = new Set([
  "aaron", "abby", "abdullah", "abigail", "adam", "adeel", "adil", "adrian", "ahmad", "ahmed",
  "aisha", "akash", "alex", "alexander", "alexandra", "ali", "alice", "alina", "alisha", "amanda",
  "amber", "amina", "aminah", "amir", "amira", "amna", "amnah", "amy", "ana", "anaya",
  "andrew", "angela", "anita", "anna", "anne", "annie", "anthony", "anwar", "aqsa", "aria",
  "arjun", "arthur", "asaad", "asad", "ashar", "ashley", "asif", "asma", "asna", "ateeq",
  "atif", "ayesha", "aysha", "azlan", "barbara", "ben", "benjamin", "bilal", "brian", "brooklyn",
  "bushra", "caleb", "camila", "carl", "carla", "carol", "caroline", "catherine", "charles", "charlotte",
  "chris", "christian", "christina", "christine", "christopher", "claire", "clara", "daniel", "danish", "david",
  "deborah", "diana", "donna", "dua", "eleanor", "elizabeth", "ella", "emily", "emma", "eric",
  "esha", "ethan", "eva", "evelyn", "faizan", "farah", "farhan", "fatima", "fawad", "fiza",
  "frank", "gabriel", "george", "grace", "haider", "hamza", "hanna", "hannah", "hareem", "haris",
  "hassan", "hira", "huda", "hussain", "ibrahim", "imran", "iqra", "irene", "isaac", "isabella",
  "isha", "jack", "jackson", "jacob", "james", "jamie", "jane", "janet", "jason", "jay",
  "jennifer", "jenny", "jessica", "john", "jonathan", "joseph", "joshua", "julia", "julian", "julie",
  "kainat", "kamran", "karen", "karim", "kate", "katherine", "kathleen", "katie", "kayla", "kevin",
  "khadija", "khizar", "kim", "laura", "lauren", "layla", "leia", "liam", "lisa", "lucas",
  "lucy", "luke", "madeline", "madison", "maheen", "mahnoor", "maira", "maria", "mariah", "mariam",
  "marie", "marina", "mario", "mark", "martha", "martin", "mary", "maryam", "mason", "matthew",
  "megan", "mehak", "mehreen", "melissa", "michael", "michelle", "mina", "mirha", "misha", "mohammad",
  "mohammed", "monica", "muhammad", "mustafa", "nadia", "naila", "nancy", "naomi", "natalie", "nathan",
  "naveed", "nida", "nimra", "noah", "noor", "oliver", "olivia", "omar", "osman", "patricia",
  "patrick", "paul", "peter", "philip", "qasim", "rachel", "rania", "rayyan", "rebecca", "rehan",
  "richard", "rimsha", "robert", "robin", "roger", "roma", "ronald", "ruth", "ryan", "saad",
  "sabrina", "sadaf", "sadia", "saeed", "safia", "sahar", "saira", "sakina", "salman", "sam",
  "samantha", "sameer", "sami", "samia", "samina", "sana", "sandra", "sara", "sarah", "sarena",
  "saud", "scott", "sean", "shakira", "sharon", "shazia", "sheikh", "sheraz", "shirley", "siddiqui",
  "simon", "sofia", "sophia", "sophie", "stephen", "steve", "steven", "susan", "syed", "talha",
  "tanya", "taylor", "thomas", "timothy", "tommy", "tony", "uma", "umar", "usman", "victor",
  "victoria", "virginia", "waleed", "william", "yousuf", "yusuf", "zahid", "zahra", "zain", "zainab",
  "zakaria", "zane", "zara", "zoya",
]);

function normalizeCompetencyKey(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[_/]+/g, " ")
    .replace(/\s+/g, " ");
}

function compactKey(value: string): string {
  return normalizeCompetencyKey(value).replace(/[^a-z0-9+#.]/g, "");
}

function looksNumericOnly(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (/^\d+$/.test(trimmed)) return true;
  // "1.", "#1", "12 34", "3rd" as sole token still rejected when no real letters remain
  const letters = trimmed.replace(/[^A-Za-z]/g, "");
  const digits = trimmed.replace(/[^0-9]/g, "");
  return letters.length === 0 && digits.length > 0;
}

function looksLikeGibberishToken(token: string): boolean {
  const key = compactKey(token);
  if (key.length < 4) return false;
  if (KNOWN_SHORT_SKILLS.has(key)) return false;
  if (!/^[a-z]+$/.test(key)) return false;
  // Keyboard-walk / repeated-char nonsense (asdf, aaa)
  if (/^(.)\1+$/.test(key)) return true;
  return /^(?:asdf|qwer|zxcv|hjkl|yuio)/.test(key);
}

export type CompetencyNameValidation =
  | { ok: true; name: string }
  | { ok: false; error: string };

export function validateCompetencyName(raw: unknown): CompetencyNameValidation {
  if (typeof raw !== "string") {
    return { ok: false, error: COMPETENCY_NAME_ERROR };
  }

  const name = raw.trim().replace(/\s+/g, " ");
  if (!name) {
    return { ok: false, error: "Competency name is required." };
  }

  if (name.length > 80) {
    return { ok: false, error: "Competency name must be 80 characters or fewer." };
  }

  if (looksNumericOnly(name)) {
    return { ok: false, error: COMPETENCY_NAME_ERROR };
  }

  if (!/[A-Za-z]/.test(name)) {
    return { ok: false, error: COMPETENCY_NAME_ERROR };
  }

  const normalized = normalizeCompetencyKey(name);
  const compact = compactKey(name);

  if (FILLER_OR_PLACEHOLDER.has(normalized) || FILLER_OR_PLACEHOLDER.has(compact)) {
    return { ok: false, error: COMPETENCY_NAME_ERROR };
  }

  if (PERSONAL_NAMES.has(normalized) || PERSONAL_NAMES.has(compact)) {
    return { ok: false, error: COMPETENCY_NAME_ERROR };
  }

  const tokens = normalized.split(" ").filter(Boolean);
  if (tokens.length === 1) {
    const token = tokens[0]!;
    const tokenCompact = compactKey(token);

    if (!KNOWN_SHORT_SKILLS.has(tokenCompact) && tokenCompact.length <= 1) {
      return { ok: false, error: COMPETENCY_NAME_ERROR };
    }

    if (PERSONAL_NAMES.has(token) || PERSONAL_NAMES.has(tokenCompact)) {
      return { ok: false, error: COMPETENCY_NAME_ERROR };
    }

    if (looksLikeGibberishToken(token)) {
      return { ok: false, error: COMPETENCY_NAME_ERROR };
    }
  } else if (tokens.length >= 2 && tokens.length <= 3) {
    // "Amna Khan" / "John Smith" style person names are not competencies.
    const personLike = tokens.every((token) => {
      const key = compactKey(token);
      return PERSONAL_NAMES.has(token) || PERSONAL_NAMES.has(key) || /^[a-z]+$/.test(key);
    });
    const firstKey = compactKey(tokens[0]!);
    const firstIsPersonal = PERSONAL_NAMES.has(tokens[0]!) || PERSONAL_NAMES.has(firstKey);
    if (firstIsPersonal && personLike) {
      return { ok: false, error: COMPETENCY_NAME_ERROR };
    }
  }

  return { ok: true, name };
}

export function assertValidCompetencyName(raw: unknown): string {
  const result = validateCompetencyName(raw);
  if (!result.ok) throw new Error(result.error);
  return result.name;
}
