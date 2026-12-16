import { pool } from "./db";
import { MY_CLUSTERS_CTE } from "./queries-docker-fleet";
import type { CollectorStatus } from "./queries-inventory";

// What limpet.sh knows about each host's collected facts: what the agents
// last said about their collectors, and when each kind of stored fact was
// last confirmed. The MCP tools turn it into data_status
// (lib/mcp/data-status.ts), which says why a fact is missing or old.

// How long a confirmation made by agent "a" counts as current: the
// silent-agent rule of AGENT_STATUS_SQL (queries.ts).
const freshFor = (interval: string) =>
  `make_interval(secs => greatest(3 * coalesce(${interval}, 900), 120))`;

// One agent's newest snapshot of a host.
export type AgentReport = {
  // Reaches the host over the network (ssh, winrm).
  remote: boolean;
  // Null: no snapshot yet, or an agent too old to report its collectors.
  collectors: Record<string, CollectorStatus & { truncated?: boolean }> | null;
  collectedAt: string | null;
  fresh: boolean;
};

// The stored rows of one kind of fact, on a host or in a Swarm.
export type StoredFact = {
  confirmedAt: string;
  fresh: boolean;
  // False when the last list was cut, so the rows are only part of it.
  complete: boolean;
};

export type HostFacts = {
  id: string;
  hostname: string;
  label: string | null;
  reports: AgentReport[];
  // The host's newest snapshot, whichever agent sent it: the one the
  // dashboard and the tools read facts from that are only on snapshots.
  latest: AgentReport | null;
  // By fact kind: "packages:deb", and the kinds of host_fact_state.
  stored: Record<string, StoredFact>;
};

// Every agent collecting a host counts, because each reads what it can:
// revoked and disabled ones only when no other is left. hostIds null: the
// workspace's hosts without the archived ones; otherwise exactly those.
export async function getHostFacts(
  workspaceId: string,
  hostIds: string[] | null,
): Promise<HostFacts[]> {
  const { rows } = await pool.query<HostFacts>(
    `WITH h AS (
       SELECT id, hostname, label FROM hosts
       WHERE workspace_id = $1
         AND CASE WHEN $2::uuid[] IS NULL THEN archived_at IS NULL ELSE id = ANY($2) END
     ),
     ag AS (
       SELECT ah.host_id, a.id AS agent_id, ah.mode, a.push_interval_seconds,
              ah.enabled AND a.revoked_at IS NULL AS active,
              bool_or(ah.enabled AND a.revoked_at IS NULL) OVER (PARTITION BY ah.host_id) AS any_active
       FROM h
       JOIN agent_hosts ah ON ah.host_id = h.id
       JOIN agents a ON a.id = ah.agent_id AND a.workspace_id = $1
     ),
     reports AS (
       SELECT ag.host_id,
              json_agg(json_build_object(
                'remote', ag.mode <> 'local',
                'collectors', s.collector_status,
                'collectedAt', s.collected_at,
                'fresh', coalesce(now() - s.collected_at <= ${freshFor("ag.push_interval_seconds")}, false)
              ) ORDER BY s.collected_at DESC NULLS LAST, ag.agent_id) AS reports
       FROM ag
       LEFT JOIN LATERAL (
         SELECT sn.collected_at, sn.collector_status FROM snapshots sn
         WHERE sn.host_id = ag.host_id AND sn.agent_id = ag.agent_id
         ORDER BY sn.collected_at DESC LIMIT 1
       ) s ON true
       WHERE ag.active OR NOT ag.any_active
       GROUP BY ag.host_id
     ),
     latest AS (
       SELECT h.id AS host_id,
              json_build_object(
                'remote', coalesce(ag.mode <> 'local', false),
                'collectors', s.collector_status,
                'collectedAt', s.collected_at,
                'fresh', now() - s.collected_at <= ${freshFor("a.push_interval_seconds")}
              ) AS latest
       FROM h
       CROSS JOIN LATERAL (
         SELECT sn.agent_id, sn.collected_at, sn.collector_status FROM snapshots sn
         WHERE sn.host_id = h.id
         ORDER BY sn.collected_at DESC LIMIT 1
       ) s
       LEFT JOIN agents a ON a.id = s.agent_id
       LEFT JOIN ag ON ag.agent_id = s.agent_id AND ag.host_id = h.id
     ),
     state AS (
       SELECT i.host_id, 'packages:' || i.ecosystem AS kind, i.confirmed_at,
              i.confirmed_snapshot_id, true AS complete
       FROM h JOIN host_inventory_state i ON i.host_id = h.id
       UNION ALL
       SELECT f.host_id, f.kind, f.confirmed_at, f.confirmed_snapshot_id, f.set_hash IS NOT NULL
       FROM h JOIN host_fact_state f ON f.host_id = h.id
     ),
     stored AS (
       SELECT st.host_id,
              json_object_agg(st.kind, json_build_object(
                'confirmedAt', st.confirmed_at,
                'fresh', now() - st.confirmed_at <= ${freshFor("coalesce(a.push_interval_seconds, least_interval.secs)")},
                'complete', st.complete
              )) AS stored
       FROM state st
       LEFT JOIN snapshots cs ON cs.id = st.confirmed_snapshot_id
       LEFT JOIN agents a ON a.id = cs.agent_id
       LEFT JOIN LATERAL (
         SELECT min(ag.push_interval_seconds) AS secs FROM ag WHERE ag.host_id = st.host_id
       ) least_interval ON true
       GROUP BY st.host_id
     )
     SELECT h.id, h.hostname, h.label,
            coalesce(r.reports, '[]') AS reports, l.latest, coalesce(s.stored, '{}') AS stored
     FROM h
     LEFT JOIN reports r ON r.host_id = h.id
     LEFT JOIN latest l ON l.host_id = h.id
     LEFT JOIN stored s ON s.host_id = h.id
     ORDER BY lower(coalesce(h.label, h.hostname)), h.id`,
    [workspaceId, hostIds],
  );

  return rows;
}

export type SwarmFacts = {
  clusterId: string;
  // Null before a manager's first service list (confirmed_at -infinity).
  stored: StoredFact | null;
  // The cluster's managers, and every host known to be in it.
  managerIds: string[];
  nodeIds: string[];
};

// The workspace's Swarm clusters, as the dashboard's Swarm page knows them,
// without those that only archived hosts were in.
export async function getSwarmFacts(workspaceId: string): Promise<SwarmFacts[]> {
  const { rows } = await pool.query<SwarmFacts>(
    `WITH ${MY_CLUSTERS_CTE}
     SELECT ids.cluster_id AS "clusterId",
            CASE WHEN isfinite(sc.confirmed_at) THEN json_build_object(
              'confirmedAt', sc.confirmed_at,
              'fresh', now() - sc.confirmed_at <= ${freshFor("a.push_interval_seconds")},
              'complete', sc.set_hash IS NOT NULL
            ) END AS stored,
            ARRAY(SELECT hd.host_id::text FROM host_docker hd JOIN my_hosts h ON h.id = hd.host_id
                  WHERE hd.swarm_cluster_id = ids.cluster_id) AS "managerIds",
            ARRAY(SELECT n.host_id::text FROM nodes n WHERE n.cluster_id = ids.cluster_id) AS "nodeIds"
     FROM ids
     LEFT JOIN swarm_clusters sc ON sc.workspace_id = $1 AND sc.cluster_id = ids.cluster_id
     LEFT JOIN hosts lm ON lm.id = sc.last_manager_host_id AND lm.workspace_id = $1
     LEFT JOIN snapshots cs ON cs.id = sc.confirmed_snapshot_id
     LEFT JOIN agents a ON a.id = cs.agent_id
     WHERE lm.archived_at IS NULL
        OR EXISTS (SELECT 1 FROM nodes n WHERE n.cluster_id = ids.cluster_id)
     ORDER BY ids.cluster_id`,
    [workspaceId],
  );

  return rows;
}

// The hosts running a task of a Swarm service that no manager in the
// workspace has reported, so they are in a Swarm limpet.sh doesn't know.
export async function getUnknownSwarmHosts(workspaceId: string): Promise<string[]> {
  const { rows } = await pool.query<{ id: string }>(
    `SELECT DISTINCT c.host_id::text AS id
     FROM host_containers c
     JOIN hosts h ON h.id = c.host_id AND h.workspace_id = $1
     WHERE c.removed_at IS NULL AND c.swarm_service_id IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM swarm_services s
         WHERE s.workspace_id = $1 AND s.service_id = c.swarm_service_id
       )`,
    [workspaceId],
  );

  return rows.map((r) => r.id);
}
