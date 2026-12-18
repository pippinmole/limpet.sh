import { pool } from "./db";

// The listening ports of a workspace's hosts in one query (the MCP tool
// list_listening_ports): the open rows of host_listeners, with the ports
// Docker publishes (host_containers.ports of running containers) and the
// Swarm services that publish a port through the ingress network
// (swarm_services.ports) merged into them, so a port is one row however it
// is seen. Scoped by hosts.workspace_id, never per host.

export const BINDINGS = ["all_interfaces", "specific_address", "loopback"] as const;
export type Binding = (typeof BINDINGS)[number];

export const DOCKER_PUBLISHED = ["yes", "no", "unknown"] as const;
export type DockerPublished = (typeof DOCKER_PUBLISHED)[number];

export type ListeningPortRow = {
  hostId: string;
  hostname: string;
  label: string | null;
  transport: "tcp" | "udp";
  port: number;
  localAddr: string;
  binding: Binding;
  // The process that owns the socket; null when the agent couldn't read it,
  // and for a published port without a listener.
  processName: string | null;
  // When the listener, or for a published port the container, was first seen.
  firstSeenAt: string;
  // Whether a listening socket was reported for it. False for a port that is
  // only known from a container's published ports.
  listenerSeen: boolean;
  // The container publishing it, when a running container's ports say so.
  container: { id: string; name: string; containerPort: number | null } | null;
  // The Swarm service publishing it through the ingress network, for a port
  // that dockerd listens on.
  swarmService: { id: string; name: string; stack: string | null } | null;
  // Whether Docker publishes it: unknown when the host's Docker data can't
  // say, or when the port can be one of Swarm's or dockerd's own.
  published: DockerPublished;
};

// The same classification as getHostListeners: only 0.0.0.0 and :: are
// "all interfaces".
const bindingSql = (addr: string) => `CASE
  WHEN ${addr} IN ('0.0.0.0', '::') THEN 'all_interfaces'
  WHEN ${addr} LIKE '127.%' OR ${addr} = '::1' OR ${addr} LIKE '::ffff:127.%' THEN 'loopback'
  ELSE 'specific_address' END`;

const BINDING_RANK = `CASE binding
  WHEN 'all_interfaces' THEN 0 WHEN 'specific_address' THEN 1 ELSE 2 END`;

export type ListeningPortsQuery = {
  // Only this host, archived or not; otherwise every active host.
  hostId: string | null;
  port: number | null;
  binding: Binding | null;
  // Hosts whose Docker data is missing, cut or out of date, so a port that no
  // container names can still be Docker's.
  dockerGapHostIds: string[];
  limit: number;
  offset: number;
};

export async function getListeningPorts(workspaceId: string, q: ListeningPortsQuery) {
  const { rows } = await pool.query<{
    host_id: string;
    hostname: string;
    label: string | null;
    transport: "tcp" | "udp";
    port: number;
    local_addr: string;
    binding: Binding;
    process_name: string | null;
    first_seen_at: Date;
    listener_seen: boolean;
    container_id: string | null;
    container_name: string | null;
    container_port: number | null;
    service_id: string | null;
    service_name: string | null;
    service_stack: string | null;
    published: DockerPublished;
    total: string;
    published_yes: string;
    published_no: string;
    published_unknown: string;
  }>(
    `WITH h AS (
       SELECT id, hostname, label FROM hosts
       WHERE workspace_id = $1
         AND CASE WHEN $2::uuid IS NULL THEN archived_at IS NULL ELSE id = $2 END
     ),
     l AS (
       SELECT h.id AS host_id, l.row_key, l.transport, l.port, l.local_addr, l.process_name,
              l.first_seen_at, ${bindingSql("l.local_addr")} AS binding
       FROM h JOIN host_listeners l ON l.host_id = h.id AND l.removed_at IS NULL
     ),
     -- Ports of running and paused containers (a paused one keeps its ports),
     -- once per container, protocol, port and address. A port published on
     -- both wildcards is one, on 0.0.0.0; on :: alone it stays ::.
     p0 AS (
       SELECT host_id, container_id, container_name, transport, port, addr, binding,
              min(container_port) AS container_port, min(first_seen_at) AS first_seen_at
       FROM (
         SELECT h.id AS host_id, c.container_id, c.name AS container_name,
                lower(e->>'proto') AS transport, (e->>'host_port')::int AS port,
                host_ip AS addr,
                ${bindingSql("host_ip")} AS binding,
                (e->>'container_port')::int AS container_port, c.first_seen_at
         FROM h
         JOIN host_containers c ON c.host_id = h.id AND c.removed_at IS NULL
           AND c.state IN ('running', 'paused')
         CROSS JOIN LATERAL jsonb_array_elements(
           CASE WHEN jsonb_typeof(c.ports) = 'array' THEN c.ports ELSE '[]'::jsonb END
         ) e
         CROSS JOIN LATERAL (SELECT coalesce(nullif(e->>'host_ip', ''), '0.0.0.0') AS host_ip) ip
         WHERE e->>'host_port' IS NOT NULL AND lower(e->>'proto') IN ('tcp', 'udp')
       ) x
       GROUP BY host_id, container_id, container_name, transport, port, addr, binding
     ),
     p AS (
       SELECT * FROM p0 a
       WHERE NOT (a.addr = '::' AND EXISTS (
         SELECT 1 FROM p0 b
         WHERE b.host_id = a.host_id AND b.container_id = a.container_id
           AND b.transport = a.transport AND b.port = a.port AND b.addr = '0.0.0.0'))
     ),
     -- A docker-proxy listener, or one whose process the agent couldn't
     -- read, is the proxy of a published port with the same address.
     absorbed AS (
       SELECT l.host_id, l.row_key FROM l
       WHERE (l.process_name IS NULL OR l.process_name = 'docker-proxy')
         AND EXISTS (
           SELECT 1 FROM p
           WHERE p.host_id = l.host_id AND p.transport = l.transport AND p.port = l.port
             AND p.binding = l.binding
             AND (l.binding <> 'specific_address' OR p.addr = l.local_addr)
         )
     ),
     unknown AS (
       SELECT h.id AS host_id FROM h
       WHERE EXISTS (
         SELECT 1 FROM host_containers c
         WHERE c.host_id = h.id AND c.removed_at IS NULL
           AND c.state IN ('running', 'paused') AND c.ports IS NULL
       )
     ),
     -- The Swarms a host is in: the cluster it reports as a manager, and the
     -- clusters of the services its tasks belong to (a worker never knows
     -- its cluster id).
     hc AS (
       SELECT hd.host_id, hd.swarm_cluster_id AS cluster_id
       FROM host_docker hd JOIN h ON h.id = hd.host_id
       WHERE hd.swarm_cluster_id IS NOT NULL
       UNION
       SELECT c.host_id, ss.cluster_id
       FROM h
       JOIN host_containers c ON c.host_id = h.id AND c.removed_at IS NULL
         AND c.swarm_service_id IS NOT NULL
       JOIN swarm_services ss ON ss.service_id = c.swarm_service_id AND ss.workspace_id = $1
         AND ss.removed_at IS NULL
     ),
     r AS (
       SELECT l.host_id, 'L:' || l.row_key AS uid, l.transport, l.port, l.local_addr, l.binding,
              l.process_name, l.first_seen_at, true AS listener_seen,
              NULL::text AS container_id, NULL::text AS container_name, NULL::int AS container_port,
              sv.service_id, sv.name AS service_name, sv.swarm_stack AS service_stack,
              coalesce(l.process_name = 'docker-proxy', false) AS docker_proxy,
              coalesce(l.process_name = 'dockerd', false) AS dockerd,
              -- In a Swarm: an active or locked member (NULL outside one), or running
              -- a task, whether or not its service or cluster is known.
              (EXISTS (SELECT 1 FROM hc WHERE hc.host_id = l.host_id)
               OR EXISTS (SELECT 1 FROM host_docker d
                          WHERE d.host_id = l.host_id AND d.swarm_state IN ('active', 'locked'))
               OR EXISTS (SELECT 1 FROM host_containers c
                          WHERE c.host_id = l.host_id AND c.removed_at IS NULL
                            AND c.swarm_service_id IS NOT NULL)) AS swarm_node
       FROM l
       -- Only a service of a cluster the host is in, and only when exactly
       -- one is (the same port in two of its clusters names none).
       LEFT JOIN LATERAL (
         SELECT min(m.service_id) AS service_id, min(m.name) AS name, min(m.swarm_stack) AS swarm_stack
         FROM (
           SELECT DISTINCT ss.service_id, ss.name, ss.swarm_stack
           FROM swarm_services ss
           CROSS JOIN LATERAL jsonb_array_elements(ss.ports) sp
           WHERE (l.process_name = 'dockerd' OR l.process_name IS NULL)
             AND ss.workspace_id = $1 AND ss.removed_at IS NULL
             AND ss.cluster_id IN (SELECT hc.cluster_id FROM hc WHERE hc.host_id = l.host_id)
             AND sp->>'published' = l.port::text AND lower(sp->>'proto') = l.transport
             AND coalesce(sp->>'publish_mode', 'ingress') = 'ingress'
         ) m
         HAVING count(*) = 1
       ) sv ON true
       WHERE NOT EXISTS (
         SELECT 1 FROM absorbed a WHERE a.host_id = l.host_id AND a.row_key = l.row_key
       )
       UNION ALL
       SELECT p.host_id,
              'P:' || p.container_id || ':' || p.transport || ':' || p.port || ':' || p.addr,
              p.transport, p.port, p.addr, p.binding, s.process_name,
              coalesce(s.first_seen_at, p.first_seen_at), s.seen,
              p.container_id, p.container_name, p.container_port,
              NULL, NULL, NULL, false, false, false
       FROM p
       CROSS JOIN LATERAL (
         SELECT min(l.process_name) AS process_name, min(l.first_seen_at) AS first_seen_at,
                count(*) > 0 AS seen
         FROM l JOIN absorbed a ON a.host_id = l.host_id AND a.row_key = l.row_key
         WHERE l.host_id = p.host_id AND l.transport = p.transport AND l.port = p.port
           AND l.binding = p.binding
           AND (l.binding <> 'specific_address' OR l.local_addr = p.addr)
       ) s
     ),
     f AS (
       SELECT r.*, h.hostname, h.label,
              CASE
                WHEN r.container_id IS NOT NULL OR r.service_id IS NOT NULL OR r.docker_proxy THEN 'yes'
                -- dockerd owns Swarm's ingress ports and its own (2377,
                -- 7946...), which look alike.
                WHEN r.dockerd THEN 'unknown'
                -- A Swarm node's port nobody could name can be an ingress port.
                WHEN r.swarm_node AND r.process_name IS NULL THEN 'unknown'
                -- A running container without port data (never inspected), or a
                -- gap in the host's Docker data.
                WHEN u.host_id IS NOT NULL OR r.host_id = ANY ($7::uuid[]) THEN 'unknown'
                ELSE 'no' END AS published
       FROM r
       JOIN h ON h.id = r.host_id
       LEFT JOIN unknown u ON u.host_id = r.host_id
       WHERE ($3::int IS NULL OR r.port = $3) AND ($4::text IS NULL OR r.binding = $4)
     )
     SELECT f.*, count(*) OVER () AS total,
            count(*) FILTER (WHERE published = 'yes') OVER () AS published_yes,
            count(*) FILTER (WHERE published = 'no') OVER () AS published_no,
            count(*) FILTER (WHERE published = 'unknown') OVER () AS published_unknown
     FROM f
     ORDER BY ${BINDING_RANK}, port, transport, local_addr,
              lower(coalesce(label, hostname)), host_id, uid
     LIMIT $5 OFFSET $6`,
    [workspaceId, q.hostId, q.port, q.binding, q.limit, q.offset, q.dockerGapHostIds],
  );

  return {
    rows: rows.map((r): ListeningPortRow => ({
      hostId: r.host_id,
      hostname: r.hostname,
      label: r.label,
      transport: r.transport,
      port: r.port,
      localAddr: r.local_addr,
      binding: r.binding,
      processName: r.process_name,
      firstSeenAt: r.first_seen_at.toISOString(),
      listenerSeen: r.listener_seen,
      container: r.container_id
        ? { id: r.container_id, name: r.container_name ?? "", containerPort: r.container_port }
        : null,
      swarmService: r.service_id
        ? { id: r.service_id, name: r.service_name ?? "", stack: r.service_stack }
        : null,
      published: r.published,
    })),
    // Of every match, on all pages.
    total: Number(rows.at(0)?.total ?? 0),
    byPublished: {
      yes: Number(rows.at(0)?.published_yes ?? 0),
      no: Number(rows.at(0)?.published_no ?? 0),
      unknown: Number(rows.at(0)?.published_unknown ?? 0),
    },
  };
}
