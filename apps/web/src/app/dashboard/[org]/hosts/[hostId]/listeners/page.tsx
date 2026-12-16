import { NetworkIcon } from "@limpet/ui/lib/chatcn-icons";
import type { Metadata } from "next";

import { hostTitle, requireHost } from "@/lib/host-page";
import { getHostListeners } from "@/lib/queries-host-facts";

import { FactEmptyState, FactFreshnessNote } from "../fact-freshness";
import { ListenersTable } from "./listeners-table";

type Params = Promise<{ org: string; hostId: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { org, hostId } = await params;
  const { host } = await requireHost(org, hostId);

  return { title: `Listeners · ${hostTitle(host)}` };
}

// Current listening sockets (open host_listeners ranges): TCP in LISTEN
// state and bound, unconnected UDP sockets, with the owning process where
// the agent could read it. Whether a port is actually reachable from the
// internet depends on firewalls and is not known here.
export default async function HostListenersPage({ params }: { params: Params }) {
  const { org, hostId } = await params;
  const { workspaceId, host } = await requireHost(org, hostId);
  const { rows, freshness } = await getHostListeners(workspaceId, host.id);
  const exposed = rows.filter((r) => r.wildcard).length;
  const latest =
    freshness.tcp && freshness.udp
      ? freshness.tcp.confirmedAt > freshness.udp.confirmedAt
        ? freshness.tcp
        : freshness.udp
      : (freshness.tcp ?? freshness.udp);

  return (
    <div className="flex flex-col gap-3">
      <div>
        <h2 className="font-semibold">
          Listening ports{" "}
          {rows.length > 0 && (
            <span className="text-chatcn-fg-muted text-sm font-normal">
              {rows.length} sockets, {exposed} on all interfaces
            </span>
          )}
        </h2>
        <FactFreshnessNote label="listeners" freshness={latest} />
        {freshness.tcp && !freshness.udp && (
          <p className="text-chatcn-fg-muted text-xs">
            UDP listeners haven&apos;t been reported yet (older limpet).
          </p>
        )}
      </div>
      {rows.length > 0 ? (
        <ListenersTable rows={rows} />
      ) : (
        latest && (
          <FactEmptyState
            icon={NetworkIcon}
            title="No listening ports"
            description="The limpet found no TCP sockets in LISTEN state and no bound UDP sockets on this host."
            collectors={["tcp_listeners", "udp_listeners"]}
            collectorStatus={host.latestSnapshot?.collectorStatus}
          />
        )
      )}
    </div>
  );
}
