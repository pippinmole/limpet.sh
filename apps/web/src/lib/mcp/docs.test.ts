/// <reference types="bun" />

import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as z from "zod";

import { defineTool } from "./tool";

// The docs script runs without the dashboard's environment.
mock.module("@/lib/auth", () => {
  throw new Error("The MCP tools must load without @/lib/auth (see registry.ts)");
});

const { MCP_TOOLS } = await import("./registry");
const {
  argumentsOf,
  escapeMdx,
  generateToolDocs,
  resultFieldsOf,
  TOOL_DOCS_COMMAND,
  TOOL_DOCS_DIR,
  writeToolDocs,
} = await import("./docs");

const STALE = `The MCP tool reference is out of date: run \`${TOOL_DOCS_COMMAND}\` in apps/web and commit the result`;

async function readDir(dir: string) {
  const names = await readdir(dir);

  return new Map(
    await Promise.all(
      names.map(async (name) => [name, await readFile(join(dir, name), "utf8")] as const),
    ),
  );
}

const undescribed = (tool: Parameters<typeof argumentsOf>[0]) =>
  argumentsOf(tool)
    .filter((a) => !a.description)
    .map((a) => `${tool.name}: ${a.path}`);

const ref = z.object({ id: z.string().describe("Its id") });

const sample = defineTool({
  name: "list_things",
  title: "Things",
  description: "Things with a <tag>, {braces}, a | pipe and an under_score",
  questions: ["Which things are there?", "How many things are there?"],
  input: z.object({
    query: z.string().describe("Part of the name"),
    kind: z.enum(["a", "b"]).default("a").describe("Which kind"),
    since: z.iso.date().optional(),
  }),
  output: z.object({
    things: z
      .array(
        z.discriminatedUnion("kind", [
          z.object({ kind: z.literal("a"), ref, size: z.number().describe("In bytes") }),
          z.object({ kind: z.literal("b"), ref, owner: ref.nullable() }),
        ]),
      )
      .describe("Newest first"),
    tags: z.array(z.string().nullable()),
    counts: z.record(z.enum(["open", "closed"]), z.number()),
  }),
  run: async () => ({ things: [], tags: [], counts: { open: 0, closed: 0 } }),
  render: () => "",
});

describe("the committed reference", () => {
  test("is up to date with the tool definitions", async () => {
    const expected = await generateToolDocs(MCP_TOOLS);
    const committed = await readDir(TOOL_DOCS_DIR).catch(() => new Map<string, string>());
    const stale = [...new Set([...expected.keys(), ...committed.keys()])].filter(
      (name) => expected.get(name) !== committed.get(name),
    );

    // Not a diff of the pages: the fix is always the same command.
    if (stale.length) throw new Error(`${STALE}. Changed: ${stale.join(", ")}`);
  });

  test("every argument has a description", () => {
    expect(MCP_TOOLS.flatMap(undescribed)).toEqual([]);
  });

  test("every tool has two to four example questions", () => {
    for (const { name, questions } of MCP_TOOLS) {
      const distinct = new Set((questions ?? []).filter((q) => q.trim())).size;

      expect({
        name,
        ok: distinct === questions?.length && distinct >= 2 && distinct <= 4,
      }).toEqual({ name, ok: true });
    }
  });
});

describe("generating", () => {
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "mcp-docs-"));
  });

  afterAll(() => rm(dir, { recursive: true }));

  test("an argument without a description is found", () => {
    expect(undescribed(sample)).toEqual(["list_things: since"]);
  });

  test("arguments: type, default and whether they are required", () => {
    expect(argumentsOf(sample)).toMatchObject([
      { path: "query", type: "string", required: true, default: undefined },
      { path: "kind", type: '"a" | "b"', required: false, default: "a" },
      { path: "since", type: "date", required: false, default: undefined },
    ]);
  });

  test("result fields: nested paths, unions, nullables and records", () => {
    expect(resultFieldsOf(sample).map((f) => [f.path, f.type, f.description])).toEqual([
      ["things", "object[]", "Newest first"],
      ["things[].kind", '"a" | "b"', ""],
      ["things[].ref", "object", ""],
      ["things[].ref.id", "string", "Its id"],
      ["things[].size", "number", 'Only when kind is "a". In bytes'],
      ["things[].owner", "object | null", 'Only when kind is "b"'],
      ["things[].owner.id", "string", "Its id"],
      ["tags", "(string | null)[]", ""],
      ["counts", "object", ""],
      ["counts.open", "number", ""],
      ["counts.closed", "number", ""],
    ]);
  });

  test("text that MDX or a table would read as syntax is escaped", async () => {
    expect(escapeMdx("a <b> {c} | `d`\ne_f")).toBe("a \\<b\\> \\{c\\} \\| \\`d\\` e\\_f");

    const page = (await generateToolDocs([sample])).get("list-things.mdx");

    expect(page).toContain("\\<tag");
    expect(page).toContain("\\{braces");
    expect(page).toContain('`"a" \\| "b"`');
  });

  test("writing twice changes nothing, and a removed tool's page goes", async () => {
    const all = await generateToolDocs(MCP_TOOLS);

    await writeToolDocs(dir, all);
    await writeFile(join(dir, "stray.mdx"), "");
    await writeToolDocs(dir, await generateToolDocs(MCP_TOOLS));
    expect(await readDir(dir)).toEqual(all);

    await writeToolDocs(dir, await generateToolDocs(MCP_TOOLS.slice(1)));
    const left = await readDir(dir);

    expect(left.has("get-workspace-summary.mdx")).toBe(false);
    expect(left.get("index.mdx")).not.toContain("get_workspace_summary");
    expect(left.size).toBe(all.size - 1);
  });
});
