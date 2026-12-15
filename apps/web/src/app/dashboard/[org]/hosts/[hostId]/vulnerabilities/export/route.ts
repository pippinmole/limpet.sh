// CSV download of a host's vulnerabilities: every finding the
// Vulnerabilities tab would list for the same URL params (status tab,
// search, kind, severity, KEV, fix, sort), across all pages: host package
// and container image findings alike. With no filter that is every open
// finding (or every resolved one with ?status=resolved).
//
// Auth and scoping match requireHost (lib/host-page.ts), answered as
// status codes rather than redirects since this is a download. It only
// reads, so Members may use it (docs/MEMBERS.md):
//   - Not signed in (or disabled) -> 401.
//   - A user still on a temporary password -> 403.
//   - An organization the user isn't in, or a host outside it (or either
//     doesn't exist) -> the same 404, so neither can be probed.

import type { NextRequest } from "next/server";

import { hostVulnsCsv, hostVulnsCsvFilename } from "@/lib/host-vulns-csv";
import { parseHostVulnFilters, searchParamsOf } from "@/lib/host-vulns-filters";
import { getHostFindingsForExport } from "@/lib/queries-host-vulns-export";
import { getHost } from "@/lib/queries-inventory";
import { getAccount, getViewer } from "@/lib/viewer";

export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  ctx: RouteContext<"/dashboard/[org]/hosts/[hostId]/vulnerabilities/export">,
) {
  const { org, hostId } = await ctx.params;
  const account = await getAccount();

  if (!account) return new Response("Unauthorized", { status: 401 });

  if (account.mustChangePassword) return new Response("Forbidden", { status: 403 });

  const viewer = await getViewer(org);
  const host = viewer && (await getHost(viewer.workspaceId, hostId));

  if (!host) return new Response("Not Found", { status: 404 });

  const { filters } = parseHostVulnFilters(searchParamsOf(request.nextUrl.searchParams));
  const rows = await getHostFindingsForExport(viewer.workspaceId, host.id, filters);
  const filename = hostVulnsCsvFilename(host.hostname);

  return new Response(hostVulnsCsv(rows), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
