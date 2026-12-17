/// <reference types="bun" />

import { describe, expect, test } from "bun:test";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";

import type { McpViewer } from "@/lib/viewer";

import type { McpCallRecord } from "./log";
import { createRateLimiter } from "./rate-limit";
import {
  defineTool,
  RATE_LIMITED_MESSAGE,
  registerTools,
  TEMPORARY_PASSWORD_MESSAGE,
  ToolError,
  type ToolContext,
  type ToolDeps,
} from "./tool";

const viewer: McpViewer = {
  userId: "11111111-1111-4111-8111-111111111111",
  workspaceId: "22222222-2222-4222-8222-222222222222",
  slug: "acme",
  organizationName: "Acme",
  role: "member",
  isAdmin: false,
  isOwner: false,
  email: "m@example.com",
  name: "M",
  username: "m",
  mustChangePassword: false,
  credential: {
    kind: "oauth",
    clientId: "https://claude.ai/oauth/claude-code-client-metadata",
    oauthClientId: "client-row-id",
    clientName: "Claude Code",
    scopes: ["mcp:read"],
  },
};

const ctx = (over: Partial<McpViewer> = {}): ToolContext => ({
  viewer: { ...viewer, ...over },
  dashboardUrl: (p) => `https://limpet.example.com${p}`,
});

function deps(limit = 100) {
  const logged: McpCallRecord[] = [];
  let t = 1000;
  const d: ToolDeps = {
    log: async (call) => {
      logged.push(call);
    },
    limiter: createRateLimiter({ limit, windowMs: 60_000, now: () => 0 }),
    now: () => (t += 5),
  };

  return { d, logged };
}

const listHosts = defineTool({
  name: "list_things",
  title: "Things",
  description: "Lists things",
  questions: ["Which things are there?", "How many things are there?"],
  input: z.object({ limit: z.number().int().min(1).max(100).default(15) }),
  output: z.object({
    items: z.array(z.object({ name: z.string(), dashboard_url: z.string() })),
    truncated: z.boolean(),
  }),
  async run({ limit }, { dashboardUrl }) {
    if (limit === 13) throw new ToolError("No host named web-13.");

    if (limit === 66) throw new Error("connection refused");

    if (limit === 99) return { items: "nope" } as never;

    return {
      items: Array.from({ length: Math.min(limit, 2) }, (_, i) => ({
        name: `host-${i}`,
        dashboard_url: dashboardUrl(`/hosts/${i}`),
      })),
      truncated: false,
    };
  },
  render: (r) => r.items.map((i) => i.name).join(", "),
  countItems: (r) => r.items.length,
});

const text = (r: { content: unknown }) => (r.content as { text: string }[])[0].text;

describe("defineTool", () => {
  test("structured content, a text rendering, dashboard links and a log row", async () => {
    const { d, logged } = deps();
    const res = await listHosts.call({ limit: 5 }, ctx(), d);

    expect(res.isError).toBeUndefined();
    expect(res.structuredContent).toEqual({
      notes: [],
      items: [
        { name: "host-0", dashboard_url: "https://limpet.example.com/hosts/0" },
        { name: "host-1", dashboard_url: "https://limpet.example.com/hosts/1" },
      ],
      truncated: false,
    });
    expect(text(res)).toBe("host-0, host-1");
    expect(logged).toEqual([
      {
        viewer: ctx().viewer,
        tool: "list_things",
        arguments: { limit: 5 },
        resultItems: 2,
        durationMs: 5,
        error: null,
      },
    ]);
  });

  test("defaults from the input schema are applied and logged", async () => {
    const { d, logged } = deps();

    await listHosts.call(undefined, ctx(), d);
    expect(logged[0].arguments).toEqual({ limit: 15 });
  });

  test("invalid arguments: a tool error naming the field, logged", async () => {
    const { d, logged } = deps();
    const res = await listHosts.call({ limit: 500 }, ctx(), d);

    expect(res.isError).toBe(true);
    expect(text(res)).toStartWith("Invalid arguments: limit:");
    expect(logged[0]).toMatchObject({ arguments: { limit: 500 }, resultItems: null });
    expect(logged[0].error).toStartWith("Invalid arguments");
  });

  test("a ToolError's message reaches the client", async () => {
    const { d, logged } = deps();
    const res = await listHosts.call({ limit: 13 }, ctx(), d);

    expect(res).toEqual({
      isError: true,
      content: [{ type: "text", text: "No host named web-13." }],
    });
    expect(logged[0].error).toBe("No host named web-13.");
  });

  test("other errors are hidden from the client but logged", async () => {
    const { d, logged } = deps();
    const res = await listHosts.call({ limit: 66 }, ctx(), d);

    expect(res.isError).toBe(true);
    expect(text(res)).not.toContain("connection refused");
    expect(logged[0].error).toBe("connection refused");
  });

  test("a result that doesn't match the output schema is an internal error", async () => {
    const { d, logged } = deps();
    const res = await listHosts.call({ limit: 99 }, ctx(), d);

    expect(res.isError).toBe(true);
    expect(res.structuredContent).toBeUndefined();
    expect(logged[0].error).not.toBeNull();
  });

  test("a temporary password: refused with the change-password message, logged", async () => {
    const { d, logged } = deps();
    const res = await listHosts.call({ limit: 5 }, ctx({ mustChangePassword: true }), d);

    expect(res.isError).toBe(true);
    expect(text(res)).toBe(TEMPORARY_PASSWORD_MESSAGE);
    expect(logged[0].error).toBe(TEMPORARY_PASSWORD_MESSAGE);
  });

  test("the call still returns when logging fails", async () => {
    const { d } = deps();

    d.log = async () => {
      throw new Error("db down");
    };

    const res = await listHosts.call({ limit: 5 }, ctx(), d);

    expect(res.isError).toBeUndefined();
    expect(text(res)).toBe("host-0, host-1");
  });

  test("the rate limit: a tool error, per credential, not logged", async () => {
    const { d, logged } = deps(2);

    await listHosts.call({}, ctx(), d);
    await listHosts.call({}, ctx(), d);
    const limited = await listHosts.call({}, ctx(), d);

    expect(limited).toEqual({
      isError: true,
      content: [{ type: "text", text: RATE_LIMITED_MESSAGE }],
    });
    expect(logged).toHaveLength(2);
    // Another user (another credential) has its own budget.
    const other = await listHosts.call(
      {},
      ctx({ userId: "33333333-3333-4333-8333-333333333333" }),
      d,
    );

    expect(other.isError).toBeUndefined();
  });
});

describe("notes", () => {
  const things = defineTool({
    name: "list_things",
    title: "Things",
    description: "Lists things",
    questions: ["Which things are there?", "How many things are there?"],
    input: z.object({ unread: z.number().default(0) }),
    output: z.object({ total: z.number().nullable(), unread: z.number() }),
    run: async ({ unread }) => ({ total: unread ? null : 3, unread }),
    render: (r) => `Things: ${r.total ?? "not known"}.`,
    notes: (r) => [
      r.total === null && "That doesn't mean there are none.",
      r.unread > 0 && `${r.unread} hosts weren't read.`,
      // Given twice, shown once.
      r.unread > 0 && `${r.unread} hosts weren't read.`,
      null,
    ],
  });

  test("the structured result and the text have the same notes", async () => {
    const res = await things.call({ unread: 2 }, ctx(), deps().d);

    expect(res.structuredContent).toEqual({
      notes: ["That doesn't mean there are none.", "2 hosts weren't read."],
      total: null,
      unread: 2,
    });
    expect(text(res)).toBe(
      "Things: not known.\n\nNotes:\n- That doesn't mean there are none.\n- 2 hosts weren't read.",
    );
  });

  test("a result without caveats has no notes, and the text no heading for them", async () => {
    const res = await things.call({}, ctx(), deps().d);

    expect(res.structuredContent).toEqual({ notes: [], total: 3, unread: 0 });
    expect(text(res)).toBe("Things: 3.");
  });

  test("a client gets them over MCP, declared in the output schema", async () => {
    const { d } = deps();
    const handler = createMcpHandler(
      () => {
        const server = new McpServer({ name: "test", version: "1.0.0" });

        registerTools(server, [{ ...things, call: (a, c) => things.call(a, c, d) }], ctx());

        return server;
      },
      { responseMode: "json" },
    );

    const request = async (method: string, params: unknown) => {
      const res = await handler.fetch(
        new Request("https://limpet.example.com/api/mcp", {
          method: "POST",
          headers: {
            accept: "application/json, text/event-stream",
            "content-type": "application/json",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        }),
      );
      const body = await res.text();

      // One SSE message for clients of older protocol versions.
      return JSON.parse(body.match(/^data: (.+)$/m)?.[1] ?? body).result;
    };

    const { tools } = await request("tools/list", {});

    expect(tools[0].outputSchema.properties.notes).toMatchObject({ type: "array" });
    expect(tools[0].outputSchema.required).toContain("notes");

    const { structuredContent } = await request("tools/call", {
      name: "list_things",
      arguments: { unread: 1 },
    });

    expect(structuredContent).toEqual({
      notes: ["That doesn't mean there are none.", "1 hosts weren't read."],
      total: null,
      unread: 1,
    });
  });
});
