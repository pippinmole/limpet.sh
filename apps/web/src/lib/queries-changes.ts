import {
  CHANGE_KINDS,
  containerChanges,
  factChanges,
  newestFirst,
  TRANSPORTS,
  type Change,
  type ChangeKind,
  type ContainerConfig,
  type FactConfigs,
  type FactKind,
  type Owner,
  type Span,
  type Transport,
} from "./changes";
import { pool } from "./db";
import { freshFor } from "./queries-data-status";
import { utcKey } from "./queries-inventory";

// What changed on a workspace's hosts and Swarms in a window, newest first (the
// MCP tool list_changes). One query per kind for the whole workspace, scoped by
// hosts.workspace_id or swarm_clusters.workspace_id, never per host. See
// changes.ts for what one change is.
//
// Paged by (time, key), not by offset: an upgrade gives hundreds of changes
// the same time. Everything is grouped over the whole window before a page
// is cut, so one change is never split over two pages.

export type ChangeWindow = { from: string; to: string };

export type ChangesQuery = {
  // Only this host, archived or not, and the Swarm it is in; otherwise every
  // active host and Swarm.
  hostId: string | null;
  kinds: readonly ChangeKind[];
  window: ChangeWindow;
  // The last change of the previous page.
  after: { at: string; key: string } | null;
  limit: number;
};

export const DEFAULT_WINDOW_DAYS = 7;

// The tool refuses a longer window: each page reads all of it.
export const MAX_WINDOW_DAYS = 31;

// The window in full, in the database's time, which is what ranges are
// clamped to: until defaults to now, since to a week before it.
export async function getChangeWindow(
  since: string | null,
  until: string | null,
): Promise<ChangeWindow> {
  const { rows } = await pool.query<ChangeWindow>(
    `SELECT ${utcKey(`coalesce($1::timestamptz, until - interval '${DEFAULT_WINDOW_DAYS} days')`)} AS "from",
            ${utcKey("until")} AS "to"
     FROM (SELECT coalesce($2::timestamptz, now()) AS until) w`,
    [since, until],
  );

  return rows[0];
}

// $1 workspace, $2 host, $3 and $4 the window.
const HOSTS = `h AS (
  SELECT id, hostname, label FROM hosts
  WHERE workspace_id = $1 AND CASE WHEN $2::uuid IS NULL THEN archived_at IS NULL ELSE id = $2 END
)`;

// The Swarms: after HOSTS, with the same parameters. A Swarm service has no host.
// With one asked about, it is the services of the Swarm it is in now, as a
// manager or with containers of it; without, those data_status knows of
// (getSwarmFacts), which leaves out a Swarm that only archived hosts were in.
const SWARMS = `in_swarm AS (
  SELECT hd.swarm_cluster_id AS cluster_id
  FROM h JOIN host_docker hd ON hd.host_id = h.id AND hd.swarm_cluster_id IS NOT NULL
  UNION
  SELECT ss.cluster_id
  FROM h
  JOIN host_containers hc ON hc.host_id = h.id AND hc.removed_at IS NULL
  JOIN swarm_services ss ON ss.workspace_id = $1 AND ss.service_id = hc.swarm_service_id
                        AND ss.removed_at IS NULL
),
swarms AS (
  SELECT sc.cluster_id, sc.first_seen_at, sc.confirmed_at, sc.confirmed_snapshot_id,
         sc.last_manager_host_id
  FROM swarm_clusters sc
  LEFT JOIN hosts lm ON lm.id = sc.last_manager_host_id AND lm.workspace_id = $1
  WHERE sc.workspace_id = $1
    AND (sc.cluster_id IN (SELECT cluster_id FROM in_swarm)
         OR ($2::uuid IS NULL AND lm.archived_at IS NULL))
)`;

// What is known of the Swarm a host is in. Its manager knows the Swarm's id, but
// workers aren't told it: theirs is only known by the services it runs.
export type HostSwarm =
  | "known"
  // A worker that runs no service limpet.sh knows.
  | "worker_unknown"
  // Docker was never read there, or only while the Swarm was locked.
  | "unknown"
  // As of the last time Docker was read.
  | "none";

export async function getHostSwarm(workspaceId: string, hostId: string): Promise<HostSwarm> {
  const { rows } = await pool.query<{ status: HostSwarm }>(
    `WITH ${HOSTS}, ${SWARMS}
     SELECT CASE WHEN EXISTS (SELECT 1 FROM in_swarm) THEN 'known'
                 WHEN hd.swarm_state IS NOT NULL AND hd.swarm_role = 'worker' THEN 'worker_unknown'
                 WHEN hd.swarm_state IS NOT NULL OR hd.engine_collected_at IS NULL THEN 'unknown'
                 ELSE 'none' END AS status
     FROM h LEFT JOIN host_docker hd ON hd.host_id = h.id`,
    [workspaceId, hostId],
  );

  return rows[0]?.status ?? "unknown";
}

const scope = (ws: string, q: ChangesQuery) => [ws, q.hostId, q.window.from, q.window.to];

// $5 and $6 the position, $7 the rows: a page of the CTE `items`, with the
// total of the whole window. A row always comes back, for the total.
const PAGE = `
  SELECT t.total, p.*, ${utcKey("p.at")} AS at_key
  FROM (SELECT count(*) AS total FROM items) t
  LEFT JOIN LATERAL (
    SELECT i.*, h.hostname, h.label FROM items i JOIN h ON h.id = i.host_id
    WHERE $5::timestamptz IS NULL OR (i.at, i.key COLLATE "C") < ($5::timestamptz, $6::text)
    ORDER BY i.at DESC, i.key COLLATE "C" DESC
    LIMIT $7
  ) p ON true
  ORDER BY p.at DESC, p.key COLLATE "C" DESC`;

const position = (q: ChangesQuery) => [q.after?.at ?? null, q.after?.key ?? null, q.limit + 1];

type Page = { rows: Change[]; total: number };

type SqlRow = {
  total: string;
  host_id: string | null;
  hostname: string;
  label: string | null;
  at_key: string;
  key: string;
  name: string | null;
  count: number | null;
  before: string[];
  after: string[];
};

function changeOf(r: SqlRow & { host_id: string }, kind: ChangeKind): Change {
  return {
    at: r.at_key,
    firstAt: r.at_key,
    key: r.key,
    times: 1,
    kind,
    change:
      r.count !== null
        ? "first_inventory"
        : !r.before.length
          ? "added"
          : r.after.length
            ? "changed"
            : "removed",
    hostId: r.host_id,
    hostname: r.hostname,
    label: r.label,
    clusterId: null,
    name: r.name,
    transport: null,
    count: r.count,
    ecosystem: null,
    architectures: null,
    group: null,
    running: null,
    differences: [],
    unknown: [],
    ports: null,
  };
}

const onHost = <R extends SqlRow>(rows: R[]) =>
  rows.filter((r): r is R & { host_id: string } => r.host_id !== null);

// A package by name: the versions that went and the ones that came in the
// same push. A version that went and came back in it, such as the same one
// listed for another OS release, is no change. The first list of an ecosystem
// on a host is one item.
async function getPackageChanges(ws: string, q: ChangesQuery): Promise<Page> {
  type Row = SqlRow & {
    ecosystem: string;
    arch_before: string[];
    arch_after: string[];
  };
  const { rows } = await pool.query<Row>(
    `WITH ${HOSTS},
     ev AS (
       SELECT hs.host_id, hs.first_seen_at AS at, hs.software_id, 1 AS d
       FROM h JOIN host_software hs ON hs.host_id = h.id
       WHERE hs.first_seen_at BETWEEN $3::timestamptz AND $4::timestamptz
       UNION ALL
       SELECT hs.host_id, hs.removed_at, hs.software_id, -1
       FROM h JOIN host_software hs ON hs.host_id = h.id
       WHERE hs.removed_at BETWEEN $3::timestamptz AND $4::timestamptz
     ),
     versions AS MATERIALIZED (
       SELECT ev.host_id, ev.at, sv.ecosystem, sv.name, sv.version, sv.arch, sum(ev.d) AS d
       FROM ev JOIN software_versions sv ON sv.id = ev.software_id
       GROUP BY 1, 2, 3, 4, 5, 6
     ),
     firsts AS MATERIALIZED (
       SELECT o.host_id, o.ecosystem, o.at
       FROM (SELECT host_id, ecosystem, min(at) AS at FROM versions WHERE d > 0 GROUP BY 1, 2) o
       -- One row looked up per host: as NOT EXISTS it reads every package's history.
       WHERE (SELECT true FROM host_software hs JOIN software_versions sv ON sv.id = hs.software_id
              WHERE hs.host_id = o.host_id AND hs.first_seen_at < o.at AND sv.ecosystem = o.ecosystem
              LIMIT 1) IS NULL
     ),
     items AS (
       SELECT v.host_id, v.at, v.ecosystem,
              CASE WHEN f.at IS NULL THEN v.name END AS name,
              CASE WHEN f.at IS NULL THEN NULL ELSE count(*)::int END AS count,
              md5(concat_ws(E'\\x1f', 'packages', v.host_id, v.ecosystem, coalesce('n' || CASE WHEN f.at IS NULL THEN v.name END, 'first'))) AS key,
              CASE WHEN f.at IS NULL THEN array_agg(DISTINCT v.version) FILTER (WHERE v.d < 0) END AS before,
              CASE WHEN f.at IS NULL THEN array_agg(DISTINCT v.version) FILTER (WHERE v.d > 0) END AS after,
              CASE WHEN f.at IS NULL THEN array_agg(DISTINCT v.arch) FILTER (WHERE v.d < 0 AND v.arch <> '') END AS arch_before,
              CASE WHEN f.at IS NULL THEN array_agg(DISTINCT v.arch) FILTER (WHERE v.d > 0 AND v.arch <> '') END AS arch_after
       FROM versions v LEFT JOIN firsts f USING (host_id, ecosystem, at)
       WHERE v.d <> 0
       GROUP BY v.host_id, v.at, v.ecosystem, f.at, CASE WHEN f.at IS NULL THEN v.name END
     )${PAGE}`,
    [...scope(ws, q), ...position(q)],
  );

  return {
    total: Number(rows[0].total),
    rows: onHost(rows).map((r) => {
      const [before, after] = [r.before ?? [], r.after ?? []];
      const [archBefore, archAfter] = [r.arch_before ?? [], r.arch_after ?? []];
      const same = (a: string[], b: string[]) => a.join("\n") === b.join("\n");
      const change = changeOf({ ...r, before, after }, "packages");

      return {
        ...change,
        ecosystem: r.ecosystem,
        architectures:
          r.count === null ? [...new Set([...archBefore, ...archAfter])].toSorted() : null,
        differences: [
          ...(same(before, after) ? [] : [{ field: "version" as const, before, after }]),
          ...(change.change !== "changed" || same(archBefore, archAfter)
            ? []
            : [{ field: "architecture" as const, before: archBefore, after: archAfter }]),
        ],
      };
    }),
  };
}

// Each kind's collector, and where ingest keeps that it ever succeeded: ports
// have two, as TCP and UDP are read apart.
type Source = Exclude<ChangeKind, "ports"> | "ports_tcp" | "ports_udp";

const factState = (kind: string) =>
  `SELECT 1 FROM host_fact_state st WHERE st.host_id = o.host_id AND st.kind = '${kind}'`;

const COLLECTED: Record<
  Source,
  {
    kind: ChangeKind;
    transport?: Transport;
    collector: string;
    stored: string;
    // Ingest takes it from an agent too old to report its collectors.
    legacy?: true;
  }
> = {
  packages: {
    kind: "packages",
    collector: "deb_packages",
    stored:
      "SELECT 1 FROM host_inventory_state st WHERE st.host_id = o.host_id AND st.ecosystem = 'deb'",
    legacy: true,
  },
  containers: {
    kind: "containers",
    collector: "docker_containers",
    stored: factState("containers:docker"),
  },
  images: { kind: "images", collector: "docker_images", stored: factState("images:docker") },
  services: {
    kind: "services",
    collector: "systemd_services",
    stored: factState("services:systemd"),
  },
  ports_tcp: {
    kind: "ports",
    transport: "tcp",
    collector: "tcp_listeners",
    stored: factState("listeners:tcp"),
    legacy: true,
  },
  ports_udp: {
    kind: "ports",
    transport: "udp",
    collector: "udp_listeners",
    stored: factState("listeners:udp"),
  },
  users: { kind: "users", collector: "local_users", stored: factState("users:local") },
  // A Swarm is known by the list a manager sent.
  swarm_services: { kind: "swarm_services", collector: "swarm_services", stored: "SELECT 1" },
};

const SOURCES = Object.keys(COLLECTED) as Source[];

const collected = (source: Source) =>
  `(${COLLECTED[source].legacy ? "s.collector_status IS NULL OR " : ""}` +
  `coalesce(s.collector_status -> '${COLLECTED[source].collector}' ->> 'status' = 'ok', false))`;

// Whether a host's list of a kind, first not empty at `o.at`, is the first
// one it ever sent: no older row, and no older snapshot with an empty list.
const firstList = (table: string, source: Source) => `
  NOT EXISTS (SELECT 1 FROM ${table} e WHERE e.host_id = o.host_id AND e.first_seen_at < o.at
              ${COLLECTED[source].transport ? `AND e.transport = '${COLLECTED[source].transport}'` : ""})
  AND NOT EXISTS (
    SELECT 1 FROM snapshots s
    WHERE s.host_id = o.host_id AND s.collected_at < o.at AND ${collected(source)})`;

// An image by tag: the image ids the tag pointed at before and after. One
// without a tag goes by its id, and only counts when it came to or left the
// host: losing the last tag to a newer image isn't an image of its own.
async function getImageChanges(ws: string, q: ChangesQuery): Promise<Page> {
  const { rows } = await pool.query<SqlRow>(
    `WITH ${HOSTS},
     ranges AS MATERIALIZED (
       SELECT hi.host_id, hi.image_id, hi.repo_tags, hi.repo_digests, hi.first_seen_at, hi.removed_at
       FROM h JOIN host_images hi ON hi.host_id = h.id
       WHERE hi.first_seen_at BETWEEN $3::timestamptz AND $4::timestamptz
          OR hi.removed_at BETWEEN $3::timestamptz AND $4::timestamptz
     ),
     ev AS (
       SELECT host_id, image_id, repo_tags, repo_digests, first_seen_at AS at, 1 AS d
       FROM ranges WHERE first_seen_at BETWEEN $3::timestamptz AND $4::timestamptz
       UNION ALL
       SELECT host_id, image_id, repo_tags, repo_digests, removed_at, -1
       FROM ranges WHERE removed_at BETWEEN $3::timestamptz AND $4::timestamptz
     ),
     firsts AS MATERIALIZED (
       SELECT o.host_id, o.at, o.n
       FROM (SELECT DISTINCT ON (host_id) host_id, at, count(*)::int AS n
             FROM ev WHERE d > 0 GROUP BY host_id, at ORDER BY host_id, at) o
       WHERE ${firstList("host_images", "images")}
     ),
     -- d counts the image itself, so it is 0 where only its tags changed.
     images AS (
       SELECT *, sum(d) OVER (PARTITION BY host_id, at, image_id) AS stays FROM ev
     ),
     named AS (
       SELECT i.host_id, i.at, i.image_id, i.d, t.tag, true AS tagged
       FROM images i
       CROSS JOIN LATERAL (SELECT DISTINCT tag FROM unnest(i.repo_tags) tag
                           WHERE tag NOT LIKE '%<none>%') t
       UNION ALL
       SELECT i.host_id, i.at, i.image_id, i.d,
              (SELECT min(x) FROM unnest(i.repo_digests) x WHERE x NOT LIKE '%<none>%'), false
       FROM images i
       WHERE i.stays <> 0
         AND NOT EXISTS (SELECT 1 FROM unnest(i.repo_tags) tag WHERE tag NOT LIKE '%<none>%')
     ),
     moved AS (
       SELECT host_id, at, tagged, CASE WHEN tagged THEN tag ELSE image_id END AS ref,
              image_id, max(tag) AS name, sum(d) AS d
       FROM named GROUP BY 1, 2, 3, 4, 5 HAVING sum(d) <> 0
     ),
     items AS (
       SELECT m.host_id, m.at, max(m.name) AS name, NULL::int AS count,
              md5(concat_ws(E'\\x1f', 'images', m.host_id, m.tagged, m.ref)) AS key,
              coalesce(array_agg(m.image_id ORDER BY m.image_id) FILTER (WHERE m.d < 0), '{}') AS before,
              coalesce(array_agg(m.image_id ORDER BY m.image_id) FILTER (WHERE m.d > 0), '{}') AS after
       FROM moved m
       WHERE NOT EXISTS (SELECT 1 FROM firsts f WHERE f.host_id = m.host_id AND f.at = m.at)
       GROUP BY m.host_id, m.at, m.tagged, m.ref
       UNION ALL
       SELECT host_id, at, NULL, n, md5(concat_ws(E'\\x1f', 'images', host_id, 'first')), '{}', '{}'
       FROM firsts
     )${PAGE}`,
    [...scope(ws, q), ...position(q)],
  );

  return {
    total: Number(rows[0].total),
    rows: onHost(rows).map((r) => ({
      ...changeOf(r, "images"),
      differences:
        r.count === null ? [{ field: "image_id" as const, before: r.before, after: r.after }] : [],
    })),
  };
}

// How the ranges of a kind are read, as SQL over a row `r` of its table. `config`
// has what changes.ts compares.
type Ranges<Config> = {
  table: string;
  sources: Source[];
  id: string;
  name: string;
  columns?: string;
  config: Record<keyof Config, string>;
  // Every range that touches the window, for what several rows make up
  // together. Otherwise only those that start or end in it, as one that does
  // neither changed nothing.
  whole?: true;
};

type SpanRow = {
  host_id: string | null;
  hostname: string | null;
  label: string | null;
  cluster_id: string | null;
  id: string;
  name: string;
  transport: Transport | null;
  from_at: string;
  to_at: string | null;
  baseline: boolean;
  config_key: string;
};

const IN_WINDOW = "BETWEEN $3::timestamptz AND $4::timestamptz";

// The ranges, with the settings only on the first row that has them: something
// that restarts all day has thousands of ranges with the same ones.
async function getRanges<Config, Extra = unknown>(
  ws: string,
  q: ChangesQuery,
  { table, sources, id, name, columns, config, whole }: Ranges<Config>,
): Promise<(Span & { config: Config; row: Extra })[]> {
  const swarm = table === "swarm_services";
  const ports = table === "host_listeners";
  const settings = Object.entries<string>(config);
  const { rows } = await pool.query<SpanRow & Extra & { config: Config | null }>(
    `WITH ${HOSTS}, ${swarm ? `${SWARMS},` : ""}
     ranges AS MATERIALIZED (
       SELECT r.*, ${
         swarm
           ? "NULL::uuid AS host_id, NULL::text AS hostname, NULL::text AS label"
           : "h.hostname, h.label, NULL::text AS cluster_id"
       }, ${ports ? "" : "NULL::text AS transport,"}
              md5(ROW(${settings.map(([, sql]) => sql).join(", ")})::text) AS config_key
       FROM ${
         swarm
           ? "swarms JOIN swarm_services r ON r.workspace_id = $1 AND r.cluster_id = swarms.cluster_id"
           : `h JOIN ${table} r ON r.host_id = h.id`
       }
       WHERE ${
         whole
           ? "r.first_seen_at <= $4::timestamptz AND (r.removed_at IS NULL OR r.removed_at >= $3::timestamptz)"
           : `(r.first_seen_at ${IN_WINDOW} OR r.removed_at ${IN_WINDOW})`
       }
     ),
     firsts AS MATERIALIZED (${
       swarm
         ? // A Swarm gets the time of the first list that came of it.
           "SELECT cluster_id AS owner, NULL::text AS transport, first_seen_at AS at FROM swarms WHERE first_seen_at >= $3::timestamptz"
         : sources
             .map(
               (source) => `
       SELECT o.host_id::text AS owner, '${COLLECTED[source].transport ?? ""}' AS transport, o.at
       FROM (SELECT host_id, min(first_seen_at) AS at FROM ranges
             ${COLLECTED[source].transport ? `WHERE transport = '${COLLECTED[source].transport}'` : ""}
             GROUP BY 1) o
       WHERE o.at >= $3::timestamptz AND ${firstList(table, source)}`,
             )
             .join(" UNION ALL ")
     })
     SELECT r.host_id, r.hostname, r.label, r.cluster_id, ${id} AS id, ${name} AS name, r.transport,
            ${columns ? `${columns},` : ""}
            ${utcKey("r.first_seen_at")} AS from_at, ${utcKey("r.removed_at")} AS to_at,
            f.at IS NOT NULL AS baseline, r.config_key,
            CASE WHEN row_number() OVER (PARTITION BY r.config_key) = 1 THEN
              jsonb_build_object(${settings.map(([key, sql]) => `'${key}', ${sql}`).join(", ")})
            END AS config
     FROM ranges r
     LEFT JOIN firsts f ON f.owner = coalesce(r.host_id::text, r.cluster_id)
                       AND coalesce(f.transport, '') = coalesce(r.transport, '')
                       AND f.at = r.first_seen_at`,
    scope(ws, q),
  );
  const configs = new Map(rows.flatMap((r) => (r.config ? [[r.config_key, r.config]] : [])));

  return rows.map((r) => ({
    hostId: r.host_id,
    hostname: r.hostname,
    label: r.label,
    clusterId: r.cluster_id,
    id: r.id,
    name: r.name,
    transport: r.transport,
    from: r.from_at,
    to: r.to_at,
    baseline: r.baseline,
    config: configs.get(r.config_key)!,
    row: r,
  }));
}

const CONTAINERS: Ranges<ContainerConfig> = {
  table: "host_containers",
  sources: ["containers"],
  id: "r.container_id",
  name: "r.name",
  columns: `r.compose_project, r.compose_service,
            coalesce(r.swarm_service_name, r.swarm_service_id) AS swarm_service,
            r.state, ${utcKey("r.started_at")} AS started_at`,
  config: {
    image: "r.image",
    imageId: "r.image_id",
    ports: "r.ports",
    networks: "r.networks",
    networkMode: "r.network_mode",
    restartPolicy: "r.restart_policy",
    privileged: "r.privileged",
    mounts: "r.mounts",
  },
  whole: true,
};

const FACTS: { [K in FactKind]: Ranges<FactConfigs[K]> } = {
  services: {
    table: "host_services",
    sources: ["services"],
    id: "r.row_key",
    name: "r.name",
    config: {
      state: "r.state",
      startMode: "r.start_mode",
      runAs: "r.run_as",
      dynamicUser: "coalesce(r.attrs->>'dynamic_user' = 'true', false)",
      unreadable: "r.attrs ? 'unreadable'",
      binaryPath: "r.binary_path",
      activatedBy: "r.attrs->>'activated_by'",
      description: "r.display_name",
    },
  },
  ports: {
    table: "host_listeners",
    sources: ["ports_tcp", "ports_udp"],
    id: "r.row_key",
    name: `CASE WHEN r.local_addr LIKE '%:%' THEN '[' || r.local_addr || ']' ELSE r.local_addr END
           || ':' || r.port`,
    config: { process: "r.process_name" },
  },
  users: {
    table: "host_users",
    sources: ["users"],
    id: "r.row_key",
    name: "r.name",
    config: {
      uid: "r.uid",
      gid: "r.gid",
      home: "r.home",
      shell: "r.shell",
      groups: "r.groups",
      loginShell: "r.login_shell",
      admin: "r.admin",
    },
  },
  // Not its labels, which can hold secrets, nor its task counts, of which
  // only the current ones are kept.
  swarm_services: {
    table: "swarm_services",
    sources: ["swarm_services"],
    id: "r.service_id",
    name: "r.name",
    config: {
      image: "r.image",
      mode: "r.mode",
      replicas: "r.replicas",
      stack: "r.swarm_stack",
      ports: "r.ports",
    },
    whole: true,
  },
};

// A page of changes that were folded in full here.
function pageOf(changes: Change[], { after, limit }: ChangesQuery): Page {
  const all = changes.toSorted(newestFirst);

  return {
    total: all.length,
    rows: (after ? all.filter((c) => newestFirst(after, c) < 0) : all).slice(0, limit + 1),
  };
}

async function getContainerChanges(ws: string, q: ChangesQuery): Promise<Page> {
  const ranges = await getRanges<
    ContainerConfig,
    {
      compose_project: string | null;
      compose_service: string | null;
      swarm_service: string | null;
      state: string | null;
      started_at: string | null;
    }
  >(ws, q, CONTAINERS);

  return pageOf(
    containerChanges(
      ranges.map(({ row, ...span }) => ({
        ...span,
        composeProject: row.compose_project,
        composeService: row.compose_service,
        swarmService: row.swarm_service,
        state: row.state,
        startedAt: row.started_at,
      })),
      q.window.from,
      q.window.to,
    ),
    q,
  );
}

const factsOf =
  <K extends FactKind>(kind: K) =>
  async (ws: string, q: ChangesQuery): Promise<Page> =>
    pageOf(factChanges(kind, await getRanges(ws, q, FACTS[kind]), q.window.from, q.window.to), q);

const READ: Record<ChangeKind, (ws: string, q: ChangesQuery) => Promise<Page>> = {
  packages: getPackageChanges,
  containers: getContainerChanges,
  images: getImageChanges,
  services: factsOf("services"),
  ports: factsOf("ports"),
  users: factsOf("users"),
  swarm_services: factsOf("swarm_services"),
};

export async function getChanges(
  workspaceId: string,
  q: ChangesQuery,
): Promise<{ rows: Change[]; total: number; more: boolean }> {
  const pages = await Promise.all(q.kinds.map((kind) => READ[kind](workspaceId, q)));
  const rows = pages.flatMap((p) => p.rows).toSorted(newestFirst);

  return {
    rows: rows.slice(0, q.limit),
    total: pages.reduce((n, p) => n + p.total, 0),
    more: rows.length > q.limit,
  };
}

// A stretch that touches the window in which limpet.sh got no list of these
// kinds from a host, or of a Swarm's services from any of its managers.
export type CollectionGap = Owner & {
  kinds: ChangeKind[];
  // Which ports it is about; null when none.
  transports: Transport[] | null;
  // The last list before it, which can be older than the window; null when
  // there was none yet.
  from: string | null;
  // The next list; null when none came up to the end of the window.
  to: string | null;
};

// When a list counts as collected: ingest gives the ranges the host's time,
// but never one after its own, so that of a host whose clock is ahead is when
// the push arrived.
const COLLECTED_AT = "least(s.collected_at, s.received_at)";

const lastsFor = freshFor("a.push_interval_seconds");

// Whose lists the gaps are of (`o`), and the hosts that send them (`p`). A host
// sends its own. A Swarm's services come from its managers, one at a time is
// enough, and the other hosts in it never send any: the managers it has now and
// the last one that reported, also archived ones, for the lists since the Swarm
// is known. A manager that has left for another Swarm sends that one's lists, which
// don't say whose they are. Each one that was this Swarm's moved its confirmed_at,
// so none after that counts. Where the host's clock is ahead, confirmed_at is a
// moment before received_at: the last one goes by its id.
const REPORTERS = {
  hosts: `${HOSTS},
  o AS (
    SELECT id::text AS owner, id AS host_id, hostname, label, NULL::text AS cluster_id,
           NULL::timestamptz AS confirmed_at
    FROM h
  ),
  p AS (
    SELECT owner, host_id, '-infinity'::timestamptz AS since, 'infinity'::timestamptz AS until,
           NULL::uuid AS last_id
    FROM o
  )`,
  swarms: `${HOSTS}, ${SWARMS},
  o AS (
    SELECT cluster_id AS owner, NULL::uuid AS host_id, NULL::text AS hostname, NULL::text AS label,
           cluster_id, CASE WHEN isfinite(confirmed_at) THEN confirmed_at END AS confirmed_at
    FROM swarms
  ),
  p AS (
    SELECT s.cluster_id AS owner, m.id AS host_id, s.first_seen_at AS since,
           s.confirmed_at AS until, s.confirmed_snapshot_id AS last_id
    FROM swarms s
    JOIN hosts m ON m.workspace_id = $1
     AND (m.id = s.last_manager_host_id
          OR EXISTS (SELECT 1 FROM host_docker hd
                     WHERE hd.host_id = m.id AND hd.swarm_cluster_id = s.cluster_id))
  )`,
};

const COUNTS = `${COLLECTED_AT} >= p.since AND (${COLLECTED_AT} <= p.until OR s.id = p.last_id)`;

// An owner's newest successful list up to a time. By either time, as both have
// an index: the later of the two is right, also for a host whose clock is
// ahead or behind.
const newestList = (source: Source, owner: string, until: string) => `
  SELECT newest.* FROM p CROSS JOIN LATERAL (${["s.collected_at", "s.received_at"]
    .map(
      (time) => `
    (SELECT ${COLLECTED_AT} AS at, ${lastsFor} AS lasts
     FROM snapshots s LEFT JOIN agents a ON a.id = s.agent_id
     WHERE s.host_id = p.host_id AND ${time} ${until} AND ${collected(source)}
       AND ${COUNTS}
     ORDER BY ${time} DESC LIMIT 1)`,
    )
    .join(" UNION ALL ")}) newest
  WHERE p.owner = ${owner}
  ORDER BY at DESC LIMIT 1`;

// The gaps of one source: those that end with a list in the window (the first
// one is compared with the last list before the window), and the one that is
// still open at its end.
const gapsOf = (source: Source) => `
  SELECT '${source}' AS source, l.owner, coalesce(l.${source}_before, b.at) AS from_at, l.at AS to_at
  FROM lists l
  LEFT JOIN LATERAL (${newestList(source, "l.owner", "< $3::timestamptz")}) b ON l.${source}_before IS NULL
  WHERE l.${source}
    AND coalesce(l.at - coalesce(l.${source}_before, b.at) > l.lasts, true)
  UNION ALL
  SELECT '${source}', o.owner,
         -- Where the hosts that sent it are gone, with their snapshots.
         coalesce(e.at, CASE WHEN o.confirmed_at <= w.until THEN o.confirmed_at END), NULL
  FROM o CROSS JOIN w
  LEFT JOIN LATERAL (${newestList(source, "o.owner", "<= w.until")}) e ON true
  WHERE EXISTS (${COLLECTED[source].stored})
    AND (e.at IS NULL OR w.until - e.at > e.lasts)`;

// What is still to come isn't a gap.
const UNTIL = "least($4::timestamptz, now())";

type GapScope = Pick<ChangesQuery, "hostId" | "window">;

// The longest part of the window first.
async function getGaps(
  workspaceId: string,
  { hostId, window }: GapScope,
  reporters: string,
  sources: Source[],
): Promise<CollectionGap[]> {
  if (!sources.length) return [];

  const { rows } = await pool.query<
    Omit<CollectionGap, "kinds" | "transports"> & { sources: Source[] }
  >(
    `WITH ${reporters},
     w AS (SELECT ${UNTIL} AS until),
     -- Materialized, so that the sort below is without collector_status.
     -- The second part has the hosts whose clock is ahead. With UNTIL in full
     -- rather than w.until, the planner sees how few those are.
     pushes AS MATERIALIZED (${[
       `s.collected_at BETWEEN $3::timestamptz AND ${UNTIL} AND s.received_at >= $3::timestamptz`,
       `s.collected_at > ${UNTIL} AND s.received_at BETWEEN $3::timestamptz AND ${UNTIL}`,
     ]
       .map(
         (inWindow) => `
       SELECT p.owner, ${COLLECTED_AT} AS at, ${lastsFor} AS lasts,
              ${sources.map((source) => `${collected(source)} AS ${source}`).join(", ")}
       FROM p JOIN snapshots s ON s.host_id = p.host_id AND ${inWindow} AND ${COUNTS}
       LEFT JOIN agents a ON a.id = s.agent_id`,
       )
       .join(" UNION ALL ")}
     ),
     before AS (
       SELECT *, ${sources.map((source) => `max(at) FILTER (WHERE ${source}) OVER earlier AS ${source}_before`).join(", ")}
       FROM pushes
       WINDOW earlier AS (PARTITION BY owner ORDER BY at ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING)
     ),
     -- Where a gap can end, for every source at once.
     lists AS MATERIALIZED (
       SELECT * FROM before
       WHERE ${sources.map((source) => `${source} AND (${source}_before IS NULL OR at - ${source}_before > lasts)`).join(" OR ")}
     ),
     gaps AS (${sources.map(gapsOf).join(" UNION ALL ")})
     SELECT array_agg(g.source) AS sources, o.host_id AS "hostId", o.hostname, o.label,
            o.cluster_id AS "clusterId", ${utcKey("g.from_at")} AS "from", ${utcKey("g.to_at")} AS "to"
     FROM gaps g JOIN o ON o.owner = g.owner CROSS JOIN w
     GROUP BY o.owner, o.host_id, o.hostname, o.label, o.cluster_id, g.from_at, g.to_at, w.until
     ORDER BY coalesce(g.to_at, w.until) - greatest(g.from_at, $3::timestamptz) DESC,
              o.hostname, o.owner, g.from_at`,
    [workspaceId, hostId, window.from, window.to],
  );

  return rows.map(({ sources: missing, ...gap }) => {
    const of = missing.map((source) => COLLECTED[source]);
    const transports = TRANSPORTS.filter((t) => of.some((c) => c.transport === t));

    return {
      ...gap,
      kinds: CHANGE_KINDS.filter((kind) => of.some((c) => c.kind === kind)),
      transports: transports.length ? transports : null,
    };
  });
}

// Where hosts sent no list for longer than data_status counts one as current
// (three push intervals, by the interval the agent has now), from the
// snapshots of the window: data_status is about now, and a host that was
// silent in the window can be fine again. A host that never sent a kind isn't
// here, because data_status has that whatever the window. The longest part of
// the window first.
export async function getCollectionGaps(
  workspaceId: string,
  { kinds, ...q }: Pick<ChangesQuery, "hostId" | "kinds" | "window">,
): Promise<CollectionGap[]> {
  const sources = SOURCES.filter((source) => kinds.includes(COLLECTED[source].kind));
  const isSwarm = (source: Source) => source === "swarm_services";
  const [hosts, swarms] = await Promise.all([
    getGaps(
      workspaceId,
      q,
      REPORTERS.hosts,
      sources.filter((source) => !isSwarm(source)),
    ),
    getGaps(workspaceId, q, REPORTERS.swarms, sources.filter(isSwarm)),
  ]);

  if (!hosts.length || !swarms.length) return [...hosts, ...swarms];

  const [from, until] = [Date.parse(q.window.from), Math.min(Date.parse(q.window.to), Date.now())];
  const length = (g: CollectionGap) =>
    (g.to ? Date.parse(g.to) : until) - Math.max(g.from ? Date.parse(g.from) : from, from);

  return [...hosts, ...swarms].toSorted((a, b) => length(b) - length(a));
}
