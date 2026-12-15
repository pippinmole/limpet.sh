import type { Metadata } from "next";

import { PageHeader } from "@/components/layout/page-header";
import { ConnectFirstServer, WaitingForFirstReport } from "@/components/overview/first-run";
import { GettingStarted } from "@/components/overview/getting-started";
import { NeedsAttention } from "@/components/overview/needs-attention";
import { Trends } from "@/components/overview/trends/trends";
import { getAttentionItems } from "@/lib/attention";
import { parseTrendFilters } from "@/lib/overview-trends";
import { getOnboardingState } from "@/lib/queries-onboarding";
import { getEstateHealth } from "@/lib/queries-overview";
import { getServersToFix, getVulnTrends } from "@/lib/queries-overview-trends";
import { getCollectorAgents } from "@/lib/queries-remote";
import { getHostUsage, hostLimitMessage } from "@/lib/queries-limits";
import type { SearchParams } from "@/lib/search-params";
import { requireViewer } from "@/lib/viewer";

import { AddHostDialog } from "./hosts/add-host-dialog";

export const metadata: Metadata = {
  title: "Overview",
};

export default async function DashboardPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const { workspaceId } = await requireViewer((await params).org);
  const filters = parseTrendFilters(await searchParams);

  const [onboarding, agents, estate, usage] = await Promise.all([
    getOnboardingState(workspaceId),
    getCollectorAgents(workspaceId),
    getEstateHealth(workspaceId),
    getHostUsage(workspaceId),
  ]);
  const serverUrl = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8080";

  // Revoked agents aren't in `agents`: they will never report, so with none
  // left there is nothing to wait for, whatever was set up before.
  const firstRun = !onboarding.hostReported && agents.length === 0;
  const header = (
    <PageHeader
      title="Overview"
      description="What needs attention now, and how your servers are doing over time."
      // The first-run popup carries its own Add host button.
      actions={
        firstRun ? undefined : (
          <AddHostDialog
            serverUrl={serverUrl}
            agents={agents}
            limitMessage={hostLimitMessage(usage)}
          />
        )
      }
    />
  );

  // Nothing has reported yet: how to start (or what we're waiting for) over
  // blank graphs, instead of zeros.
  if (!onboarding.hostReported) {
    const waitingOn = [
      ...estate.signals.neverConnected,
      ...estate.hosts.filter((h) => !h.reported).map((h) => h.name),
    ];

    return (
      <main className="flex min-h-0 flex-1 flex-col gap-6 p-4 sm:p-6">
        {header}
        {firstRun ? (
          <ConnectFirstServer
            serverUrl={serverUrl}
            agents={agents}
            limitMessage={hostLimitMessage(usage)}
          />
        ) : (
          <WaitingForFirstReport names={waitingOn} />
        )}
      </main>
    );
  }

  // After the first-run check, so a new account doesn't run these.
  const [attention, trends, servers] = await Promise.all([
    getAttentionItems(workspaceId, estate),
    getVulnTrends(workspaceId, filters),
    getServersToFix(workspaceId, filters.source),
  ]);

  return (
    <main className="flex min-h-0 flex-1 flex-col gap-6 p-4 sm:p-6">
      {header}
      <GettingStarted state={onboarding} />
      <NeedsAttention items={attention} />
      <Trends filters={filters} trends={trends} servers={servers} />
    </main>
  );
}
