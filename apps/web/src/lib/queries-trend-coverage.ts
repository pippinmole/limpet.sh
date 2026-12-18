import { pool } from "./db";
import type { TrendSource } from "./overview-trends";

// Which hosts' data the vulnerability history (queries-overview-trends.ts)
// rested on at each of its points. A silent host keeps its last known
// vulnerabilities there, so the counts alone never show that nobody was
// looking, and a host read for the first time adds its whole backlog at once.

// A snapshot whose lists the server stored, so the findings come from it.
// Agents from before collector statuses only send packages they could read.
const READ_SQL: Record<TrendSource, string> = {
  packages: `coalesce(s.collector_status->'deb_packages'->>'status', 'ok') = 'ok'`,
  images: `s.collector_status->'docker_images'->>'status' = 'ok'
    AND s.collector_status->'docker_containers'->>'status' = 'ok'`,
};

// A list that hit the agent's size limit is stored too, but only covers part
// of the host.
const whole = (collector: string) =>
  `coalesce((s.collector_status->'${collector}'->>'truncated')::boolean, false) = false`;
const FULL_SQL: Record<TrendSource, string> = {
  packages: `${READ_SQL.packages} AND ${whole("deb_packages")}`,
  images: `${READ_SQL.images} AND ${whole("docker_images")} AND ${whole("docker_containers")}`,
};

// Set by the first such snapshot, so hosts without it need no search
// through all of their snapshots.
const EVER_READ_SQL: Record<TrendSource, string> = {
  packages: `EXISTS (SELECT 1 FROM host_inventory_state i
                     WHERE i.host_id = h.id AND i.ecosystem = 'deb')`,
  images: `EXISTS (SELECT 1 FROM host_fact_state f
                   WHERE f.host_id = h.id AND f.kind = 'images:docker')`,
};

export type HostCoverage = {
  id: string;
  hostname: string;
  label: string | null;
  // When the host was first read, in full or in part; null when it never was.
  firstReadAt: number | null;
  // When its full lists were first read.
  firstFullReadAt: number | null;
  // Indexes into `points` at which its data was current, by the silent-agent
  // rule of AGENT_STATUS_SQL (queries.ts) with today's push interval: from a
  // full list, or only from truncated ones.
  points: number[];
  partialPoints: number[];
  // Indexes into `weeks` (their starts) in which a full list was read, or
  // only truncated ones.
  weeks: number[];
  partialWeeks: number[];
};

// Every host the history counts: the workspace's, without archived ones.
export async function getTrendCoverage(
  workspaceId: string,
  source: TrendSource,
  points: number[],
  weeks: number[],
): Promise<HostCoverage[]> {
  const window = (interval: string) =>
    `make_interval(secs => greatest(3 * coalesce(${interval}, 900), 120))`;
  const iso = (at: number) => new Date(at).toISOString();
  // Each lookup is a scalar subquery on purpose: Postgres turns an EXISTS here
  // into a join over all of a host's snapshots, which takes a minute for a
  // year of them, while these each search a short range of
  // snapshots_host_collected_idx. The CASE keeps it from taking the JSON
  // filter for a rare match, and sorting the range instead of stopping early.
  const newest = (value: string, read: string) =>
    `(SELECT ${value} FROM snapshots s
      WHERE s.host_id = h.id AND s.collected_at >= w.at
        AND s.collected_at < w.at + interval '7 days'
        AND CASE WHEN ${read} THEN true ELSE false END
      ORDER BY s.collected_at DESC LIMIT 1)`;
  const first = (read: string) =>
    `SELECT s.collected_at FROM snapshots s
     WHERE s.host_id = h.id AND ${EVER_READ_SQL[source]}
       AND CASE WHEN ${read} THEN true ELSE false END
     ORDER BY s.collected_at LIMIT 1`;
  // Per point and week: true when read in full, false in part, null not at all.
  const { rows } = await pool.query<{
    id: string;
    hostname: string;
    label: string | null;
    first_read: Date | null;
    first_full: Date | null;
    points: (boolean | null)[];
    weeks: (boolean | null)[];
  }>(
    `SELECT h.id, h.hostname, h.label, f.first_read, f.first_full,
            ARRAY(
              SELECT CASE WHEN f.first_read <= p.at THEN (
                SELECT bool_or(${FULL_SQL[source]}) FROM snapshots s
                LEFT JOIN agents a ON a.id = s.agent_id AND a.workspace_id = $1
                WHERE s.host_id = h.id AND s.collected_at <= p.at
                  AND s.collected_at >= p.at - longest.span
                  AND s.collected_at >= p.at - ${window("a.push_interval_seconds")}
                  AND ${READ_SQL[source]}) END
              FROM unnest($2::timestamptz[]) WITH ORDINALITY p(at, n)
              ORDER BY p.n) AS points,
            ARRAY(
              SELECT CASE WHEN f.first_read < w.at + interval '7 days' THEN
                CASE ${newest(FULL_SQL[source], READ_SQL[source])}
                  WHEN true THEN true
                  -- The newest is in part; an earlier one may be in full.
                  WHEN false THEN coalesce(f.first_full < w.at + interval '7 days', false)
                    AND ${newest("true", FULL_SQL[source])} IS NOT NULL
                END END
              FROM unnest($3::timestamptz[]) WITH ORDINALITY w(at, n)
              ORDER BY w.n) AS weeks
     FROM hosts h
     CROSS JOIN (SELECT ${window("max(greatest(push_interval_seconds, 900))")} AS span
                 FROM agents WHERE workspace_id = $1) longest
     CROSS JOIN LATERAL (
       SELECT (${first(READ_SQL[source])}) AS first_read,
              (${first(FULL_SQL[source])}) AS first_full
       OFFSET 0 -- so each is looked up once per host
     ) f
     WHERE h.workspace_id = $1 AND h.archived_at IS NULL
     ORDER BY lower(coalesce(h.label, h.hostname)), h.id`,
    [workspaceId, points.map(iso), weeks.map(iso)],
  );
  const where = (states: (boolean | null)[], full: boolean) =>
    states.flatMap((state, i) => (state === full ? [i] : []));

  return rows.map((r) => ({
    id: r.id,
    hostname: r.hostname,
    label: r.label,
    firstReadAt: r.first_read?.getTime() ?? null,
    firstFullReadAt: r.first_full?.getTime() ?? null,
    points: where(r.points, true),
    partialPoints: where(r.points, false),
    weeks: where(r.weeks, true),
    partialWeeks: where(r.weeks, false),
  }));
}
