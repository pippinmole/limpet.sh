import { pool } from "./db";
import {
  accumulate,
  rangeStart,
  type TrendFilters,
  type TrendPoint,
  trendPoints,
  type TrendSource,
  flowStarts,
  type TrendFlow,
} from "./overview-trends";

// The Overview's graphs (DOMAIN_MODEL.md §3.6 "Overview"), from the history
// the worker keeps in finding_periods (migration 0028). Archived hosts are
// left out of past dates too: a server taken out of service isn't a fix.

const FINDING_KIND: Record<TrendSource, string> = {
  packages: "vulnerable_package",
  images: "vulnerable_image",
};

export type VulnTrends = { points: TrendPoint[]; flows: TrendFlow[] };

// Null when the workspace has never had a vulnerability of this kind.
export async function getVulnTrends(
  workspaceId: string,
  { range, source }: TrendFilters,
): Promise<VulnTrends | null> {
  const kind = FINDING_KIND[source];
  // The database's clock, which the worker's timestamps are closer to than
  // this server's. The graph covers the whole range, at zero before the first
  // detection; `first` only says whether there is any history.
  const bounds = await pool.query<{ now: string; first: Date | null }>(
    `SELECT floor(extract(epoch FROM now()) * 1000) AS now,
            min(p.opened_at) AS first
     FROM hosts h
     JOIN finding_periods p ON p.host_id = h.id
     WHERE h.workspace_id = $1 AND h.archived_at IS NULL AND p.kind = $2`,
    [workspaceId, kind],
  );

  if (bounds.rows[0].first === null) return null;

  const now = Number(bounds.rows[0].now);
  const start = rangeStart(range, now);
  const points = trendPoints(start, now);

  const starts = flowStarts(range, now);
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
    pool.query<{ bucket: number; opened: string; fixed: string }>(
      `SELECT width_bucket(e.at, $3::timestamptz[]) AS bucket,
              count(*) FILTER (WHERE e.opened) AS opened,
              count(*) FILTER (WHERE NOT e.opened) AS fixed
       FROM hosts h
       JOIN finding_periods p ON p.host_id = h.id
       CROSS JOIN LATERAL (VALUES
         (p.opened_at, true, p.detected),
         (p.closed_at, false, p.resolved)
       ) AS e(at, opened, counts)
       WHERE h.workspace_id = $1 AND h.archived_at IS NULL AND p.kind = $2
         AND e.counts AND e.at >= ($3::timestamptz[])[1] AND e.at < $4::timestamptz
       GROUP BY 1`,
      [
        workspaceId,
        kind,
        starts.map((at) => new Date(at).toISOString()),
        new Date(now).toISOString(),
      ],
    ),
  ]);

  const byBucket = new Map(flows.rows.map((row) => [row.bucket, row]));

  return {
    points: accumulate(
      points,
      deltas.rows.map((r) => ({
        severity: r.severity,
        bucket: r.bucket,
        delta: Number(r.delta),
      })),
    ),
    flows: starts.map((at, i) => {
      // width_bucket numbers intervals from 1.
      const row = byBucket.get(i + 1);

      return { at, opened: Number(row?.opened ?? 0), fixed: Number(row?.fixed ?? 0) };
    }),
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
