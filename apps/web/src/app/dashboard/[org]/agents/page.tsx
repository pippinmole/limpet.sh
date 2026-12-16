import { ArrowRightIcon, ServerIcon } from "@limpet/ui/lib/chatcn-icons";
import { RadioTower } from "lucide-react";
import type { Metadata } from "next";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { RefusalNotice } from "@/components/refusal-notice";
import { requireViewer } from "@/lib/viewer";
import { getAgentsWithHosts } from "@/lib/queries";
import { getHostUsage, hostLimitMessage, getRefusals } from "@/lib/queries-limits";
import { param, type SearchParams } from "@/lib/search-params";

import { AgentsTable } from "./agents-table";
import { RegisterAgentDialog } from "./register-agent-dialog";

export const metadata: Metadata = {
  title: "Limpets",
};

// Agents, each with the hosts it collects underneath (DOMAIN_MODEL.md §4).
// The machine list is /hosts; both pages open the same
// enrollment dialog (Q15).
export default async function AgentsPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const { workspaceId } = await requireViewer((await params).org);
  // ?q= prefills the table search (the command menu links agents here).
  const q = param(await searchParams, "q") ?? "";

  const [agents, usage, refusals] = await Promise.all([
    getAgentsWithHosts(workspaceId),
    getHostUsage(workspaceId),
    getRefusals(workspaceId),
  ]);

  // Same source of truth the docker-compose.dev/prod stacks use to tell
  // the browser bundle where the API lives; the agent needs the same URL.
  const serverUrl = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8080";
  const hostCount = new Set(agents.flatMap((a) => a.hosts.map((h) => h.hostId))).size;
  const empty = agents.length === 0;
  const install = (
    <RegisterAgentDialog serverUrl={serverUrl} limitMessage={hostLimitMessage(usage)} />
  );

  return (
    <main className="flex min-h-0 flex-1 flex-col gap-6 p-4 sm:p-6">
      <PageHeader
        title="Limpets"
        description="Limpets (agents) report on your hosts. Each one covers its own machine and any machines it reaches over SSH."
        meta={
          !empty && (
            <span className="tabular-nums">
              {agents.length} {agents.length === 1 ? "limpet" : "limpets"} · {hostCount}{" "}
              {hostCount === 1 ? "host" : "hosts"}
            </span>
          )
        }
        actions={!empty && install}
      />

      <RefusalNotice refusals={refusals} />

      {empty ? (
        <EmptyState
          icon={RadioTower}
          size="page"
          title="No limpets yet"
          description="Install the limpet on a machine you want to monitor. You get a one-time token and a command to run there; the machine then shows up as a host."
          action={install}
        >
          <AgentToHost />
        </EmptyState>
      ) : (
        <AgentsTable key={q} agents={agents} initialSearch={q} />
      )}
    </main>
  );
}

// "Agent ─▶ Host(s)": what an agent is for, at a glance.
function AgentToHost() {
  return (
    <p className="text-chatcn-fg-muted flex items-center gap-2 text-xs font-medium">
      <span className="inline-flex items-center gap-1">
        <RadioTower className="size-3.5" aria-hidden />
        Limpet
      </span>
      <ArrowRightIcon className="size-3.5" aria-label="reports" />
      <span className="inline-flex items-center gap-1">
        <ServerIcon className="size-3.5" aria-hidden />
        Host(s)
      </span>
    </p>
  );
}
