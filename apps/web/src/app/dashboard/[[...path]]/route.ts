// Addresses from before organizations, /dashboard/<page>: in bookmarks, old
// report emails and messages. Each redirects to the same page of the
// person's own organization (landingPath). Temporary and never cached, since
// the target depends on who asks and what they opened last.
//
// The Location is relative: behind a proxy, request.url has the internal
// host. It always starts with the organization's own path, so whatever
// follows /dashboard can't name another host.

import { getAccount, landingPath, NEW_ORGANIZATION_PATH, NO_ORGANIZATION_PATH } from "@/lib/viewer";

export const dynamic = "force-dynamic";

const redirectTo = (location: string) =>
  new Response(null, { status: 307, headers: { Location: location, "Cache-Control": "no-store" } });

export async function GET(request: Request) {
  const account = await getAccount();
  if (!account) return redirectTo("/login");
  if (account.mustChangePassword) return redirectTo("/change-password");
  const landing = await landingPath(account.userId);
  if (landing === NO_ORGANIZATION_PATH || landing === NEW_ORGANIZATION_PATH)
    return redirectTo(landing);

  // Both taken from the address without decoding. (Next has already
  // re-encoded the query by now: "%20" may be "+", with the same values.)
  const queryAt = request.url.indexOf("?");
  const query = queryAt === -1 ? "" : request.url.slice(queryAt);
  const [, ...page] = new URL(request.url).pathname.split("/").filter(Boolean);
  return redirectTo([landing, ...page].join("/") + query);
}
