// Global search for the command menu: GET /api/search?org=<slug>&q=<text>.
//
// Read-only, so anyone in the organization may call it; results are scoped
// to it (docs/MEMBERS.md):
//   not signed in (or disabled) -> 401, still on a temporary password -> 403,
//   not in the organization, or no such organization -> the same 404.
// Queries shorter than MIN_QUERY_LENGTH return empty groups without
// touching the database.

import { runSearch } from "@/lib/search/run";
import { getAccount, getViewer } from "@/lib/viewer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function GET(request: Request) {
  const account = await getAccount();

  if (!account) return json({ error: "You are not signed in." }, 401);

  if (account.mustChangePassword) return json({ error: "Choose a new password first." }, 403);

  const params = new URL(request.url).searchParams;
  const viewer = await getViewer(params.get("org") ?? "");

  if (!viewer) return json({ error: "Not found." }, 404);

  const q = params.get("q") ?? "";

  try {
    return json(await runSearch(viewer, q));
  } catch (err) {
    console.error("search failed", err);

    return json({ error: "Search failed." }, 500);
  }
}
