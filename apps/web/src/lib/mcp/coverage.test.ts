/// <reference types="bun" />

import { expect, test } from "bun:test";

import { coverageProblems, TABLE_COVERAGE } from "./coverage";
import { MCP_TOOLS } from "./registry";

test("covered tables name tools that exist, excluded ones a reason", () => {
  const tools = new Set(MCP_TOOLS.map((t) => t.name));

  for (const [table, c] of Object.entries(TABLE_COVERAGE)) {
    if ("covered" in c) {
      expect(c.covered.length, table).toBeGreaterThan(0);

      for (const name of c.covered) expect(tools.has(name), `${table}: ${name}`).toBe(true);
    }

    if ("excluded" in c) expect(c.excluded.trim(), table).not.toBe("");
  }
});

test("a table without an entry and an entry without a table are problems", () => {
  const coverage = { hosts: { covered: ["list_hosts"] }, gone: { excluded: "not returned" } };

  expect(coverageProblems(["hosts", "gone"], coverage)).toEqual([]);
  expect(coverageProblems(["hosts", "added"], coverage)).toEqual([
    "added: not in TABLE_COVERAGE (src/lib/mcp/coverage.ts); add it there",
    "gone: in TABLE_COVERAGE, but the database has no such table",
  ]);
});
