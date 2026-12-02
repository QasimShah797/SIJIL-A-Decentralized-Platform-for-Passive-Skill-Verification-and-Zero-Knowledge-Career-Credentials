import { describe, expect, it } from "vitest";
import { COMPETENCY_NAME_ERROR, validateCompetencyName } from "@/lib/competency-name";

describe("validateCompetencyName", () => {
  it("accepts real skill and competency names", () => {
    for (const name of ["React", "TypeScript", "Project Management", "C", "C++", "SQL", "UI/UX Design"]) {
      expect(validateCompetencyName(name)).toEqual({ ok: true, name });
    }
  });

  it("rejects empty values", () => {
    expect(validateCompetencyName("")).toEqual({ ok: false, error: "Competency name is required." });
    expect(validateCompetencyName("   ")).toEqual({ ok: false, error: "Competency name is required." });
  });

  it("rejects numbers and numeric-only input", () => {
    for (const name of ["1", "123", " 42 ", "3.14", "#1"]) {
      expect(validateCompetencyName(name)).toEqual({ ok: false, error: COMPETENCY_NAME_ERROR });
    }
  });

  it("rejects person names such as Maheen and Amna", () => {
    for (const name of ["maheen", "Maheen", "amna", "Amna", "John Smith", "Ali"]) {
      expect(validateCompetencyName(name)).toEqual({ ok: false, error: COMPETENCY_NAME_ERROR });
    }
  });

  it("rejects placeholders and keyboard gibberish", () => {
    for (const name of ["test", "asdf", "qwerty", "xxx", "hello", "abc"]) {
      expect(validateCompetencyName(name)).toEqual({ ok: false, error: COMPETENCY_NAME_ERROR });
    }
  });

  it("trims and collapses whitespace for valid names", () => {
    expect(validateCompetencyName("  React  Native  ")).toEqual({ ok: true, name: "React Native" });
  });
});
