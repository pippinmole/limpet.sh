// Every table of the migrated database is in the MCP coverage map
// (src/lib/mcp/coverage.ts): covered by a tool, left out on purpose, or
// waiting for a ticket. A new column in a covered table isn't caught.
import { expect, test } from "bun:test";

import { coverageProblems } from "@/lib/mcp/coverage";

import { testPool } from "./harness";

test("the MCP coverage map has every table, and only those", async () => {
  // Tables, partitioned ones once; views only show data from tables.
  const { rows } = await testPool.query<{ name: string }>(
    `SELECT c.relname AS name
     FROM pg_class c
     JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relispartition
     ORDER BY c.relname`,
  );

  expect(rows.length).toBeGreaterThan(0);
  expect(coverageProblems(rows.map((r) => r.name))).toEqual([]);
});
