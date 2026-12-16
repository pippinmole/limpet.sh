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
  // to be. A container that was never inspected matches neither.
  privileged: boolean | null;
  limit: number;
  offset: number;
};

export async function getContainers(workspaceId: string, q: ContainersQuery) {
  const { rows } = await pool.query<{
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
    `WITH h AS (
       SELECT id, hostname, label FROM hosts
       WHERE workspace_id = $1
         AND CASE WHEN $2::uuid IS NULL THEN archived_at IS NULL ELSE id = $2 END
     )
     SELECT h.id AS host_id, h.hostname, h.label, c.container_id, c.name, c.image, c.image_id,
            c.state, c.started_at, c.compose_project, c.compose_service, c.swarm_stack,
            c.swarm_service_name, c.labels, c.ports, c.networks, c.network_mode, c.privileged,
            c.restart_policy, c.mounts, c.inspect_error, c.first_seen_at,
            count(*) OVER () AS total
     FROM h
     JOIN host_containers c ON c.host_id = h.id AND c.removed_at IS NULL
     WHERE ($3::text IS NULL OR c.state = $3)
       AND ($4::boolean IS NULL OR c.privileged = $4)
       AND ($5::text IS NULL OR position(lower($5) IN lower(concat_ws(chr(1), c.name, c.image,
              c.compose_project, c.compose_service, c.swarm_stack, c.swarm_service_name))) > 0)
     ORDER BY lower(c.name), lower(coalesce(h.label, h.hostname)), h.id, c.row_key
     LIMIT $6 OFFSET $7`,
    [workspaceId, q.hostId, q.state, q.privileged, q.query, q.limit, q.offset],
  );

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
  };
}
