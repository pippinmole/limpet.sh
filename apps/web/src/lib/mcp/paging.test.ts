/// <reference types="bun" />

import { describe, expect, test } from "bun:test";
import * as z from "zod";

import { cursorArg, limitArg, nextCursor } from "./args";
import { renderNext } from "./paging";
import { MCP_TOOLS } from "./registry";
import { resultText, testCtx, testDeps } from "./test-utils";
import { defineTool } from "./tool";

// Two lists under one limit, the way get_host_remediation and find_package
// have them.
function tool(name: string, a: number, b = 0) {
  return defineTool({
    name,
    title: "Letters",
    description: "Lists letters",
    questions: ["Which letters are there?", "How many letters are there?"],
    input: z.object({ query: z.string().optional(), limit: limitArg, cursor: cursorArg }),
    output: z.object({
      a: z.array(z.number()),
      b: z.array(z.number()),
      next_cursor: nextCursor,
    }),
    run: async (_args, _ctx, page) => ({
      a: page.slice(Array.from({ length: a }, (_, i) => i)),
      b: page.slice(Array.from({ length: b }, (_, i) => i)),
      next_cursor: page.next(a, b),
    }),
    render: (r) => renderNext(r.next_cursor).join("\n"),
  });
}

type Out = { a: number[]; b: number[]; next_cursor: string | null };

async function call(t: ReturnType<typeof tool>, args: Record<string, unknown>) {
  const { deps } = testDeps();
  const res = await t.call(args, testCtx, deps);

  return { res, out: res.structuredContent as Out };
}

const encode = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");

describe("paging", () => {
  test("following next_cursor returns every item once", async () => {
    const t = tool("letters", 7);
    const seen: number[] = [];
    let cursor: string | undefined;
    let pages = 0;

    do {
      const { out } = await call(t, { limit: 3, cursor });

      seen.push(...out.a);
      cursor = out.next_cursor ?? undefined;
      pages++;
    } while (cursor);

    expect(seen).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(pages).toBe(3);
  });

  test("no next page when the last one is exactly full, or the list is empty", async () => {
    const first = await call(tool("letters", 4), { limit: 2 });
    const last = await call(tool("letters", 4), { limit: 2, cursor: first.out.next_cursor });

    expect(last.out).toEqual({ a: [2, 3], b: [], next_cursor: null });
    expect((await call(tool("letters", 0), {})).out.next_cursor).toBeNull();
  });

  test("two lists share the offset; next_cursor is null once both are finished", async () => {
    const t = tool("letters", 1, 5);
    const one = (await call(t, { limit: 2 })).out;
    const two = (await call(t, { limit: 2, cursor: one.next_cursor })).out;
    const three = (await call(t, { limit: 2, cursor: two.next_cursor })).out;

    expect([one.a, two.a, three.a]).toEqual([[0], [], []]);
    expect([one.b, two.b, three.b]).toEqual([[0, 1], [2, 3], [4]]);
    expect(three.next_cursor).toBeNull();
  });

  test("the text rendering gives the cursor", async () => {
    const { res, out } = await call(tool("letters", 3), { limit: 2 });

    expect(resultText(res)).toContain(`cursor "${out.next_cursor}"`);
  });

  test("defaults and argument order don't matter", async () => {
    const t = tool("letters", 20);
    const { out } = await call(t, { query: "x" });
    const again = await call(t, { cursor: out.next_cursor, limit: 15, query: "x" });

    expect(again.out.a).toEqual([15, 16, 17, 18, 19]);
  });

  test("a cursor used with another tool or other arguments is a tool error", async () => {
    const t = tool("letters", 9);
    const cursor = (await call(t, { limit: 3, query: "x" })).out.next_cursor;

    for (const res of [
      (await call(tool("numbers", 9), { limit: 3, query: "x", cursor })).res,
      (await call(t, { limit: 3, query: "y", cursor })).res,
      (await call(t, { limit: 3, cursor })).res,
      (await call(t, { limit: 4, query: "x", cursor })).res,
    ]) {
      expect(res.isError).toBe(true);
      expect(resultText(res)).toContain("This cursor belongs to a different call");
    }
  });

  test("a malformed cursor is a tool error", async () => {
    const t = tool("letters", 9);
    const cursor = (await call(t, { limit: 3 })).out.next_cursor!;
    const { h } = JSON.parse(Buffer.from(cursor, "base64url").toString()) as { h: string };

    for (const bad of [
      "",
      "nope",
      cursor.slice(0, -4),
      encode(null),
      encode({ p: "offset", at: -3, h }),
      encode({ p: "offset", at: 1.5, h }),
      encode({ p: "offset", at: 4, h }),
      encode({ p: "time", at: 3, h }),
    ]) {
      const { res } = await call(t, { limit: 3, cursor: bad });

      expect(res.isError, bad).toBe(true);
      expect(resultText(res), bad).toContain("Invalid cursor");
    }
  });

  test("a list that got shorter than the cursor's position says so, never 'none'", async () => {
    const cursor = (await call(tool("letters", 9), { limit: 3 })).out.next_cursor;
    const { res } = await call(tool("letters", 2), { limit: 3, cursor });

    expect(res.isError).toBe(true);
    expect(resultText(res)).toContain("the list got shorter");
  });

  test("every tool with a limit takes a cursor and returns next_cursor", () => {
    for (const t of MCP_TOOLS) {
      if (!("limit" in t.input.shape)) continue;

      expect(Object.keys(t.input.shape), t.name).toContain("cursor");
      expect(Object.keys(t.output.shape), t.name).toContain("next_cursor");
    }
  });
});
