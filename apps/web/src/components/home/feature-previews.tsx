import type { ReactNode } from "react";

import { Bar, IMAGES, SeverityArea, WeeklyColumns } from "@/components/backdrop/chart-backdrop";

// The small pictures in the homepage's feature cards: what the dashboard shows, in miniature. Every
// number is made up and fixed, and nothing is read from the database. Hidden from assistive tech:
// the card's own text says what the feature does.

const SERVERS = [
  { name: "web-01", critical: 3, high: 11 },
  { name: "db-primary", critical: 1, high: 8 },
  { name: "worker-03", critical: 1, high: 5 },
];

const PORTS = [
  { port: 5432, process: "postgres", state: "Published by Docker", color: "var(--chart-critical)" },
  { port: 443, process: "nginx", state: "All interfaces", color: "var(--chart-medium)" },
  { port: 6379, process: "redis", state: "Loopback only", color: "var(--chart-fixed)" },
];

const ANSWER = [
  { name: "openssl", server: "web-01", why: "Being exploited", color: "var(--chart-critical)" },
  { name: "sudo", server: "db-primary", why: "Exploit likely", color: "var(--chart-high)" },
];

const CRITICAL_HIGH = [
  { label: "Critical", color: "var(--chart-critical)" },
  { label: "High", color: "var(--chart-high)" },
];

function Preview({
  title,
  legend = [],
  children,
}: {
  title: string;
  legend?: { label: string; color: string }[];
  children: ReactNode;
}) {
  return (
    <div
      aria-hidden="true"
      className="mb-4 flex h-24 flex-col gap-2 border-b border-chatcn-border pb-3 chatcn-text-12 text-chatcn-fg-muted select-none"
    >
      <div className="flex justify-between gap-3">
        <span className="truncate font-medium text-chatcn-fg">{title}</span>
        <span className="flex shrink-0 gap-3">
          {legend.map((l) => (
            <span key={l.label} className="flex items-center gap-1.5">
              <Dot color={l.color} />
              {l.label}
            </span>
          ))}
        </span>
      </div>
      <div className="flex min-h-0 flex-1 flex-col justify-between">{children}</div>
    </div>
  );
}

function Dot({ color }: { color: string }) {
  return <span className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: color }} />;
}

function CriticalHighRows({ rows }: { rows: { name: string; critical: number; high: number }[] }) {
  const most = Math.max(...rows.map((r) => r.critical + r.high));

  return rows.map((r) => (
    <div key={r.name} className="grid grid-cols-[6.5rem_1fr_1.25rem] items-center gap-3">
      <span className="truncate">{r.name}</span>
      <span className="flex h-2 gap-0.5">
        {r.critical > 0 && <Bar value={r.critical} of={most} color="var(--chart-critical)" />}
        <Bar value={r.high} of={most} color="var(--chart-high)" />
      </span>
      <span className="text-right font-medium text-chatcn-fg tabular-nums">
        {r.critical + r.high}
      </span>
    </div>
  ));
}

export function ServersPreview() {
  return (
    <Preview title="Servers to fix first" legend={CRITICAL_HIGH}>
      <CriticalHighRows rows={SERVERS} />
    </Preview>
  );
}

export function PortsPreview() {
  return (
    <Preview title="Listening ports">
      {PORTS.map((p) => (
        <div key={p.port} className="grid grid-cols-[2.5rem_1fr_auto] items-center gap-2">
          <span className="font-mono text-chatcn-fg">{p.port}</span>
          <span className="truncate font-mono">{p.process}</span>
          <span className="flex items-center gap-1.5">
            <Dot color={p.color} />
            {p.state}
          </span>
        </div>
      ))}
    </Preview>
  );
}

export function FixedPreview() {
  return (
    <Preview
      title="New vs fixed per week"
      legend={[
        { label: "New", color: "var(--chart-opened)" },
        { label: "Fixed", color: "var(--chart-fixed)" },
      ]}
    >
      <WeeklyColumns className="h-full gap-1" />
    </Preview>
  );
}

export function ImagesPreview() {
  return (
    <Preview title="Images to fix first" legend={CRITICAL_HIGH}>
      <CriticalHighRows rows={IMAGES.slice(0, 3)} />
    </Preview>
  );
}

export function TrendPreview() {
  return (
    <Preview title="Open vulnerabilities, last 4 weeks">
      <SeverityArea className="h-full" />
    </Preview>
  );
}

export function AskPreview() {
  return (
    <Preview title="Claude Code" legend={[{ label: "Read-only", color: "var(--chart-fixed)" }]}>
      <span className="truncate font-mono text-chatcn-fg">&gt; What should I patch first?</span>
      {ANSWER.map((a, i) => (
        <div key={a.name} className="grid grid-cols-[0.75rem_1fr_auto] items-center gap-2">
          <span className="tabular-nums">{i + 1}</span>
          <span className="truncate">
            <span className="font-medium text-chatcn-fg">{a.name}</span> on {a.server}
          </span>
          <span className="flex items-center gap-1.5">
            <Dot color={a.color} />
            {a.why}
          </span>
        </div>
      ))}
    </Preview>
  );
}
