import { PlusIcon, ShieldCheckIcon } from "@upkeep/ui/lib/chatcn-icons";
import type { Metadata } from "next";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { OrgLink } from "@/components/org-link";
import { Button } from "@/components/ui/button";
import { SegmentedLinks } from "@/components/vuln/links";
import { parseFleetVulnFilters } from "@/lib/fleet-vulns-filters";
import { getFleetVulnCounts, getFleetVulnList } from "@/lib/queries-vuln-list";
import { type SearchParams, withParams } from "@/lib/search-params";
import { requireViewer } from "@/lib/viewer";

import { FleetVulnsTable } from "./fleet-table";
import { KindSummary } from "./kind-summary";

export const metadata: Metadata = {
  title: "Vulnerabilities",
};

// Fleet Vulnerabilities (DOMAIN_MODEL.md §3.6): host package and container
// image findings in one server-driven table with a Kind facet; the counts
// above it are per kind, never summed.
export default async function FleetVulnerabilitiesPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const { workspaceId } = await requireViewer((await params).org);
  const sp = await searchParams;

  const { state, filters: parsed } = parseFleetVulnFilters(sp);
  const { status } = parsed;
  const filters = {
    ...parsed,
    page: state.pagination.pageIndex + 1,
    pageSize: state.pagination.pageSize,
  };
  const [{ rows, total }, counts] = await Promise.all([
    getFleetVulnList(workspaceId, filters),
    getFleetVulnCounts(workspaceId),
  ]);
  const basePath = "/vulnerabilities";
  // Switching status drops the sort (each status has its own default) and
  // the Fix facet, which Resolved doesn't have.
  const statusHref = (s: "open" | "resolved") =>
    `${basePath}${withParams(sp, { status: s === "open" ? null : s, page: null, sort: null, fix: null })}`;
  const filtered = filters.q || filters.kinds || filters.severities || filters.kev || filters.fix;
  const header = (
    <PageHeader
      title="Vulnerabilities"
      description="Known vulnerabilities in the packages installed on your hosts and in the container images they run, ranked by real-world exploitability."
    />
  );

  // Nothing open anywhere (not a filter miss): say why and what's next.
  const nothingOpen = counts.package.vulns === 0 && counts.image.vulns === 0;

  if (status === "open" && !filtered && nothingOpen) {
    return (
      <main className="flex min-h-0 flex-1 flex-col gap-6 p-4 sm:p-6">
        {header}
        {counts.hosts === 0 ? (
          <EmptyState
            size="page"
            icon={ShieldCheckIcon}
            title="No hosts yet"
            description="Vulnerabilities are matched against the packages your hosts report. Add a host to start."
            action={
              <Button asChild>
                <OrgLink href="/hosts">
                  <PlusIcon aria-hidden />
                  Add a host
                </OrgLink>
              </Button>
            }
          />
        ) : (
          <EmptyState
            size="page"
            icon={ShieldCheckIcon}
            title="No open vulnerabilities"
            description={`No package on your ${counts.hosts === 1 ? "host" : `${counts.hosts} hosts`}, or in the images their containers run, matches a known vulnerability. New advisories are matched as they're published.`}
            action={
              <Button asChild variant="outline">
                <OrgLink href={`${basePath}?status=resolved`}>View resolved</OrgLink>
              </Button>
            }
          />
        )}
      </main>
    );
  }

  return (
    <main className="flex min-h-0 flex-1 flex-col gap-4 p-4 sm:p-6">
      {header}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedLinks
          label="Vulnerability status"
          items={[
            {
              href: statusHref("open"),
              label: "Open",
              active: status === "open",
            },
            {
              href: statusHref("resolved"),
              label: "Resolved",
              active: status === "resolved",
            },
          ]}
        />
      </div>
      {status === "open" ? (
        <KindSummary counts={counts} basePath={basePath} />
      ) : (
        <p className="text-chatcn-fg-muted text-sm">
          No longer found on any host or in any image. A vulnerability moves back to Open if it
          reappears.
        </p>
      )}

      <FleetVulnsTable
        // Remount on status change: the columns differ.
        key={status}
        rows={rows}
        total={total}
        state={state}
        status={status}
        emptyMessage={
          status === "open"
            ? "Nothing on this page."
            : "Nothing resolved yet. A vulnerability appears here once no host or image is affected by it."
        }
      />
    </main>
  );
}
