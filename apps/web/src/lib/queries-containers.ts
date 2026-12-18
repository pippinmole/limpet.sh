import { pool } from "./db";
import type { ContainerMount, ContainerPort } from "./queries-docker";

// The containers of a workspace's hosts in one query (the MCP tool
// list_containers): the open rows of host_containers, whatever their state,
// with the host. Scoped by hosts.workspace_id, never per host. The columns
// from inspect (ports, networks, mounts, privileged...) are null for a
// container that was never inspected; they are passed on as null.

export const CONTAINER_STATES = [
  "created",
  "running",
  "paused",
  "restarting",
  "removing",
  "exited",
  "dead",
] as const;
export type ContainerState = (typeof CONTAINER_STATES)[number];

export type ContainerListRow = {
  hostId: string;
  hostname: string;
  label: string | null;
  id: string;
  name: string;
  image: string | null;
  imageId: string | null;
  // As stored: null when the agent didn't report one, and Docker states
  // beyond CONTAINER_STATES are passed on.
  state: string | null;
  startedAt: string | null;
  composeProject: string | null;
  composeService: string | null;
  swarmStack: string | null;
  swarmServiceName: string | null;
  labels: Record<string, string>;
  ports: ContainerPort[] | null;
  networks: string[] | null;
  networkMode: string | null;
  privileged: boolean | null;
  restartPolicy: string | null;
  mounts: ContainerMount[] | null;
  inspectError: string | null;
  // When the container began being in this state, not when it was created.
  firstSeenAt: string;
};

export type ContainersQuery = {
  // Only this host, archived or not; otherwise every active host.
  hostId: string | null;
  // Case-insensitive text in the name, image, Compose project or service, or
  // Swarm stack or service name.
  query: string | null;
  state: ContainerState | null;
  // true: only containers known to be privileged; false: only those known not
  // to be. A container whose value isn't known matches neither, and is counted
  // in unknownPrivileged: never inspected, its last inspect failed, or on a
  // host in gapHostIds, where a false is only what was last read.
  privileged: boolean | null;
  gapHostIds: string[];
  limit: number;
  offset: number;
};

// The containers of the hosts asked about, with what is known of privileged
// and the state. $1 workspace, $2 host, $3 text, $4 hosts with a Docker data
// gap, $5 the states Docker defines.
const BASE = `WITH h AS (
       SELECT id, hostname, label FROM hosts
       WHERE workspace_id = $1
         AND CASE WHEN $2::uuid IS NULL THEN archived_at IS NULL ELSE id = $2 END
     ),
     base AS (
       SELECT h.hostname, h.label, c.*,
              CASE WHEN c.inspect_error IS NOT NULL OR c.host_id = ANY($4::uuid[])
                   THEN CASE WHEN c.privileged IS TRUE THEN true END
                   ELSE c.privileged END AS priv,
              coalesce(c.state = ANY($5::text[]), false) AS state_known
       FROM h
       JOIN host_containers c ON c.host_id = h.id AND c.removed_at IS NULL
       WHERE ($3::text IS NULL OR position(lower($3) IN lower(concat_ws(chr(1), c.name, c.image,
              c.compose_project, c.compose_service, c.swarm_stack, c.swarm_service_name))) > 0)
     )`;

export async function getContainers(workspaceId: string, q: ContainersQuery) {
  const common = [workspaceId, q.hostId, q.query, q.gapHostIds, [...CONTAINER_STATES]];
  const countsQuery = pool.query<{ unknown_privileged: string; unknown_state: string }>(
    `${BASE}
     SELECT count(*) FILTER (WHERE $6::boolean IS NOT NULL AND priv IS NULL
                               AND ($7::text IS NULL OR state = $7 OR NOT state_known)) AS unknown_privileged,
            count(*) FILTER (WHERE $7::text IS NOT NULL AND NOT state_known
                               AND ($6::boolean IS NULL OR priv = $6)) AS unknown_state
     FROM base`,
    [...common, q.privileged, q.state],
  );
  const pageQuery = pool.query<{
    host_id: string;
    hostname: string;
    label: string | null;
    container_id: string;
    name: string;
    image: string | null;
    image_id: string | null;
    state: string | null;
    started_at: Date | null;
    compose_project: string | null;
    compose_service: string | null;
    swarm_stack: string | null;
    swarm_service_name: string | null;
    labels: Record<string, string> | null;
    ports: ContainerPort[] | null;
    networks: string[] | null;
    network_mode: string | null;
    privileged: boolean | null;
    restart_policy: string | null;
    mounts: ContainerMount[] | null;
    inspect_error: string | null;
    first_seen_at: Date;
    total: string;
  }>(
    `${BASE}
     SELECT host_id, hostname, label, container_id, name, image, image_id, state, started_at,
            compose_project, compose_service, swarm_stack, swarm_service_name, labels, ports,
            networks, network_mode, privileged, restart_policy, mounts, inspect_error,
            first_seen_at, count(*) OVER () AS total
     FROM base
     WHERE ($6::text IS NULL OR state = $6) AND ($7::boolean IS NULL OR priv = $7)
     ORDER BY lower(name), lower(coalesce(label, hostname)), host_id, row_key
     LIMIT $8 OFFSET $9`,
    [...common, q.state, q.privileged, q.limit, q.offset],
  );
  const [{ rows }, counts] = await Promise.all([pageQuery, countsQuery]);

  return {
    rows: rows.map((r): ContainerListRow => ({
      hostId: r.host_id,
      hostname: r.hostname,
      label: r.label,
      id: r.container_id,
      name: r.name,
      image: r.image,
      imageId: r.image_id,
      state: r.state,
      startedAt: r.started_at?.toISOString() ?? null,
      composeProject: r.compose_project,
      composeService: r.compose_service,
      swarmStack: r.swarm_stack,
      swarmServiceName: r.swarm_service_name,
      labels: r.labels ?? {},
      ports: r.ports,
      networks: r.networks,
      networkMode: r.network_mode,
      privileged: r.privileged,
      restartPolicy: r.restart_policy,
      mounts: r.mounts,
      inspectError: r.inspect_error,
      firstSeenAt: r.first_seen_at.toISOString(),
    })),
    total: rows.length ? Number(rows[0].total) : 0,
    // Containers that may match the other filters but whose privileged value or
    // state isn't known, so they can't be said to match or not. Each is counted
    // once: under privileged if that is unknown, else under state.
    unknownPrivileged: Number(counts.rows[0].unknown_privileged),
    unknownState: Number(counts.rows[0].unknown_state),
  };
}
