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

type Out = { notes?: string[]; a: number[]; b: number[]; next_cursor: string | null };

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

    expect(last.out).toEqual({ notes: [], a: [2, 3], b: [], next_cursor: null });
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

describe("paging by time", () => {
  const WINDOW = { from: "2026-10-01T00:00:00.000000Z", to: "2026-10-08T00:00:00.000001Z" };
  // Every event at one time, told apart by the key only.
  const EVENTS = ["f", "e", "d", "c", "b"].map((k) => ({
    at: "2026-10-02T00:00:00.000001Z",
    key: k.repeat(32),
  }));
  const events = (all = EVENTS) =>
    defineTool({
      name: "events",
      title: "Events",
      description: "Lists events",
      questions: ["What happened?", "When did it happen?"],
      input: z.object({ limit: limitArg, cursor: cursorArg }),
      output: z.object({ keys: z.array(z.string()), next_cursor: nextCursor }),
      paging: "time",
      run: async (args, _ctx, page) => {
        if (page.after) expect(page.after.window).toEqual(WINDOW);

        const left = all.filter((e) => !page.after || e.key < page.after.key);
        const items = left.slice(0, args.limit);

        return {
          keys: items.map((e) => e.key[0]),
          next_cursor: page.nextAfter(items, WINDOW, left.length > items.length),
        };
      },
      render: () => "",
    });

  const read = async (args: Record<string, unknown>, all = EVENTS) => {
    const res = await events(all).call(args, testCtx, testDeps().deps);

    return { res, out: res.structuredContent as { keys: string[]; next_cursor: string | null } };
  };

  test("events of one time are each returned once, in one window", async () => {
    const one = (await read({ limit: 2 })).out;
    const two = (await read({ limit: 2, cursor: one.next_cursor })).out;
    const three = (await read({ limit: 2, cursor: two.next_cursor })).out;

    expect([one.keys, two.keys, three.keys]).toEqual([["f", "e"], ["d", "c"], ["b"]]);
    expect(three.next_cursor).toBeNull();
    expect((await read({}, [])).out.next_cursor).toBeNull();
  });

  test("an offset cursor, or a position that isn't one, is malformed", async () => {
    const cursor = (await read({ limit: 2 })).out.next_cursor!;
    const good = JSON.parse(Buffer.from(cursor, "base64url").toString()) as object;

    for (const bad of [
      { ...good, at: "2026-10-02" },
      { ...good, k: "'; drop" },
      { ...good, to: undefined },
      { p: "offset", at: 2, h: (good as { h: string }).h },
    ]) {
      const { res } = await read({ limit: 2, cursor: encode(bad) });

      expect(resultText(res)).toContain("Invalid cursor");
    }
  });

  test("nothing left after the cursor says so, never 'none'", async () => {
    const cursor = (await read({ limit: 2 })).out.next_cursor;
    const { res } = await read({ limit: 2, cursor }, EVENTS.slice(0, 2));

    expect(res.isError).toBe(true);
    expect(resultText(res)).toContain("the list got shorter");
  });
});
