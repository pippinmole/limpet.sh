import {
  containerChanges,
  newestFirst,
  type Change,
  type ChangeKind,
  type ContainerRange,
} from "./changes";
import { pool } from "./db";
import { freshFor } from "./queries-data-status";
import { utcKey } from "./queries-inventory";

// What changed on a workspace's hosts in a window, newest first (the MCP
// tool list_changes). One query per kind for the whole workspace, scoped by
// hosts.workspace_id, never per host. See changes.ts for what one change is.
//
// Paged by (time, key), not by offset: an upgrade gives hundreds of changes
// the same time. Everything is grouped over the whole window before a page
// is cut, so one change is never split over two pages.

export type ChangeWindow = { from: string; to: string };

export type ChangesQuery = {
  // Only this host, archived or not; otherwise every active host.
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
    name: r.name,
    count: r.count,
    ecosystem: null,
    architectures: null,
    group: null,
    running: null,
    differences: [],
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

// Whether a host's list of a kind, first not empty at `o.at`, is the first
// one it ever sent: no older row, and no older snapshot with an empty list.
const firstList = (table: string, collector: string) => `
  NOT EXISTS (SELECT 1 FROM ${table} e WHERE e.host_id = o.host_id AND e.first_seen_at < o.at)
  AND NOT EXISTS (
    SELECT 1 FROM snapshots s
    WHERE s.host_id = o.host_id AND s.collected_at < o.at
      AND s.collector_status -> '${collector}' ->> 'status' = 'ok')`;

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
       WHERE ${firstList("host_images", "docker_images")}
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

type RangeRow = {
  host_id: string;
  hostname: string;
  label: string | null;
  container_id: string;
  name: string;
  compose_project: string | null;
  compose_service: string | null;
  swarm_service: string | null;
  state: string | null;
  started_at: string | null;
  from_at: string;
  to_at: string | null;
  baseline: boolean;
  config_key: string;
  config: ContainerRange["config"] | null;
};

// Every range of a container that touches the window, with the settings only
// on the first row that has them: one that restarts all day has thousands of
// ranges with the same ones.
async function getContainerRanges(ws: string, q: ChangesQuery): Promise<ContainerRange[]> {
  const { rows } = await pool.query<RangeRow>(
    `WITH ${HOSTS},
     ranges AS MATERIALIZED (
       SELECT h.hostname, h.label, hc.*,
              md5(ROW(hc.image, hc.image_id, hc.ports, hc.networks, hc.network_mode, hc.restart_policy,
                      hc.privileged, hc.mounts)::text) AS config_key
       FROM h JOIN host_containers hc ON hc.host_id = h.id
       WHERE hc.first_seen_at <= $4::timestamptz
         AND (hc.removed_at IS NULL OR hc.removed_at >= $3::timestamptz)
     ),
     firsts AS MATERIALIZED (
       SELECT o.host_id, o.at
       FROM (SELECT host_id, min(first_seen_at) AS at FROM ranges GROUP BY 1) o
       WHERE o.at >= $3::timestamptz AND ${firstList("host_containers", "docker_containers")}
     )
     SELECT r.host_id, r.hostname, r.label, r.container_id, r.name, r.compose_project,
            r.compose_service, coalesce(r.swarm_service_name, r.swarm_service_id) AS swarm_service,
            r.state, ${utcKey("r.started_at")} AS started_at, ${utcKey("r.first_seen_at")} AS from_at,
            ${utcKey("r.removed_at")} AS to_at, f.at IS NOT NULL AS baseline, r.config_key,
            CASE WHEN row_number() OVER (PARTITION BY r.config_key) = 1 THEN
              jsonb_build_object('image', r.image, 'imageId', r.image_id, 'ports', r.ports,
                'networks', r.networks, 'networkMode', r.network_mode,
                'restartPolicy', r.restart_policy, 'privileged', r.privileged, 'mounts', r.mounts)
            END AS config
     FROM ranges r LEFT JOIN firsts f ON f.host_id = r.host_id AND f.at = r.first_seen_at`,
    scope(ws, q),
  );
  const configs = new Map(rows.flatMap((r) => (r.config ? [[r.config_key, r.config]] : [])));

  return rows.map((r) => ({
    hostId: r.host_id,
    hostname: r.hostname,
    label: r.label,
    id: r.container_id,
    name: r.name,
    composeProject: r.compose_project,
    composeService: r.compose_service,
    swarmService: r.swarm_service,
    state: r.state,
    startedAt: r.started_at,
    from: r.from_at,
    to: r.to_at,
    baseline: r.baseline,
    config: configs.get(r.config_key)!,
  }));
}

async function getContainerChanges(ws: string, q: ChangesQuery): Promise<Page> {
  const ranges = await getContainerRanges(ws, q);
  const all = containerChanges(ranges, q.window.from, q.window.to).toSorted(newestFirst);
  const { after } = q;

  return {
    total: all.length,
    rows: (after ? all.filter((c) => newestFirst(after, c) < 0) : all).slice(0, q.limit + 1),
  };
}

const READ: Record<ChangeKind, (ws: string, q: ChangesQuery) => Promise<Page>> = {
  packages: getPackageChanges,
  containers: getContainerChanges,
  images: getImageChanges,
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
// kinds from a host.
export type CollectionGap = {
  kinds: ChangeKind[];
  hostId: string;
  hostname: string;
  label: string | null;
  // The last list before it, which can be older than the window; null when
  // there was none yet.
  from: string | null;
  // The next list; null when none came up to the end of the window.
  to: string | null;
};

// Each kind's collector, and where ingest keeps that it ever succeeded.
const COLLECTED: Record<ChangeKind, { collector: string; stored: string }> = {
  packages: {
    collector: "deb_packages",
    stored:
      "SELECT 1 FROM host_inventory_state st WHERE st.host_id = h.id AND st.ecosystem = 'deb'",
  },
  containers: {
    collector: "docker_containers",
    stored:
      "SELECT 1 FROM host_fact_state st WHERE st.host_id = h.id AND st.kind = 'containers:docker'",
  },
  images: {
    collector: "docker_images",
    stored:
      "SELECT 1 FROM host_fact_state st WHERE st.host_id = h.id AND st.kind = 'images:docker'",
  },
};

// Ingest takes the packages of an agent too old to report its collectors.
const collected = (kind: ChangeKind) =>
  `(${kind === "packages" ? "s.collector_status IS NULL OR " : ""}` +
  `coalesce(s.collector_status -> '${COLLECTED[kind].collector}' ->> 'status' = 'ok', false))`;

// When a list counts as collected: ingest gives the ranges the host's time,
// but never one after its own, so that of a host whose clock is ahead is when
// the push arrived.
const COLLECTED_AT = "least(s.collected_at, s.received_at)";

const lastsFor = freshFor("a.push_interval_seconds");

// A host's newest successful list of a kind up to a time. By either time, as
// both have an index: the later of the two is right, also for a host whose
// clock is ahead or behind.
const newestList = (kind: ChangeKind, until: string) => `
  SELECT * FROM (${["s.collected_at", "s.received_at"]
    .map(
      (time) => `
    (SELECT ${COLLECTED_AT} AS at, ${lastsFor} AS lasts
     FROM snapshots s LEFT JOIN agents a ON a.id = s.agent_id
     WHERE s.host_id = h.id AND ${time} ${until} AND ${collected(kind)}
     ORDER BY ${time} DESC LIMIT 1)`,
    )
    .join(" UNION ALL ")}) newest
  ORDER BY at DESC LIMIT 1`;

// The gaps of one kind: those that end with a list in the window (the first
// one is compared with the last list before the window), and the one that is
// still open at its end.
const gapsOf = (kind: ChangeKind) => `
  SELECT '${kind}' AS kind, l.host_id, coalesce(l.${kind}_before, b.at) AS from_at, l.at AS to_at
  FROM lists l
  JOIN h ON h.id = l.host_id
  LEFT JOIN LATERAL (${newestList(kind, "< $3::timestamptz")}) b ON l.${kind}_before IS NULL
  WHERE l.${kind}
    AND coalesce(l.at - coalesce(l.${kind}_before, b.at) > l.lasts, true)
  UNION ALL
  SELECT '${kind}', h.id, e.at, NULL
  FROM h CROSS JOIN w
  LEFT JOIN LATERAL (${newestList(kind, "<= w.until")}) e ON true
  WHERE EXISTS (${COLLECTED[kind].stored})
    AND (e.at IS NULL OR w.until - e.at > e.lasts)`;

// What is still to come isn't a gap.
const UNTIL = "least($4::timestamptz, now())";

// Where hosts sent no list for longer than data_status counts one as current
// (three push intervals, by the interval the agent has now), from the
// snapshots of the window: data_status is about now, and a host that was
// silent in the window can be fine again. A host that never sent a kind isn't
// here, because data_status has that whatever the window. The longest part of
// the window first.
export async function getCollectionGaps(
  workspaceId: string,
  { hostId, kinds, window }: Pick<ChangesQuery, "hostId" | "kinds" | "window">,
): Promise<CollectionGap[]> {
  const { rows } = await pool.query<CollectionGap>(
    `WITH ${HOSTS},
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
       SELECT s.host_id, ${COLLECTED_AT} AS at, ${lastsFor} AS lasts,
              ${kinds.map((kind) => `${collected(kind)} AS ${kind}`).join(", ")}
       FROM h JOIN snapshots s ON s.host_id = h.id AND ${inWindow}
       LEFT JOIN agents a ON a.id = s.agent_id`,
       )
       .join(" UNION ALL ")}
     ),
     before AS (
       SELECT *, ${kinds.map((kind) => `max(at) FILTER (WHERE ${kind}) OVER earlier AS ${kind}_before`).join(", ")}
       FROM pushes
       WINDOW earlier AS (PARTITION BY host_id ORDER BY at ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING)
     ),
     -- Where a gap can end, for every kind at once.
     lists AS MATERIALIZED (
       SELECT * FROM before
       WHERE ${kinds.map((kind) => `${kind} AND (${kind}_before IS NULL OR at - ${kind}_before > lasts)`).join(" OR ")}
     ),
     gaps AS (${kinds.map(gapsOf).join(" UNION ALL ")})
     SELECT array_agg(g.kind ORDER BY array_position($5::text[], g.kind)) AS kinds,
            h.id AS "hostId", h.hostname, h.label,
            ${utcKey("g.from_at")} AS "from", ${utcKey("g.to_at")} AS "to"
     FROM gaps g JOIN h ON h.id = g.host_id CROSS JOIN w
     GROUP BY h.id, h.hostname, h.label, g.from_at, g.to_at, w.until
     ORDER BY coalesce(g.to_at, w.until) - greatest(g.from_at, $3::timestamptz) DESC,
              h.hostname, h.id, g.from_at`,
    [workspaceId, hostId, window.from, window.to, kinds],
  );

  return rows;
}
