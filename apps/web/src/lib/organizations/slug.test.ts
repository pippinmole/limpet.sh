/// <reference types="bun" />

import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { RESERVED_SLUGS, randomSlug, slugError, suggestSlug } from "./slug";

const FALLBACK = "org-0123456789ab";

describe("slugError", () => {
  test.each(["abc", "a1b", "acme-ltd", "a".repeat(40), "123", "a-b-c"])("accepts %p", (slug) => {
    expect(slugError(slug)).toBeNull();
  });

  test.each([
    ["", "empty"],
    ["ab", "too short"],
    ["a".repeat(41), "too long"],
    ["-abc", "leading hyphen"],
    ["abc-", "trailing hyphen"],
    ["a--b", "double hyphen"],
    ["Acme", "uppercase"],
    ["a_b", "underscore"],
    ["a b", "space"],
    ["аcme", "Cyrillic а"],
  ])("rejects %p (%s)", (slug) => {
    expect(slugError(slug)).toEqual(expect.any(String));
  });

  test("explains what is wrong", () => {
    expect(slugError("ab")).toBe("Use at least 3 characters.");
    expect(slugError("a".repeat(41))).toBe("Use at most 40 characters.");
    expect(slugError("Acme")).toBe(
      "Use only lowercase letters, digits and single hyphens, starting and ending with a letter or digit.",
    );
  });

  test("a reserved slug is an error", () => {
    expect(slugError("admin")).toBe("That address is reserved. Choose another.");
    expect(slugError("no-organization")).not.toBeNull();
  });
});

describe("RESERVED_SLUGS", () => {
  test("every top-level route is reserved", () => {
    const routes = readdirSync(join(import.meta.dir, "../../app"), { withFileTypes: true })
      .filter((e) => e.isDirectory() && !/^[[(@_.]/.test(e.name))
      .map((e) => e.name);

    expect(routes.filter((r) => !RESERVED_SLUGS.has(r))).toEqual([]);
  });

  test("matches the list in the organizations migration", () => {
    const dir = join(import.meta.dir, "../../../../../server/migrations");
    const file = readdirSync(dir).find((f) => /^0029_.*\.up\.sql$/.test(f));

    expect(file).toBeDefined();
    const sql = readFileSync(join(dir, file as string), "utf8");
    const list = /reserved\s+text\[\]\s*:=\s*ARRAY\[([^\]]*)\]/.exec(sql);

    expect(list).not.toBeNull();
    const fromSql = [...(list as RegExpExecArray)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);

    expect(fromSql.length).toBeGreaterThan(0);
    expect([...RESERVED_SLUGS].sort()).toEqual([...fromSql].sort());
  });

  test("every reserved slug is otherwise well formed", () => {
    for (const slug of RESERVED_SLUGS) {
      expect(slug).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    }
  });
});

describe("suggestSlug", () => {
  test("lowercases and hyphenates", () => {
    expect(suggestSlug("Acme Ltd", FALLBACK)).toBe("acme-ltd");
    expect(suggestSlug("  Acme,  Ltd.  ", FALLBACK)).toBe("acme-ltd");
    expect(suggestSlug("R&D 2026", FALLBACK)).toBe("r-d-2026");
  });

  test("accents become hyphens, as in the migration", () => {
    expect(suggestSlug("Café Society", FALLBACK)).toBe("caf-society");
  });

  test("a hyphen landing at the cut is trimmed", () => {
    const name = `${"a".repeat(39)} bcd`;

    expect(suggestSlug(name, FALLBACK)).toBe("a".repeat(39));
  });

  test("cuts to 40 characters", () => {
    expect(suggestSlug("a".repeat(100), FALLBACK)).toBe("a".repeat(40));
  });

  test.each([
    ["empty", ""],
    ["emoji only", "🚀🔥"],
    ["non-Latin", "日本語の会社"],
    ["Cyrillic", "Компания"],
    ["too short", "ab"],
    ["punctuation only", "---"],
    ["reserved word", "Admin"],
    ["reserved with punctuation", "  Reset Password! "],
    ["100 characters", "x".repeat(100)],
    ["100 words", "word ".repeat(20)],
    ["only a short ASCII part", "é a é"],
  ])("always returns a valid slug: %s", (_label, name) => {
    expect(slugError(suggestSlug(name, FALLBACK))).toBeNull();
  });

  test("names that give nothing usable become the fallback", () => {
    expect(suggestSlug("", FALLBACK)).toBe(FALLBACK);
    expect(suggestSlug("🚀", FALLBACK)).toBe(FALLBACK);
    expect(suggestSlug("ab", FALLBACK)).toBe(FALLBACK);
    expect(suggestSlug("Admin", FALLBACK)).toBe(FALLBACK);
  });
});

describe("randomSlug", () => {
  test("is org- and 12 hex digits, and valid", () => {
    const slug = randomSlug();

    expect(slug).toMatch(/^org-[0-9a-f]{12}$/);
    expect(slugError(slug)).toBeNull();
  });

  test("differs between calls", () => {
    expect(randomSlug()).not.toBe(randomSlug());
  });
});
