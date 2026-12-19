import {
  flowInterval,
  formatPoint,
  type TrendRange,
  trendRangeLabel,
  pointTotal,
  type TrendFilters,
  type TrendSource,
} from "@/lib/overview-trends";
import type { ServerToFix, VulnTrends } from "@/lib/queries-overview-trends";

import { OpenVulnsChart } from "./open-vulns-chart";
import { NothingToShow, TrendCard } from "./parts";
import { ServersToFix } from "./servers-to-fix";
import { TrendsView } from "./trends-view";
import { FlowChart } from "./flow-chart";

const NOTHING_YET: Record<TrendSource, string> = {
  packages: "No vulnerabilities found in your servers' packages so far.",
  images: "No vulnerabilities found in container images so far.",
};

const n = (value: number) => value.toLocaleString("en-US");

// "290 open now, down 41 since 14 Sep 2026."
function openSummary({ points }: VulnTrends): string {
  const latest = points[points.length - 1];
  const now = pointTotal(latest);
  const change = now - pointTotal(points[0]);
  const day = formatPoint(points[0].at, latest.at - points[0].at);
  const since = `since ${day}`;

  return change === 0
    ? `${n(now)} open now, the same as on ${day}.`
    : `${n(now)} open now, ${change < 0 ? "down" : "up"} ${n(Math.abs(change))} ${since}.`;
}

function flowSummary({ flows }: VulnTrends, range: TrendRange): string {
  if (flowInterval(range).label !== "week") {
    const opened = flows.reduce((sum, row) => sum + row.opened, 0);
    const fixed = flows.reduce((sum, row) => sum + row.fixed, 0);

    return `${n(opened)} new and ${n(fixed)} fixed in the ${trendRangeLabel(range).toLowerCase()}.`;
  }

  const weeks = flows;

  if (weeks.length < 2)
    return `${n(weeks[0].opened)} new and ${n(weeks[0].fixed)} fixed this week.`;

  const ahead = weeks.filter((w) => w.fixed > w.opened).length;

  return `More fixed than new in ${ahead} of the last ${weeks.length} weeks.`;
}

// The Overview's graphs (DOMAIN_MODEL.md §3.6 "Overview").
export function Trends({
  filters,
  trends,
  servers,
}: {
  filters: TrendFilters;
  trends: VulnTrends | null;
  servers: ServerToFix[];
}) {
  const nothing = <NothingToShow>{NOTHING_YET[filters.source]}</NothingToShow>;

  return (
    <TrendsView filters={filters}>
      <TrendCard title="Open vulnerabilities" description={trends && openSummary(trends)}>
        {trends ? <OpenVulnsChart points={trends.points} /> : nothing}
      </TrendCard>
      <div className="grid gap-4 lg:grid-cols-2">
        <TrendCard
          title={`New vs fixed per ${flowInterval(filters.range).label}`}
          description={trends && flowSummary(trends, filters.range)}
        >
          {trends ? <FlowChart flows={trends.flows} range={filters.range} /> : nothing}
        </TrendCard>
        <TrendCard
          title="Servers to fix first"
          description="Most open critical and high vulnerabilities right now."
        >
          {servers.length > 0 ? (
            <ServersToFix servers={servers} source={filters.source} />
          ) : (
            <NothingToShow>No critical or high vulnerabilities open.</NothingToShow>
          )}
        </TrendCard>
      </div>
    </TrendsView>
  );
}
