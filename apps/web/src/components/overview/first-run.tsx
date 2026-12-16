import { Spinner } from "@limpet/ui/components/chatcn/spinner";
import { ShieldCheckIcon } from "@limpet/ui/lib/chatcn-icons";
import { Container, Radar } from "lucide-react";
import type { ReactNode } from "react";

import { AddHostDialog } from "@/app/dashboard/[org]/hosts/add-host-dialog";
import { OrgLink } from "@/components/org-link";
import { Button } from "@/components/ui/button";
import type { CollectorAgent } from "@/lib/queries-remote";

import { AutoRefresh } from "./auto-refresh";
import { BlankTrends } from "./trends/blank-trends";

// What the Overview shows before any host has reported: the page's graphs,
// blank and blurred, under a popup that says how to start, then one that
// waits for the first snapshot. Only the popup changes between the two, and
// the graphs then fill in where they already were.

// Covers the page's content only, so the sidebar stays usable. Not a modal
// dialog for the same reason.
function OverBlankTrends({ children }: { children: ReactNode }) {
  return (
    <div className="relative">
      <BlankTrends />
      <div className="absolute inset-x-0 top-0 flex justify-center px-0 pt-6 sm:px-6 sm:pt-14">
        <section
          aria-labelledby="setup-title"
          className="bg-chatcn-surface rounded-chatcn-2xl shadow-chatcn-xl flex w-full max-w-[520px] flex-col gap-6 border p-6 sm:p-7"
        >
          {children}
        </section>
      </div>
    </div>
  );
}

function Intro({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <h2 id="setup-title" className="text-xl font-semibold tracking-tight text-balance">
        {title}
      </h2>
      <p className="text-chatcn-fg-muted text-sm">{children}</p>
    </div>
  );
}

const STEPS = [
  {
    icon: Container,
    title: "Install a limpet",
    body: "A small service that reads the machine and reports read-only facts, outbound only. Nothing listens on the host.",
  },
  {
    icon: Radar,
    title: "It reports its host",
    body: "The limpet sends its first snapshot within a minute of starting.",
  },
  {
    icon: ShieldCheckIcon,
    title: "See what needs fixing",
    body: "Vulnerabilities, open ports and pending reboots show up here, most urgent first.",
  },
];

export function ConnectFirstServer({
  serverUrl,
  agents,
  limitMessage,
}: {
  limitMessage: string | null;
  serverUrl: string;
  agents: CollectorAgent[];
}) {
  return (
    <OverBlankTrends>
      <Intro title="Let's connect your first server">
        limpet.sh watches your servers through limpets: small agents you install on them. Three
        steps and you&apos;re set.
      </Intro>
      <ol className="flex flex-col gap-4">
        {STEPS.map((s, i) => (
          <li key={s.title} className="flex gap-3">
            <span className="bg-chatcn-primary text-chatcn-primary-fg flex size-7 shrink-0 items-center justify-center rounded-full text-sm font-semibold tabular-nums">
              {i + 1}
            </span>
            <div className="flex flex-col gap-1">
              <p className="flex items-center gap-2 font-medium">
                <s.icon className="text-chatcn-fg-muted size-4" aria-hidden />
                {s.title}
              </p>
              <p className="text-chatcn-fg-muted text-sm">{s.body}</p>
            </div>
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap items-center gap-2">
        <AddHostDialog serverUrl={serverUrl} agents={agents} limitMessage={limitMessage} />
        <Button asChild variant="ghost">
          <OrgLink href="/agents">What&apos;s a limpet?</OrgLink>
        </Button>
      </div>
    </OverBlankTrends>
  );
}

// Agents or hosts exist, but no snapshot yet. `names` are the agents (or
// hosts) we are waiting on.
export function WaitingForFirstReport({ names }: { names: string[] }) {
  const who =
    names.length === 0
      ? "your limpet"
      : names.length <= 2
        ? names.join(" and ")
        : `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`;

  return (
    <OverBlankTrends>
      <AutoRefresh />
      <div role="status" className="flex flex-col gap-4">
        <Spinner />
        <Intro title={`Waiting for the first report from ${who}`}>
          Limpets report within a minute of starting. This page updates by itself when the first
          report arrives.
        </Intro>
      </div>
      <Button asChild variant="outline" className="self-start">
        <OrgLink href="/agents">Check limpets</OrgLink>
      </Button>
    </OverBlankTrends>
  );
}
