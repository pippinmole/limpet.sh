import { createHash } from "node:crypto";

import * as z from "zod";

import { ToolError } from "./tool-error";

// Paging for the MCP list tools (docs/MCP.md#tools). A tool takes `limit`
// and `cursor` (args.ts), returns `next_cursor`, and reads one page per
// call through the Page that defineTool opens for it. The rate limit, not
// the page size, is what stops a runaway client.
//
// A cursor is base64url JSON, opaque to the client: the position, and a
// hash of the tool name and its other arguments, so it can't be carried to
// another list. It grants nothing: every page is read for the viewer's own
// workspace, so a forged one only picks a position in a list the viewer can
// read anyway.

// `p` names the kind of position. "offset" counts rows. "time" is for a list
// of events, newest first, that many rows share a time in: the time and
// unique key of the last item returned, and the time window the first page
// settled on, so a default of "now" stays the same on every page.
const instant = z.iso.datetime({ precision: 6 });
const cursorSchema = z.discriminatedUnion("p", [
  z.strictObject({
    p: z.literal("offset"),
    at: z.int().positive(),
    h: z.string(),
    pin: z.string().max(100).optional(),
  }),
  z.strictObject({
    p: z.literal("time"),
    at: instant,
    k: z.string().regex(/^[0-9a-f]{32}$/),
    from: instant,
    to: instant,
    h: z.string(),
  }),
]);

type Cursor = z.output<typeof cursorSchema>;

// Which kind of position a tool pages by; "offset" unless it says otherwise.
export type Paging = Cursor["p"];

// Times are exact UTC strings with microseconds (utcKey), which a Date would
// round, and `key` is an md5 in hex: as text, both sort as they do in SQL.
export type TimeWindow = { from: string; to: string };
export type TimePosition = { at: string; key: string };

export type Page = {
  // Rows to skip, always a multiple of limit.
  offset: number;
  // The same position as a 1-based page number, for the queries that the
  // dashboard's page/pageSize tables share.
  number: number;
  // This page of a list that is cut in code rather than in SQL.
  slice: <T>(items: T[]) => T[];
  // next_cursor, from the total of each list that `limit` covers: null once
  // all of them are finished.
  next: (...totals: number[]) => string | null;
  // For a list inside something the call picks itself, such as "the latest
  // report": pin() its id, and the cursors carry it, so the next page reads
  // the same one. `pinned` is the id from the cursor. A forged one is only an
  // id, to be looked up in the viewer's workspace like any argument.
  pin: (id: string) => void;
  pinned: string | null;
  // For a tool that pages by time instead: where the last page ended and its
  // window, null on the first page; and next_cursor, from the items of this
  // page and whether there are more after it.
  after: (TimePosition & { window: TimeWindow }) | null;
  nextAfter: (items: TimePosition[], window: TimeWindow, more: boolean) => string | null;
};

const MALFORMED =
  "Invalid cursor: pass next_cursor exactly as the last result returned it, or leave cursor out " +
  "to start from the first page.";
const OTHER_CALL =
  "This cursor belongs to a different call: it only works with the tool and the arguments " +
  "(limit included) that returned it. Repeat those arguments, or leave cursor out to start from " +
  "the first page.";
const PAST_END =
  "There is nothing at this cursor any more: the list got shorter since it was issued. Leave " +
  "cursor out to read the list again from the first page.";

// `args` are the parsed arguments, so a default and the same value passed
// explicitly hash alike; zod returns keys in schema order, so the client's
// order doesn't matter.
function hashCall(tool: string, args: Record<string, unknown>): string {
  return createHash("sha256")
    .update(JSON.stringify([tool, { ...args, cursor: undefined }]))
    .digest("base64url")
    .slice(0, 16);
}

const encode = (cursor: Cursor) => Buffer.from(JSON.stringify(cursor)).toString("base64url");

function decode(cursor: string): Cursor {
  try {
    return cursorSchema.parse(JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")));
  } catch {
    throw new ToolError(MALFORMED);
  }
}

// The page a call asks for. Throws a ToolError for a cursor that is
// malformed or was issued for another call.
export function openPage(
  tool: string,
  args: Record<string, unknown>,
  paging: Paging = "offset",
): Page {
  const limit = typeof args.limit === "number" ? args.limit : 1;
  const h = hashCall(tool, args);
  let offset = 0;
  let pinned: string | null = null;
  let after: Page["after"] = null;

  if (typeof args.cursor === "string") {
    const c = decode(args.cursor);

    if (c.h !== h) throw new ToolError(OTHER_CALL);

    if (c.p !== paging) throw new ToolError(MALFORMED);

    if (c.p === "time") {
      after = { at: c.at, key: c.k, window: { from: c.from, to: c.to } };
    } else {
      if (c.at % limit !== 0) throw new ToolError(MALFORMED);

      offset = c.at;
      pinned = c.pin ?? null;
    }
  }

  let pin = pinned;

  const end = offset + limit;

  return {
    offset,
    number: offset / limit + 1,
    slice: (items) => items.slice(offset, end),
    pinned,
    pin(id) {
      pin = id;
    },
    next(...totals) {
      const total = Math.max(...totals);

      // Most queries count their rows with a window function, which says 0
      // past the end: never let that read as "there are none".
      if (offset > 0 && offset >= total) throw new ToolError(PAST_END);

      if (total <= end) return null;

      return encode({ p: "offset", at: end, h, ...(pin === null ? {} : { pin }) });
    },
    after,
    nextAfter(items, window, more) {
      const last = items.at(-1);

      if (!last) {
        if (after) throw new ToolError(PAST_END);

        return null;
      }

      return more ? encode({ p: "time", at: last.at, k: last.key, ...window, h }) : null;
    },
  };
}

// The closing line of a list's text rendering, for clients that don't read
// next_cursor from the structured content.
export function renderNext(nextCursor: string | null): string[] {
  return nextCursor === null
    ? []
    : [`More not shown: call again with the same arguments and cursor "${nextCursor}".`];
}
