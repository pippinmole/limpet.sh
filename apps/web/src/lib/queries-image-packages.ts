import { assessedSql } from "./assessed";
import { pool } from "./db";
import type { ImageKey } from "./image-key";
import type { ImagePackageSort, ImagePackageStatus } from "./image-tables";
import {
  addSeverityCount,
  emptySeverityBreakdown,
  isSeverity,
  type Severity,
  type SeverityBreakdown,
} from "./severity";
import { SCORED_LIST_SQL } from "./queries-image-vulns";

// The image detail page's Packages tab: every package of the image's
// effective list (image_sbom_effective(user), migration 0014), vulnerable
// or not, with its matches from software_vulnerabilities. Server-driven:
// search, facets, sort and paging happen here in SQL.
//
// A package's status, in order: vulnerable (has matches), pending (the
// matcher hasn't evaluated the version yet), not assessed (ecosystem /
// distro the matcher doesn't cover, or a release out of support / not in
// distro_releases: matcher.Assessed mirrored in assessed.ts),
// else no known vulnerabilities. Match counts are the package's own
// software_vulnerabilities rows; its worst severity is the worst of the
// Vulnerabilities tab rows (image_sbom_vulns, Go-assessed per source
// package and vuln_key) it belongs to, so none while the list's score
// is not current (or for a kernel binary, which scores skip).

export type ImagePackageRow = {
  softwareId: string;
  name: string;
  version: string;
  arch: string;
  ecosystem: string;
  distro: string;
  release: string;
  sourceName: string | null;
  sourceVersion: string | null;
  paths: string[];
  status: ImagePackageStatus;
  releaseSupported: boolean | null; // distro_releases.supported (distro packages)
  vulns: number;
  worst: Severity | null;
  kev: number;
  fixable: number;
  unfixed: number;
  maxFixedVersion: string | null;
};

export type ImagePackageFilters = {
  q: string | null;
  ecosystems: string[] | null;
  statuses: ImagePackageStatus[] | null;
  sort: { id: ImagePackageSort; desc: boolean };
  page: number; // 1-based
  pageSize: number;
};

// The list's rows with their match summary; $1..$5 = user, image key.
const PACKAGES_CTE = `
pk AS (
  SELECT sv.id, sv.ecosystem, sv.distro, sv.release, sv.name, sv.version, sv.arch,
         sv.source_name, sv.source_version, sv.matcher_version, sv.max_fixed_version,
         isw.paths, dr.supported AS release_supported,
         ${assessedSql("sv.ecosystem", "sv.distro", "sv.release", "dr.supported")} AS assessed
  FROM image_sbom_effective($1) e
  JOIN image_software isw ON isw.sbom_id = e.sbom_id
  JOIN software_versions sv ON sv.id = isw.software_id
  LEFT JOIN distro_releases dr ON dr.distro = sv.distro AND dr.codename = sv.release
  WHERE e.image_id = $2 AND e.os = $3 AND e.arch = $4 AND e.variant = $5
),
v AS (
  SELECT sw.software_id, count(*) AS vulns,
         count(*) FILTER (WHERE c.is_kev) AS kev,
         count(*) FILTER (WHERE sw.fix_channel = 'standard') AS fixable,
         count(*) FILTER (WHERE sw.fixed_version IS NULL) AS unfixed
  FROM pk
  JOIN software_vulnerabilities sw ON sw.software_id = pk.id
  LEFT JOIN cves c ON c.id = sw.vuln_key AND sw.vuln_key LIKE 'CVE-%'
  GROUP BY sw.software_id
),
w AS (
  SELECT s.id AS software_id, max(iv.severity_key) AS top_key,
         (array_agg(iv.severity ORDER BY iv.severity_rank DESC))[1] AS worst
  FROM (${SCORED_LIST_SQL}) l
  JOIN image_sbom_vulns iv ON iv.sbom_id = l.sbom_id
  CROSS JOIN LATERAL unnest(iv.software_ids) s(id)
  GROUP BY s.id
),
r AS (
  SELECT pk.*, coalesce(v.vulns, 0) AS vulns, w.worst, coalesce(w.top_key, 0) AS top_key,
         coalesce(v.kev, 0) AS kev, coalesce(v.fixable, 0) AS fixable,
         coalesce(v.unfixed, 0) AS unfixed,
         CASE WHEN coalesce(v.vulns, 0) > 0 THEN 'vulnerable'
              WHEN pk.matcher_version IS NULL AND pk.assessed THEN 'pending'
              WHEN NOT pk.assessed THEN 'not-assessed'
              ELSE 'no-known' END AS status
  FROM pk LEFT JOIN v ON v.software_id = pk.id LEFT JOIN w ON w.software_id = pk.id
)`;

// Per package on the image's list, the severity of each of its matches: one
// software_vulnerabilities row each, given the worst image_sbom_vulns row for
// the same package and vuln_key in the scored list, or none (no_severity) when
// the scan has no such row. Keyed by software id; sums to the matches.
export async function getImagePackageSeverities(
  workspaceId: string,
  key: ImageKey,
  softwareIds: string[],
): Promise<Map<string, SeverityBreakdown>> {
  const out = new Map<string, SeverityBreakdown>();

  if (softwareIds.length === 0) return out;

  const { rows } = await pool.query<{ software_id: string; severity: string | null }>(
    `SELECT sw.software_id::text AS software_id, w.severity
     FROM software_vulnerabilities sw
     LEFT JOIN LATERAL (
       SELECT iv.severity
       FROM (${SCORED_LIST_SQL}) l
       JOIN image_sbom_vulns iv ON iv.sbom_id = l.sbom_id
       CROSS JOIN LATERAL unnest(iv.software_ids) s(id)
       WHERE s.id = sw.software_id AND iv.vuln_key = sw.vuln_key
       ORDER BY iv.severity_rank DESC
       LIMIT 1
     ) w ON true
     WHERE sw.software_id = ANY($6::bigint[])`,
    [workspaceId, key.imageId, key.os, key.arch, key.variant, softwareIds],
  );

  for (const r of rows) {
    const b = out.get(r.software_id) ?? emptySeverityBreakdown();

    addSeverityCount(b, r.severity, 1);
    out.set(r.software_id, b);
  }

  return out;
}

export async function getImagePackages(
  workspaceId: string,
  key: ImageKey,
  f: ImagePackageFilters,
): Promise<{ rows: ImagePackageRow[]; total: number }> {
  // Static ORDER BY variants (allowlisted id and direction).
  const dir = f.sort.desc ? "DESC" : "ASC";
  const orderBy = {
    status: `top_key ${dir}, vulns ${dir}, lower(name), version, id`,
    name: `lower(name) ${dir}, version ${dir}, id`,
    ecosystem: `ecosystem ${dir}, lower(name), version, id`,
  }[f.sort.id];
  const { rows } = await pool.query<{
    id: string;
    ecosystem: string;
    distro: string;
    release: string;
    name: string;
    version: string;
    arch: string;
    source_name: string | null;
    source_version: string | null;
    max_fixed_version: string | null;
    paths: string[];
    release_supported: boolean | null;
    status: ImagePackageStatus;
    vulns: string;
    worst: string | null;
    kev: string;
    fixable: string;
    unfixed: string;
    total: string;
  }>(
    `WITH ${PACKAGES_CTE}
     SELECT r.*, count(*) OVER () AS total
     FROM r
     WHERE ($6::text IS NULL
            OR strpos(lower(r.name), lower($6)) > 0
            OR strpos(lower(coalesce(r.source_name, '')), lower($6)) > 0
            OR EXISTS (SELECT 1 FROM unnest(r.paths) p WHERE strpos(lower(p), lower($6)) > 0))
       AND ($7::text[] IS NULL OR r.ecosystem = ANY($7))
       AND ($8::text[] IS NULL OR r.status = ANY($8))
     ORDER BY ${orderBy}
     LIMIT $9 OFFSET $10`,
    [
      workspaceId,
      key.imageId,
      key.os,
      key.arch,
      key.variant,
      f.q,
      f.ecosystems,
      f.statuses,
      f.pageSize,
      (f.page - 1) * f.pageSize,
    ],
  );

  return {
    rows: rows.map((r) => ({
      softwareId: String(r.id),
      name: r.name,
      version: r.version,
      arch: r.arch,
      ecosystem: r.ecosystem,
      distro: r.distro,
      release: r.release,
      sourceName: r.source_name,
      sourceVersion: r.source_version,
      paths: r.paths,
      status: r.status,
      releaseSupported: r.release_supported,
      vulns: Number(r.vulns),
      worst: isSeverity(r.worst) ? r.worst : null,
      kev: Number(r.kev),
      fixable: Number(r.fixable),
      unfixed: Number(r.unfixed),
      maxFixedVersion: r.max_fixed_version,
    })),
    total: rows[0] ? Number(rows[0].total) : 0,
  };
}

// Ecosystems in the image's list, most packages first (the facet options).
export async function getImageEcosystems(
  workspaceId: string,
  key: ImageKey,
): Promise<{ ecosystem: string; packages: number }[]> {
  const { rows } = await pool.query<{ ecosystem: string; n: string }>(
    `SELECT sv.ecosystem, count(*) AS n
     FROM image_sbom_effective($1) e
     JOIN image_software isw ON isw.sbom_id = e.sbom_id
     JOIN software_versions sv ON sv.id = isw.software_id
     WHERE e.image_id = $2 AND e.os = $3 AND e.arch = $4 AND e.variant = $5
     GROUP BY 1
     ORDER BY 2 DESC, 1`,
    [workspaceId, key.imageId, key.os, key.arch, key.variant],
  );

  return rows.map((r) => ({ ecosystem: r.ecosystem, packages: Number(r.n) }));
}
