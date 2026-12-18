import { pool } from "./db";
import { MY_CLUSTERS_CTE, type SwarmServicePort } from "./queries-docker-fleet";

// The workspace's Docker Swarms for the MCP tool list_swarm_services: a page
// of services over several clusters, the clusters' known nodes, and the Swarm
// hosts whose cluster isn't known, each in a fixed number of queries. Which
// clusters there are comes from getSwarmFacts (queries-data-status.ts), so
// the lists agree with data_status. Scoped by workspace_id like the
// dashboard's Swarm pages (queries-docker-fleet.ts), whose CTEs it shares.

export const SERVICE_MODES = ["replicated", "global", "replicated-job", "global-job"] as const;
export type ServiceMode = (typeof SERVICE_MODES)[number];

export const TASK_CONTAINERS_LISTED = 20;
export const NODES_LISTED = 50;

type HostRow = { id: string; hostname: string; label: string | null };

export type SwarmTaskContainer = {
  id: string;
  name: string | null;
  state: string | null;
  host: HostRow;
};

export type SwarmServiceRow = {
  clusterId: string;
  serviceId: string;
  name: string;
  stack: string | null;
  // Null for a plugin service, which runs no container image.
  image: string | null;
  // As stored; null when the agent didn't recognize it.
  mode: string | null;
  // Set for replicated services only.
  replicas: number | null;
  // Null when the engine didn't report them.
  runningTasks: number | null;
  desiredTasks: number | null;
  ports: SwarmServicePort[];
  // A new image, scale or other change to the definition starts it over.
  firstSeenAt: string;
  // On hosts with an agent, at most TASK_CONTAINERS_LISTED.
  containers: SwarmTaskContainer[];
  containersTotal: number;
};

export type SwarmServicesQuery = {
  clusterIds: string[];
  // Case-insensitive text in the service name, stack or image.
  query: string | null;
  limit: number;
  offset: number;
};

// A job finishes its tasks, so fewer running than wanted says nothing. An
// unrecognized mode can be a job. Null when it can't be told.
const SHORT = `CASE WHEN ss.mode IN ('replicated', 'global') THEN ss.running_tasks < ss.desired_tasks END`;
const IS_JOB = `coalesce(ss.mode IN ('replicated-job', 'global-job'), false)`;

// $1 workspace, $2 clusters, $3 text.
const MATCHING = `FROM swarm_services ss
     WHERE ss.workspace_id = $1 AND ss.removed_at IS NULL AND ss.cluster_id = ANY($2::text[])
       AND ($3::text IS NULL
            OR position(lower($3) IN lower(concat_ws(chr(1), ss.name, ss.swarm_stack, ss.image))) > 0)`;

export async function getSwarmServices(workspaceId: string, q: SwarmServicesQuery) {
  const common = [workspaceId, q.clusterIds, q.query];
  const [counts, page] = await Promise.all([
    // Apart from the page: the tool's lists share a cursor, so a page can be
    // past the end of this one.
    pool.query<{ total: number; short: number; unknown: number }>(
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE ${SHORT})::int AS short,
              count(*) FILTER (WHERE ${SHORT} IS NULL AND NOT ${IS_JOB})::int AS unknown
       ${MATCHING}`,
      common,
    ),
    pool.query<Omit<SwarmServiceRow, "firstSeenAt"> & { firstSeenAt: Date }>(
      `WITH page AS (
         SELECT ss.*, coalesce(${SHORT}, false) AS short
         ${MATCHING}
         ORDER BY short DESC, lower(ss.name), ss.cluster_id, ss.service_id
         LIMIT $4 OFFSET $5
       )
       SELECT p.cluster_id AS "clusterId", p.service_id AS "serviceId", p.name,
              p.swarm_stack AS stack, p.image, p.mode, p.replicas,
              p.running_tasks AS "runningTasks", p.desired_tasks AS "desiredTasks", p.ports,
              p.first_seen_at AS "firstSeenAt",
              coalesce(t.containers, '[]') AS containers, coalesce(t.total, 0) AS "containersTotal"
       FROM page p
       LEFT JOIN LATERAL (
         SELECT max(c.total)::int AS total,
                json_agg(json_build_object(
                  'id', c.container_id, 'name', c.name, 'state', c.state,
                  'host', json_build_object('id', c.host_id, 'hostname', c.hostname, 'label', c.label)
                ) ORDER BY c.rn) AS containers
         FROM (
           SELECT hc.container_id, hc.name, hc.state, h.id AS host_id, h.hostname, h.label,
                  count(*) OVER () AS total,
                  row_number() OVER (
                    ORDER BY coalesce(hc.state = 'running', false) DESC,
                             lower(coalesce(h.label, h.hostname)), h.id, hc.name, hc.container_id
                  ) AS rn
           FROM host_containers hc
           JOIN hosts h ON h.id = hc.host_id AND h.workspace_id = $1 AND h.archived_at IS NULL
           WHERE hc.swarm_service_id = p.service_id AND hc.removed_at IS NULL
         ) c
         WHERE c.rn <= ${TASK_CONTAINERS_LISTED}
       ) t ON true
       ORDER BY p.short DESC, lower(p.name), p.cluster_id, p.service_id`,
      [...common, q.limit, q.offset],
    ),
  ]);

  return {
    rows: page.rows.map((r): SwarmServiceRow => ({
      ...r,
      firstSeenAt: r.firstSeenAt.toISOString(),
    })),
    ...counts.rows[0],
  };
}

export type SwarmNodeRow = HostRow & { role: string | null; state: string | null };

export type SwarmClusterNodes = {
  clusterId: string;
  // The services in its last known list, whatever the query.
  services: number;
  // Managers first, at most NODES_LISTED.
  nodes: SwarmNodeRow[];
  // The ids of the others.
  unlistedIds: string[];
};

// The hosts known to be in each cluster: its managers, and the hosts running
// its tasks. A host that is a manager of another cluster now is left out:
// its old task containers don't make it a node of this one.
export async function getSwarmNodes(
  workspaceId: string,
  clusterIds: string[],
): Promise<SwarmClusterNodes[]> {
  const { rows } = await pool.query<SwarmClusterNodes>(
    `WITH ${MY_CLUSTERS_CTE},
     known AS (
       SELECT n.cluster_id, h.id, h.hostname, h.label, hd.swarm_role, hd.swarm_state,
              row_number() OVER (
                PARTITION BY n.cluster_id
                ORDER BY coalesce(hd.swarm_role = 'manager', false) DESC,
                         lower(coalesce(h.label, h.hostname)), h.id
              ) AS rn
       FROM nodes n
       JOIN my_hosts h ON h.id = n.host_id
       LEFT JOIN host_docker hd ON hd.host_id = h.id
       WHERE hd.swarm_cluster_id IS NULL OR hd.swarm_cluster_id = n.cluster_id
     )
     SELECT c.id AS "clusterId",
            (SELECT count(*)::int FROM svc WHERE svc.cluster_id = c.id) AS services,
            coalesce((SELECT json_agg(k.id ORDER BY k.rn) FROM known k
                      WHERE k.cluster_id = c.id AND k.rn > ${NODES_LISTED}), '[]') AS "unlistedIds",
            coalesce((SELECT json_agg(json_build_object(
                        'id', k.id, 'hostname', k.hostname, 'label', k.label,
                        'role', k.swarm_role, 'state', k.swarm_state) ORDER BY k.rn)
                      FROM known k WHERE k.cluster_id = c.id AND k.rn <= ${NODES_LISTED}), '[]') AS nodes
     FROM unnest($2::text[]) c(id)
     ORDER BY c.id`,
    [workspaceId, clusterIds],
  );

  return rows;
}

// The hosts that are in a Swarm, by the engine's word or because they run
// its tasks, without a known cluster: workers aren't told its id, and their
// tasks belong to no service that a manager here has reported.
export async function getSwarmHostsWithoutCluster(workspaceId: string): Promise<SwarmNodeRow[]> {
  const { rows } = await pool.query<SwarmNodeRow>(
    `WITH ${MY_CLUSTERS_CTE}
     SELECT h.id, h.hostname, h.label, hd.swarm_role AS role, hd.swarm_state AS state
     FROM my_hosts h
     LEFT JOIN host_docker hd ON hd.host_id = h.id
     WHERE (hd.swarm_state IN ('active', 'locked')
            OR EXISTS (SELECT 1 FROM host_containers c
                       WHERE c.host_id = h.id AND c.removed_at IS NULL
                         AND c.swarm_service_id IS NOT NULL))
       AND NOT EXISTS (SELECT 1 FROM nodes n WHERE n.host_id = h.id)
     ORDER BY lower(coalesce(h.label, h.hostname)), h.id`,
    [workspaceId],
  );

  return rows;
}
