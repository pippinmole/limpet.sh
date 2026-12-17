/// <reference types="bun" />

import { describe, expect, test } from "bun:test";
import * as z from "zod";

import { unknownMatchNotes } from "./notes";
import { MCP_TOOLS } from "./registry";
import { resultText } from "./test-utils";
import { defineTool, type McpTool } from "./tool";
import { workspaceSummaryNotes } from "./tools/workspace-summary";

// Claude Code gives the model a tool's structured content and not its text, so
// a caveat that only the text has is never read. These tests render made-up
// results of every tool, each valid for its output schema, and look for one.
//
// A caveat is recognized by its words (CAVEAT), so this is a net and not proof.
// It can't catch:
// - one in other words, such as "a crashed service reads as stopped";
// - one that depends on values no sample has: a certain name, or a list of more
//   than two items (numbers do go above any small limit now and then);
// - a wrong or missing note, or a clause in SAYS_A_FIELD whose field doesn't say
//   as much. The tools' own tests are for that.
// So write a caveat in notes() or the tool's description, never in render().

type Schema = {
  anyOf?: Schema[];
  oneOf?: Schema[];
  type?: string | string[];
  const?: unknown;
  enum?: unknown[];
  items?: Schema;
  properties?: Record<string, Schema>;
  additionalProperties?: Schema | boolean;
  propertyNames?: Schema;
  required?: string[];
  format?: string;
  minimum?: number;
};

// mulberry32: the same results on every run.
function random(seed: number) {
  let a = seed;

  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);

    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;

    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

function sample(s: Schema, rnd: () => number): unknown {
  const pick = <T>(of: T[]) => of[Math.floor(rnd() * of.length)];
  const union = s.anyOf ?? s.oneOf;

  if (union) return sample(pick(union), rnd);

  if (s.const !== undefined) return s.const;

  if (s.enum) return pick(s.enum);

  const type = Array.isArray(s.type) ? pick(s.type) : s.type;

  switch (type) {
    case "null":
      return null;
    case "boolean":
      return rnd() < 0.5;
    case "integer":
    case "number":
      return Math.max(s.minimum ?? 0, Math.floor(rnd() * (rnd() < 0.2 ? 5000 : 4)));
    case "string":
      return s.format === "date" ? "2026-10-01" : "2026-10-01T00:00:00Z";
    case "array":
      return Array.from({ length: Math.floor(rnd() * 3) }, () => sample(s.items ?? {}, rnd));

    case "object": {
      const props = Object.entries(s.properties ?? {})
        .filter(([key]) => s.required?.includes(key) || rnd() < 0.5)
        .map(([key, p]) => [key, sample(p, rnd)]);
      const value = s.additionalProperties;
      const keys = typeof value === "object" ? (s.propertyNames?.enum ?? ["a"]) : [];

      return Object.fromEntries([...props, ...keys.map((k) => [k, sample(value as Schema, rnd)])]);
    }

    default:
      throw new Error(`notes.test.ts can't make a value for ${JSON.stringify(s)}`);
  }
}

// What a caveat sounds like. "state unknown" and "not reported" alone aren't
// here: that is how the text prints a null.
const CAVEAT =
  /n't\b|\bcannot\b|\b(can|could|may|might) (also )?(be|have|miss|lack)\b|\bmay\b|\bmight\b|\b(is|are|was|were) (unknown|not \w+)\b|\bnot (counted|listed|included|proof)\b|\bout of date\b|\bincomplete\b|\bat least\b|\bonly (known|part)\b|\b(lower|upper) bound\b|\b(is|are) missing\b|\breads? as\b/i;

// Clauses that put a field of the structured result in words. `field` must be
// in the tool's output, so a reader of the structured result has it too.
const SAYS_A_FIELD: { says: RegExp; field: string }[] = [
  // Gaps, with their reason: data-status.ts.
  { says: /^so this answer can be incomplete$/, field: "data_status" },
  { says: /^collecting it isn't turned on$/, field: "data_status" },
  { says: /^out of date$/, field: "data_status" },
  { says: /^the agent couldn't read it$/, field: "data_status" },
  { says: /^- a Swarm whose managers don't report$/, field: "data_status" },
  { says: /^incomplete$/, field: "data_status" },
  { says: /^so only part of it is known$/, field: "data_status" },
  { says: /^\w+ incomplete$/, field: "missing_data" },
  { says: /^N images? (isn|aren)'t assessed$/, field: "images_not_assessed" },
  {
    says: /^(so )?(its|their) vulnerabilities aren't known( and aren't in this answer)?$/,
    field: "images_not_assessed",
  },
  { says: /^so its vulnerabilities aren't known$/, field: "vulnerable" },
  // get_host
  { says: /^(but )?the list is incomplete$/, field: "complete" },
  // find_package. "Not installed" is only said when nothing is missing.
  { says: /^weren't searched$/, field: "images_without_packages" },
  { says: /^their packages aren't known$/, field: "images_without_packages" },
  { says: /^\S+( \S+)? wasn't found in the data limpet\.sh has$/, field: "hosts" },
  {
    says: /^\S+( \S+)? is not installed (on any host|in any image on the hosts)$/,
    field: "images_without_packages",
  },
  { says: /^whether Docker publishes it is unknown$/, field: "published_by_docker" },
  { says: /^a unit file that applies to it couldn't be read$/, field: "unit_file_unreadable" },
  // list_packages
  { says: /^(its time )?isn't known$/, field: "inventory_at" },
  // list_swarm_services
  { says: /^Hosts in a Swarm whose cluster isn't known$/, field: "hosts_without_cluster" },
  { says: /^and N where that is unknown$/, field: "unknown_tasks" },
  // list_agents
  { says: /^the connection error may be out of date$/, field: "error_is_old" },
  { says: /^the agent isn't online$/, field: "error_is_old" },
  // get_vulnerability_trends
  { says: /^that aren't archived$/, field: "hosts" },
  { says: /^N out of date( \[coverage changed\])?$/, field: "hosts_out_of_date" },
  // list_reports and get_report
  { says: /^hasn't run yet$/, field: "last_run_at" },
  { says: /^stored in a format this version can't read$/, field: "readable" },
  { says: /^weren't reporting$/, field: "hosts_not_reporting" },
  { says: /^images whose vulnerabilities weren't known$/, field: "images_not_scored" },
  { says: /^hosts whose containers and images weren't known$/, field: "hosts_without_docker" },
  { says: /^no number can be compared$/, field: "previous_generated_at" },
  // list_changes
  { says: /^(Whether Swarm services changed .*|from T to T) isn't known$/, field: "host_swarm" },
];

const fieldsOf = (s: Schema): string[] => [
  ...Object.entries(s.properties ?? {}).flatMap(([key, p]) => [key, ...fieldsOf(p)]),
  ...[...(s.anyOf ?? []), ...(s.oneOf ?? []), ...(s.items ? [s.items] : [])].flatMap(fieldsOf),
  ...(typeof s.additionalProperties === "object" ? fieldsOf(s.additionalProperties) : []),
];

// The parts of a text, without its values: a line can say a field and have a
// caveat next to it.
const clausesOf = (text: string) =>
  text
    .replace(/\d{4}-\d\d-\d\d(T[\d:.]+Z)?/g, "T")
    .replace(/https:\S+/g, "URL")
    .replace(/\d+/g, "N")
    .split(/[();:,\n]+|\. |\.$/m)
    .map((c) => c.trim());

const SAMPLES = 200;

// What a schema can't say: get_finding_status is about a host or an image.
function possible(tool: string, r: Record<string, unknown>): boolean {
  return tool !== "get_finding_status" || (r.host === null) !== (r.image === null);
}

// Every caveat that a rendering of `tool` has outside its notes.
function textOnlyCaveats(tool: McpTool): string[] {
  const schema = z.toJSONSchema(tool.output, { io: "output" }) as Schema;
  const fields = new Set(fieldsOf(schema));
  const allowed = SAYS_A_FIELD.filter((a) => fields.has(a.field));
  const rnd = random(1);
  const found = new Set<string>();

  for (let i = 0; i < SAMPLES;) {
    const { notes: _, ...result } = sample(schema, rnd) as Record<string, unknown>;

    if (!possible(tool.name, result)) continue;

    i++;
    const res = tool.present(result);
    const { notes } = res.structuredContent;
    const [body, listed = ""] = resultText(res).split("\n\nNotes:\n");

    // The text prints the same notes.
    expect(listed).toBe(notes.map((n) => `- ${n}`).join("\n"));

    for (const clause of clausesOf(body))
      if (CAVEAT.test(clause) && !allowed.some((a) => a.says.test(clause))) found.add(clause);
  }

  return [...found];
}

describe("caveats", () => {
  for (const tool of MCP_TOOLS)
    test(`${tool.name}: none is in the text alone`, () => {
      expect(textOnlyCaveats(tool)).toEqual([]);
    });
});

// The check has to find what it's there for.
test("a caveat in the text alone is found, also next to a field; a note isn't one", () => {
  const tool = (render: string, notes: string[] = []) =>
    defineTool({
      name: "list_things",
      title: "Things",
      description: "Lists things",
      questions: ["Which things are there?", "How many things are there?"],
      input: z.object({}),
      output: z.object({ data_status: z.array(z.string()) }),
      run: async () => ({ data_status: [] }),
      render: () => render,
      notes: () => notes,
    });

  for (const caveat of [
    "That doesn't mean there are none",
    "The details may be out of date",
    "3 containers may match",
    "Its state is unknown",
    "They are not counted",
    "A crashed service reads as stopped",
    "It is a lower bound",
    "Some hosts are missing",
  ]) {
    expect(textOnlyCaveats(tool(`No things.\n${caveat}.`))).toEqual([caveat.replace(/\d+/, "N")]);
    expect(textOnlyCaveats(tool("No things.", [`${caveat}.`]))).toEqual([]);
  }

  // A field in words is no caveat, but only in a tool that has the field.
  expect(textOnlyCaveats(tool("host: docker (the agent couldn't read it)."))).toEqual([]);
  expect(textOnlyCaveats(tool("Some weren't searched."))).toEqual(["Some weren't searched"]);
  expect(textOnlyCaveats(tool("- docker (the agent couldn't read it); may be wrong"))).toEqual([
    "may be wrong",
  ]);
});

test("a caveat that only a higher count shows is found", () => {
  const tool = defineTool({
    name: "list_things",
    title: "Things",
    description: "Lists things",
    questions: ["Which things are there?", "How many things are there?"],
    input: z.object({}),
    output: z.object({ total: z.number() }),
    run: async () => ({ total: 0 }),
    render: (r) => (r.total > 10 ? "Some may be old." : "Things."),
  });

  expect(textOnlyCaveats(tool)).toEqual(["Some may be old"]);
});

test("unknown matches: a note for each field with any, singular and plural", () => {
  expect(unknownMatchNotes(["container", "containers"], { state: 0, "start mode": 0 })).toEqual([]);
  expect(unknownMatchNotes(["container", "containers"], { state: 1, "start mode": 2 })).toEqual([
    "1 container may also match: its state isn't known, so it isn't in the list or in total.",
    "2 containers may also match: their start mode isn't known, so they aren't in the list or in total.",
  ]);
});

test("get_workspace_summary: unknown hosts, and counts that can be higher", () => {
  type Summary = Parameters<typeof workspaceSummaryNotes>[0];
  const notes = (unknown: number, images_not_assessed: number) =>
    workspaceSummaryNotes({
      hosts: { by_state: { unknown } },
      data_status: [],
      images_not_assessed,
    } as unknown as Summary).filter(Boolean);

  expect(notes(0, 0)).toEqual([]);
  expect(notes(1, 2)).toEqual([
    expect.stringMatching(/^1 host is unknown, not ok/),
    expect.stringContaining("The counts cover only the data limpet.sh has"),
  ]);
});
