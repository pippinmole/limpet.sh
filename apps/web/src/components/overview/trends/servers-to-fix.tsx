import { OrgLink } from "@/components/org-link";
import type { TrendSource } from "@/lib/overview-trends";
import type { ServerToFix } from "@/lib/queries-overview-trends";

import { Legend } from "./parts";

// The servers with the most open critical and high vulnerabilities, each
// linking to its own list.
export function ServersToFix({ servers, source }: { servers: ServerToFix[]; source: TrendSource }) {
  const most = Math.max(...servers.map((s) => s.critical + s.high));
  const kind = source === "images" ? "image" : "package";

  return (
    <>
      <Legend
        series={[
          { label: "Critical", color: "var(--chart-critical)" },
          { label: "High", color: "var(--chart-high)" },
        ]}
      />
      <ul className="-mx-2 flex flex-1 flex-col justify-around">
        {servers.map((s) => (
          <li key={s.id}>
            <OrgLink
              href={`/hosts/${s.id}/vulnerabilities?kind=${kind}`}
              title={`${s.name}: ${s.critical} critical, ${s.high} high`}
              className="hover:bg-chatcn-fill-hover/60 rounded-chatcn-md grid grid-cols-[minmax(0,7rem)_minmax(0,1fr)_auto] items-center gap-3 px-2 py-2 text-sm transition-colors"
            >
              <span className="truncate">{s.name}</span>
              <span className="flex h-2.5 gap-0.5" aria-hidden>
                <Segment value={s.critical} of={most} color="var(--chart-critical)" />
                <Segment value={s.high} of={most} color="var(--chart-high)" />
              </span>
              <span className="min-w-8 text-right font-medium tabular-nums">
                {(s.critical + s.high).toLocaleString("en-US")}
                <span className="sr-only">
                  : {s.critical} critical, {s.high} high
                </span>
              </span>
            </OrgLink>
          </li>
        ))}
      </ul>
    </>
  );
}

function Segment({ value, of, color }: { value: number; of: number; color: string }) {
  if (value === 0) return null;

  return (
    <span
      className="h-full min-w-1 rounded-xs last:rounded-r-full"
      style={{
        width: `${(value / of) * 100}%`,
        background: `linear-gradient(to right, color-mix(in oklab, ${color} 70%, transparent), ${color})`,
      }}
    />
  );
}
