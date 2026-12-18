import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";

import type { McpViewer } from "@/lib/viewer";

import { logMcpCall, type McpCallLogger } from "./log";
import { openPage, type Page, type Paging } from "./paging";
import { mcpRateLimiter, type RateLimiter } from "./rate-limit";
import { ToolError } from "./tool-error";

// MCP tools (docs/MCP.md#tools). Each tool declares zod input and output
// schemas, runs one read for the viewer's workspace, and returns the result
// twice: as structured content matching the output schema, and as a short
// text rendering. A client shows its model one of the two, and Claude Code
// shows only the structured content, so nothing the model needs may be in the
// text alone. What a reader must know to read the result correctly goes in
// `notes`, which defineTool puts in both. Every call is logged to mcp_calls;
// errors come back as tool errors (isError), never as a failed HTTP request.

export { ToolError };

export type ToolContext = {
  viewer: McpViewer;
  // Absolute link to a page of the viewer's organization ("/hosts/…"), for the
  // dashboard_url every item carries.
  dashboardUrl: (path: string) => string;
};

export type ToolDeps = {
  log: McpCallLogger;
  limiter: RateLimiter;
  now: () => number;
};

const defaultDeps: ToolDeps = {
  log: logMcpCall,
  limiter: mcpRateLimiter,
  now: () => performance.now(),
};

// Two to four things a person might ask that the tool answers, for the
// generated tool reference (docs.ts).
export type ToolQuestions =
  | readonly [string, string]
  | readonly [string, string, string]
  | readonly [string, string, string, string];

// The caveats of one result, added to every tool's output.
const notesField = z
  .array(z.string())
  .describe(
    "What to know to read this result correctly: what it can't tell, what may be missing or out of date, " +
      "and what a value doesn't prove. Only what applies to this result, so it's often empty",
  );

type ToolSpec<I extends z.ZodObject, O extends z.ZodObject> = {
  name: string;
  title: string;
  description: string;
  questions: ToolQuestions;
  input: I;
  output: O;
  paging?: Paging;
  // `page` is where the call's cursor points, for a tool that takes limitArg
  // and cursorArg; the others ignore it.
  run: (args: z.output<I>, ctx: ToolContext, page: Page) => Promise<z.input<O>>;
  // The result as text, without its caveats: those go in `notes`.
  render: (result: z.output<O>) => string;
  // The caveats that apply to this result, in a sentence or two each; a falsy
  // one is left out. They're made from the result alone, so they can't say more
  // than it does. Give counts, not names: names from hosts and agents are
  // untrusted text, and the result has them wrapped. What a field already says
  // clearly isn't repeated here, and what is true of every result goes in the
  // tool's description.
  notes?: (result: z.output<O>) => (string | false | null | undefined)[];
  // Items returned, for the log's result_items; null when the result isn't
  // a list.
  countItems?: (result: z.output<O>) => number | null;
};

// A tool with its argument and result types erased, for the tool list.
export type McpTool = {
  name: string;
  title: string;
  description: string;
  questions: ToolQuestions;
  input: z.ZodObject;
  // With `notes`.
  output: z.ZodObject;
  // A result as the client gets it: checked against the tool's own output
  // schema, with its notes in the structured content and in the text.
  present: (result: unknown) => CallToolResult & { structuredContent: { notes: string[] } };
  call: (rawArgs: unknown, ctx: ToolContext, deps?: ToolDeps) => Promise<CallToolResult>;
};

export const TEMPORARY_PASSWORD_MESSAGE =
  "An administrator set a temporary password for this account. Sign in to the limpet.sh dashboard, " +
  "choose a new password, then try again.";

export const RATE_LIMITED_MESSAGE =
  "Too many limpet.sh tool calls in the last minute. Wait a minute, then try again.";

const INTERNAL_ERROR_MESSAGE =
  "limpet.sh hit an internal error running this tool. Try again later.";

function errorResult(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

function describeIssues(err: z.ZodError): string {
  return err.issues
    .map((i) => (i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message))
    .join("; ");
}

export function defineTool<I extends z.ZodObject, O extends z.ZodObject>(
  spec: ToolSpec<I, O>,
): McpTool {
  const presentOutput = (output: z.output<O>) => {
    const notes = [...new Set((spec.notes?.(output) ?? []).filter((n) => !!n) as string[])];
    const text = spec.render(output);

    return {
      content: [
        {
          type: "text" as const,
          text: notes.length ? `${text}\n\nNotes:\n${notes.map((n) => `- ${n}`).join("\n")}` : text,
        },
      ],
      structuredContent: { notes, ...output },
    };
  };

  return {
    name: spec.name,
    title: spec.title,
    description: spec.description,
    questions: spec.questions,
    input: spec.input,
    output: spec.output.extend({ notes: notesField }),
    present: (result) => presentOutput(spec.output.parse(result)),
    async call(rawArgs, ctx, deps = defaultDeps) {
      const { viewer } = ctx;
      const credentialKey = `${viewer.credential.kind}:${viewer.credential.clientId}:${viewer.userId}`;

      // Not logged: a client stuck in a loop shouldn't also flood the log.
      if (!deps.limiter.hit(credentialKey)) {
        console.warn(`mcp: rate limit hit by ${credentialKey}`);

        return errorResult(RATE_LIMITED_MESSAGE);
      }

      const started = deps.now();
      let loggedArgs: unknown = rawArgs ?? {};
      let result: CallToolResult;
      let resultItems: number | null = null;
      let logError: string | null = null;

      try {
        if (viewer.mustChangePassword) throw new ToolError(TEMPORARY_PASSWORD_MESSAGE);

        const args = spec.input.safeParse(rawArgs ?? {});

        if (!args.success) throw new ToolError(`Invalid arguments: ${describeIssues(args.error)}`);

        loggedArgs = args.data;
        const page = openPage(spec.name, args.data, spec.paging);
        const output = spec.output.parse(await spec.run(args.data, ctx, page));

        resultItems = spec.countItems?.(output) ?? null;
        result = presentOutput(output);
      } catch (err) {
        if (err instanceof ToolError) {
          logError = err.message;
          result = errorResult(err.message);
        } else {
          console.error(`mcp: tool ${spec.name} failed`, err);
          logError =
            (err instanceof Error ? err.message : String(err)).slice(0, 500) || "internal error";
          result = errorResult(INTERNAL_ERROR_MESSAGE);
        }
      }

      // Best effort (read tools): a failed log never fails the call.
      try {
        await deps.log({
          viewer,
          tool: spec.name,
          arguments: loggedArgs,
          resultItems,
          durationMs: deps.now() - started,
          error: logError,
        });
      } catch (err) {
        console.error(`mcp: logging the ${spec.name} call failed`, err);
      }

      return result;
    },
  };
}

export function registerTools(server: McpServer, tools: McpTool[], ctx: ToolContext) {
  for (const tool of tools) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.input,
        outputSchema: tool.output,
        annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
      },
      (args) => tool.call(args, ctx),
    );
  }
}
