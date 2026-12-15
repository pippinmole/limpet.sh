import type { ReactNode } from "react";

import { Legend } from "@/components/overview/trends/parts";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";

// Decoration behind the sign-in and other bare pages: a faded wall of cards
// in the Overview's style. Every number here is made up and fixed; the pages
// are public, so nothing is ever read from the database. It is plain SVG and
// HTML rendered on the server, hidden from assistive tech, inert, and not
// animated.

const SEVERITY = [
  { key: "critical", label: "Critical", color: "var(--chart-critical)" },
  { key: "high", label: "High", color: "var(--chart-high)" },
  { key: "medium", label: "Medium", color: "var(--chart-medium)" },
  { key: "low", label: "Low", color: "var(--chart-low)" },
] as const;

// Open vulnerabilities per day over four weeks, slowly being worked down.
const OPEN: Record<(typeof SEVERITY)[number]["key"], number[]> = {
  critical: [6, 6, 7, 7, 6, 8, 7, 6, 5, 5, 6, 5, 4, 4, 5, 4, 3, 3, 4, 3, 3, 2, 3, 2],
  high: [
    18, 19, 18, 21, 22, 20, 19, 20, 18, 17, 18, 16, 15, 16, 14, 13, 14, 12, 12, 11, 12, 10, 11, 10,
  ],
  medium: [
    34, 35, 37, 36, 38, 40, 39, 37, 38, 36, 34, 35, 33, 31, 32, 30, 29, 30, 28, 27, 26, 27, 25, 24,
  ],
  low: [
    22, 22, 23, 24, 23, 25, 26, 25, 24, 25, 24, 23, 23, 22, 22, 21, 22, 20, 21, 20, 19, 20, 19, 18,
  ],
};

const WEEKS = [
  { week: "Oct 6", opened: 14, fixed: 9 },
  { week: "Oct 13", opened: 9, fixed: 12 },
  { week: "Oct 20", opened: 17, fixed: 11 },
  { week: "Oct 27", opened: 8, fixed: 15 },
  { week: "Nov 3", opened: 11, fixed: 13 },
  { week: "Nov 10", opened: 6, fixed: 10 },
  { week: "Nov 17", opened: 12, fixed: 16 },
  { week: "Nov 24", opened: 7, fixed: 12 },
  { week: "Dec 1", opened: 9, fixed: 14 },
  { week: "Dec 8", opened: 5, fixed: 11 },
];

const CATEGORIES = [
  { label: "OS packages", value: 214 },
  { label: "Container images", value: 158 },
  { label: "Language packages", value: 96 },
  { label: "Exposed ports", value: 12 },
  { label: "Kernel", value: 7 },
];

const LISTENERS = [
  { port: "22/tcp", process: "sshd", bind: "0.0.0.0", exposed: true },
  { port: "443/tcp", process: "nginx", bind: "0.0.0.0", exposed: true },
  { port: "6379/tcp", process: "redis-server", bind: "0.0.0.0", exposed: true },
  { port: "5432/tcp", process: "postgres", bind: "127.0.0.1", exposed: false },
  { port: "9100/tcp", process: "node_exporter", bind: "10.0.1.4", exposed: false },
];

export const IMAGES = [
  { name: "nginx:1.25", critical: 2, high: 9 },
  { name: "postgres:15.4", critical: 1, high: 7 },
  { name: "node:18-alpine", critical: 0, high: 6 },
  { name: "redis:7.0", critical: 1, high: 3 },
  { name: "grafana:10.1", critical: 0, high: 2 },
];

const HOSTS = [
  { name: "web-01", seen: "just now", fresh: true },
  { name: "web-02", seen: "1 min ago", fresh: true },
  { name: "db-primary", seen: "2 min ago", fresh: true },
  { name: "worker-03", seen: "4 min ago", fresh: true },
  { name: "bastion", seen: "3 h ago", fresh: false },
];

const PENDING = [142, 138, 151, 147, 133, 129, 136, 124, 118, 121, 112, 106, 109, 98];

// The same 43 hosts, two of them quiet.
const REPORTING = Array.from({ length: 43 }, (_, i) => ({
  id: `host-${i}`,
  ok: i !== 17 && i !== 36,
}));

const W = 300;
const H = 100;

function x(i: number, n: number) {
  return (i / (n - 1)) * W;
}

function line(values: number[], max: number) {
  return values.map((v, i) => `${x(i, values.length)},${H - (v / max) * H}`).join(" ");
}

/** The stacked severity areas alone; also drawn on the homepage. */
export function SeverityArea({ className }: { className?: string }) {
  const days = OPEN.critical.length;
  const totals = Array.from({ length: days }, (_, i) =>
    SEVERITY.reduce((sum, s) => sum + OPEN[s.key][i], 0),
  );
  const max = Math.max(...totals) * 1.1;
  // Each layer sits on the ones before it.
  const stacked = (k: number) =>
    Array.from({ length: days }, (_, i) =>
      SEVERITY.slice(0, k).reduce((sum, s) => sum + OPEN[s.key][i], 0),
    );
  const layers = SEVERITY.map((s, k) => {
    const top = stacked(k + 1);
    const base = stacked(k)
      .map((v, i) => `${x(i, days)},${H - (v / max) * H}`)
      .reverse()
      .join(" ");

    return { ...s, area: `M${line(top, max)} L${base} Z`, edge: line(top, max) };
  });

  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className={cn("w-full", className)}>
      {[0.25, 0.5, 0.75, 1].map((f) => (
        <line
          key={f}
          x1={0}
          x2={W}
          y1={H * f}
          y2={H * f}
          stroke="var(--chatcn-gray-200)"
          vectorEffect="non-scaling-stroke"
        />
      ))}
      {layers.map((l) => (
        <g key={l.key}>
          <path d={l.area} fill={l.color} fillOpacity={0.28} />
          <polyline
            points={l.edge}
            fill="none"
            stroke={l.color}
            strokeWidth={1.5}
            vectorEffect="non-scaling-stroke"
          />
        </g>
      ))}
    </svg>
  );
}

function StackedArea() {
  return (
    <>
      <Legend series={SEVERITY.map((s) => ({ ...s, value: OPEN[s.key].at(-1) }))} />
      <SeverityArea className="h-44" />
      <Axis labels={["Nov 17", "Nov 24", "Dec 1", "Dec 8", "Dec 15"]} />
    </>
  );
}

const FLOW = [
  { key: "opened", label: "New", color: "var(--chart-opened)" },
  { key: "fixed", label: "Fixed", color: "var(--chart-fixed)" },
] as const;

/** The new and fixed columns alone; also drawn on the homepage. */
export function WeeklyColumns({ className }: { className?: string }) {
  const max = Math.max(...WEEKS.flatMap((w) => [w.opened, w.fixed]));

  return (
    <div className={cn("flex items-end justify-between", className)}>
      {WEEKS.map((w) => (
        <div key={w.week} className="flex h-full flex-1 items-end justify-center gap-0.5">
          {FLOW.map((b) => (
            <span
              key={b.key}
              className="w-2 rounded-t"
              style={{ height: `${(w[b.key] / max) * 100}%`, backgroundColor: b.color }}
            />
          ))}
        </div>
      ))}
    </div>
  );
}

function WeeklyBars() {
  return (
    <>
      <Legend series={FLOW.map(({ label, color }) => ({ label, color }))} />
      <WeeklyColumns className="h-32 gap-2" />
      <Axis labels={[WEEKS[0].week, WEEKS[4].week, WEEKS[9].week]} />
    </>
  );
}

function Axis({ labels }: { labels: string[] }) {
  return (
    <div className="text-chatcn-fg-subtle flex justify-between text-xs">
      {labels.map((l) => (
        <span key={l}>{l}</span>
      ))}
    </div>
  );
}

function Sparkline({ values, color }: { values: number[]; color: string }) {
  const max = Math.max(...values) * 1.1;

  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="h-10 w-full">
      <polyline
        points={line(values, max)}
        fill="none"
        stroke={color}
        strokeWidth={1.5}
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

function Tile({ label, value, note }: { label: string; value: string; note: ReactNode }) {
  return (
    <Panel title={label}>
      <p className="text-3xl font-semibold tabular-nums">{value}</p>
      <p className="text-chatcn-fg-muted text-sm">{note}</p>
    </Panel>
  );
}

function Panel({
  title,
  description,
  className,
  children,
}: {
  title: string;
  description?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Card className={cn("gap-4 py-5", className)}>
      <div className="flex flex-col gap-1.5 px-5">
        <p className="leading-none font-semibold">{title}</p>
        {description && <p className="text-chatcn-fg-muted text-sm">{description}</p>}
      </div>
      <div className="flex flex-col gap-4 px-5">{children}</div>
    </Card>
  );
}

export function Bar({ value, of, color }: { value: number; of: number; color: string }) {
  return (
    <span
      className="h-full rounded-full"
      style={{ width: `${(value / of) * 100}%`, backgroundColor: color }}
    />
  );
}

export function ChartBackdrop() {
  const categoryMax = Math.max(...CATEGORIES.map((c) => c.value));
  const imageMax = Math.max(...IMAGES.map((i) => i.critical + i.high));

  return (
    <div
      aria-hidden
      inert
      className="pointer-events-none fixed inset-0 -z-10 hidden overflow-hidden select-none sm:block"
      style={{
        // Clear in the middle, where the form is, and fading out towards the
        // bottom so the wall never ends at a hard edge.
        maskImage:
          "radial-gradient(ellipse 50% 55% at 50% 50%, transparent 25%, rgb(0 0 0 / 0.55) 60%, #000 100%), linear-gradient(to bottom, #000 55%, transparent 95%)",
        maskComposite: "intersect",
      }}
    >
      <div className="absolute top-32 left-1/2 grid w-[80rem] -translate-x-1/2 grid-flow-dense grid-cols-4 gap-4 opacity-40 blur-[3px] dark:opacity-30">
        <Panel
          title="Open vulnerabilities"
          description="By severity, last 4 weeks"
          className="col-span-2"
        >
          <StackedArea />
        </Panel>
        <Tile label="Hosts reporting" value="41 / 43" note="Last check-in 1 min ago" />
        <Panel title="Fleet" description="Each square is a host">
          <div className="grid grid-cols-11 gap-1">
            {REPORTING.map(({ id, ok }) => (
              <span
                key={id}
                className={cn("aspect-square rounded-sm", ok ? "" : "bg-chatcn-fill")}
                style={ok ? { backgroundColor: "var(--chart-fixed)" } : undefined}
              />
            ))}
          </div>
        </Panel>

        <Panel title="Pending updates" description="Packages with an update available">
          <p className="text-3xl font-semibold tabular-nums">98</p>
          <p className="text-chatcn-fg-muted text-sm">17 security updates</p>
          <Sparkline values={PENDING} color="var(--chart-opened)" />
        </Panel>
        <Panel title="Found and fixed" description="Per week" className="col-span-2">
          <WeeklyBars />
        </Panel>
        <Tile label="Known exploited" value="2" note="On the CISA KEV list" />

        <Panel title="Findings by category">
          <ul className="flex flex-col gap-2.5 text-sm">
            {CATEGORIES.map((c) => (
              <li key={c.label} className="flex flex-col gap-1">
                <span className="flex justify-between">
                  {c.label}
                  <span className="tabular-nums">{c.value}</span>
                </span>
                <span className="bg-chatcn-fill flex h-2 overflow-hidden rounded-full">
                  <Bar value={c.value} of={categoryMax} color="var(--chart-low)" />
                </span>
              </li>
            ))}
          </ul>
        </Panel>
        <Panel title="Open ports" description="Listening services on web-01">
          <ul className="flex flex-col gap-2 font-mono text-xs">
            {LISTENERS.map((l) => (
              <li key={l.port} className="flex items-center gap-2">
                <span
                  className="size-2 shrink-0 rounded-full"
                  style={{
                    backgroundColor: l.exposed ? "var(--chart-high)" : "var(--chatcn-gray-400)",
                  }}
                />
                <span className="w-16">{l.port}</span>
                <span className="flex-1 truncate">{l.process}</span>
                <span className="text-chatcn-fg-muted">{l.bind}</span>
              </li>
            ))}
          </ul>
        </Panel>
        <Panel title="Image vulnerabilities" description="Critical and high">
          <ul className="flex flex-col gap-2.5 text-sm">
            {IMAGES.map((i) => (
              <li key={i.name} className="grid grid-cols-[7rem_1fr_auto] items-center gap-3">
                <span className="truncate">{i.name}</span>
                <span className="flex h-2.5 gap-0.5">
                  <Bar value={i.critical} of={imageMax} color="var(--chart-critical)" />
                  <Bar value={i.high} of={imageMax} color="var(--chart-high)" />
                </span>
                <span className="tabular-nums">{i.critical + i.high}</span>
              </li>
            ))}
          </ul>
        </Panel>
        <Panel title="Last seen">
          <ul className="flex flex-col gap-2.5 text-sm">
            {HOSTS.map((h) => (
              <li key={h.name} className="flex items-center gap-2">
                <span
                  className="size-2 shrink-0 rounded-full"
                  style={{
                    backgroundColor: h.fresh ? "var(--chart-fixed)" : "var(--chart-medium)",
                  }}
                />
                <span className="flex-1">{h.name}</span>
                <span className="text-chatcn-fg-muted">{h.seen}</span>
              </li>
            ))}
          </ul>
        </Panel>

        <Tile label="Mean time to fix" value="4.2 days" note="Critical and high, last 30 days" />
        <Tile label="Critical open" value="2" note="Down from 6 four weeks ago" />
        <Panel title="Open by severity" className="col-span-2">
          <span className="flex h-3 gap-0.5 overflow-hidden rounded-full">
            {SEVERITY.map((s) => (
              <Bar key={s.key} value={OPEN[s.key].at(-1) ?? 0} of={54} color={s.color} />
            ))}
          </span>
          <Legend series={SEVERITY.map((s) => ({ ...s, value: OPEN[s.key].at(-1) }))} />
        </Panel>
      </div>
    </div>
  );
}
