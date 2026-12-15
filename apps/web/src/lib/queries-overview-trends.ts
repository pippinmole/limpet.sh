import { pool } from "./db";
import {
  accumulate,
  rangeStart,
  type TrendFilters,
  type TrendPoint,
  trendPoints,
  type TrendSource,
  weekFlows,
  type WeekFlow,
  weekStart,
} from "./overview-trends";

// The Overview's graphs (DOMAIN_MODEL.md §3.6 "Overview"), from the history
// the worker keeps in finding_periods (migration 0028). Archived hosts are
// left out of past dates too: a server taken out of service isn't a fix.

const FINDING_KIND: Record<TrendSource, string> = {
  packages: "vulnerable_package",
  images: "vulnerable_image",
};

export type VulnTrends = { points: TrendPoint[]; weeks: WeekFlow[] };

// Null when the workspace has never had a vulnerability of this kind.
export async function getVulnTrends(
  workspaceId: string,
  { range, source }: TrendFilters,
): Promise<VulnTrends | null> {
  const kind = FINDING_KIND[source];
  // The database's clock, which the worker's timestamps are closer to than
  // this server's. The history starts just after the first detection, so the
  // graph opens on that report instead of on a zero before it.
  const bounds = await pool.query<{ now: string; first: string | null }>(
    `SELECT floor(extract(epoch FROM now()) * 1000) AS now,
            floor(extract(epoch FROM min(p.opened_at)) * 1000) + 1 AS first
     FROM hosts h
     JOIN finding_periods p ON p.host_id = h.id
     WHERE h.workspace_id = $1 AND h.archived_at IS NULL AND p.kind = $2`,
    [workspaceId, kind],
  );

  if (bounds.rows[0].first === null) return null;

  const now = Number(bounds.rows[0].now);
  const start = Math.max(rangeStart(range, now), Number(bounds.rows[0].first));
  const points = trendPoints(start, now);

  const [deltas, flows] = await Promise.all([
    pool.query<{ severity: string; bucket: number; delta: string }>(
      `SELECT p.severity, width_bucket(e.at, $3::timestamptz[]) AS bucket, sum(e.delta) AS delta
       FROM hosts h
       JOIN finding_periods p ON p.host_id = h.id
       CROSS JOIN LATERAL (VALUES (p.opened_at, 1), (p.closed_at, -1)) AS e(at, delta)
       WHERE h.workspace_id = $1 AND h.archived_at IS NULL AND p.kind = $2
         AND (p.closed_at IS NULL OR p.closed_at > ($3::timestamptz[])[1])
         AND e.at IS NOT NULL
       GROUP BY 1, 2`,
      [workspaceId, kind, points.map((p) => new Date(p).toISOString())],
    ),
    pool.query<{ week: string; opened: string; fixed: string }>(
      `SELECT extract(epoch FROM date_trunc('week', e.at, 'UTC')) * 1000 AS week,
              count(*) FILTER (WHERE e.opened) AS opened,
              count(*) FILTER (WHERE NOT e.opened) AS fixed
       FROM hosts h
       JOIN finding_periods p ON p.host_id = h.id
       CROSS JOIN LATERAL (VALUES
         (p.opened_at, true, p.detected),
         (p.closed_at, false, p.resolved)
       ) AS e(at, opened, counts)
       WHERE h.workspace_id = $1 AND h.archived_at IS NULL AND p.kind = $2
         AND e.counts AND e.at >= $3::timestamptz
       GROUP BY 1`,
      [workspaceId, kind, new Date(weekStart(start)).toISOString()],
    ),
  ]);

  return {
    points: accumulate(
      points,
      deltas.rows.map((r) => ({
        severity: r.severity,
        bucket: r.bucket,
        delta: Number(r.delta),
      })),
    ),
    weeks: weekFlows(
      start,
      now,
      flows.rows.map((r) => ({
        week: Number(r.week),
        opened: Number(r.opened),
        fixed: Number(r.fixed),
      })),
    ),
  };
}

export type ServerToFix = { id: string; name: string; critical: number; high: number };

// Hosts by open critical + high vulnerabilities now, most first.
export async function getServersToFix(
  workspaceId: string,
  source: TrendSource,
  limit = 5,
): Promise<ServerToFix[]> {
  const { rows } = await pool.query<{
    id: string;
    name: string;
    critical: string;
    high: string;
  }>(
    `SELECT h.id, COALESCE(h.label, h.hostname) AS name,
            count(*) FILTER (WHERE f.severity = 'critical') AS critical,
            count(*) FILTER (WHERE f.severity = 'high') AS high
     FROM hosts h
     JOIN findings f ON f.host_id = h.id
     WHERE h.workspace_id = $1 AND h.archived_at IS NULL AND f.kind = $2
       AND f.status = 'open' AND f.severity IN ('critical', 'high')
     GROUP BY h.id
     ORDER BY count(*) DESC, 3 DESC, 2, h.id
     LIMIT $3`,
    [workspaceId, FINDING_KIND[source], limit],
  );

  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    critical: Number(r.critical),
    high: Number(r.high),
  }));
}
