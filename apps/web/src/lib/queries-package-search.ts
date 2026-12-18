import { assessedSql } from "./assessed";
import { pool } from "./db";
import type { ImageKey } from "./image-key";

// Where a package is installed (docs/MCP.md#tools, find_package): current
// installs on the workspace's hosts and in the images on them, matched by
// binary or source name, with whether each is vulnerable: open findings
// for a host install, the image's scored vulnerabilities for an image
// package.
//
// Tenancy as in queries-inventory.ts: software_versions is shared across
// workspaces and only reached through the workspace's host_software rows;
// archived hosts are left out, as on every fleet-wide read.

export type PackageInstallRow = {
  hostId: string;
  hostname: string;
  label: string | null;
  ecosystem: string;
  distro: string;
  release: string;
  name: string;
  version: string;
  arch: string;
  sourceName: string | null;
  sourceVersion: string | null;
  since: string;
  // Open host package findings this binary contributes to
  // (host_package_vuln_status).
  openFindings: number;
  kevFindings: number;
  fixableFindings: number;
  topSeverity: string | null;
  // Compared with advisories (assessed.ts): no findings means nothing
  // when it isn't.
  assessed: boolean;
};

export type PackageSearch = {
  // Binary or source package name, case-insensitive, exact.
  name: string;
  // Version prefix of the binary or source version; null = any.
  version: string | null;
  limit: number;
  offset: number;
};

// find_package pages both queries with one offset, so one list can end
// pages before the other. The totals are therefore a row of their own with
// the page joined to it: an empty page still says how many there are.
//
// A host or image is vulnerable when any of its matches is, and unassessed
// when none is and at least one wasn't compared with advisories. The rest
// have no known vulnerabilities in the package.

const DISTRO_JOIN =
  "LEFT JOIN distro_releases dr ON dr.distro = sv.distro AND dr.codename = sv.release";
const ASSESSED = assessedSql("sv.ecosystem", "sv.distro", "sv.release", "dr.supported");

// Vulnerable installs first, then by hostname.
export async function findPackageOnHosts(
  workspaceId: string,
  q: PackageSearch,
): Promise<{
  rows: PackageInstallRow[];
  total: number;
  hosts: number;
  vulnerableHosts: number;
  unassessedHosts: number;
}> {
  const { rows } = await pool.query<{
    host_id: string;
    hostname: string;
    label: string | null;
    ecosystem: string;
    distro: string;
    release: string;
    name: string;
    version: string;
    arch: string;
    source_name: string | null;
    source_version: string | null;
    first_seen_at: Date;
    open_findings: string | null;
    kev_count: string | null;
    fixable_count: string | null;
    top_severity: string | null;
    assessed: boolean;
    total: string;
    hosts: string;
    vulnerable_hosts: string;
    unassessed_hosts: string;
  }>(
    `WITH m AS (
       SELECT h.id AS host_id, h.hostname, h.label, sv.id AS software_id, sv.ecosystem,
              sv.distro, sv.release, sv.name, sv.version, sv.arch, sv.source_name, sv.source_version,
              hs.first_seen_at, v.open_findings, v.kev_count, v.fixable_count, v.top_severity,
              v.top_severity_key, ${ASSESSED} AS assessed
       FROM hosts h
       JOIN host_software hs ON hs.host_id = h.id AND hs.removed_at IS NULL
       JOIN software_versions sv ON sv.id = hs.software_id
       ${DISTRO_JOIN}
       LEFT JOIN host_package_vuln_status v ON v.host_id = h.id AND v.software_id = sv.id
       WHERE h.workspace_id = $1 AND h.archived_at IS NULL
         AND (lower(sv.name) = lower($2) OR lower(sv.source_name) = lower($2))
         AND ($3::text IS NULL OR starts_with(sv.version, $3)
              OR starts_with(coalesce(sv.source_version, ''), $3))
     )
     SELECT p.*, t.total, t.hosts, t.vulnerable_hosts, t.unassessed_hosts
     FROM (SELECT coalesce(sum(matches), 0) AS total, count(*) AS hosts,
                  count(*) FILTER (WHERE vulnerable) AS vulnerable_hosts,
                  count(*) FILTER (WHERE unassessed AND NOT vulnerable) AS unassessed_hosts
           FROM (SELECT count(*) AS matches,
                        bool_or(coalesce(open_findings, 0) > 0) AS vulnerable,
                        bool_or(NOT assessed) AS unassessed
                 FROM m
                 GROUP BY host_id) per_host) t
     LEFT JOIN (
       SELECT m.*, row_number() OVER (
                ORDER BY m.open_findings IS NULL, m.top_severity_key DESC NULLS LAST,
                         m.hostname, m.host_id, m.name, m.arch, m.software_id) AS n
       FROM m
       ORDER BY n
       LIMIT $4 OFFSET $5
     ) p ON true
     ORDER BY p.n`,
    [workspaceId, q.name, q.version, q.limit, q.offset],
  );
  const first = rows[0];
  const matched = rows.filter((r) => r.host_id !== null);

  return {
    rows: matched.map((r) => ({
      hostId: r.host_id,
      hostname: r.hostname,
      label: r.label,
      ecosystem: r.ecosystem,
      distro: r.distro,
      release: r.release,
      name: r.name,
      version: r.version,
      arch: r.arch,
      sourceName: r.source_name,
      sourceVersion: r.source_version,
      since: r.first_seen_at.toISOString(),
      openFindings: Number(r.open_findings ?? 0),
      kevFindings: Number(r.kev_count ?? 0),
      fixableFindings: Number(r.fixable_count ?? 0),
      topSeverity: r.top_severity,
      assessed: r.assessed,
    })),
    total: first ? Number(first.total) : 0,
    hosts: first ? Number(first.hosts) : 0,
    vulnerableHosts: first ? Number(first.vulnerable_hosts) : 0,
    unassessedHosts: first ? Number(first.unassessed_hosts) : 0,
  };
}

export type ImagePackageMatchRow = {
  key: ImageKey;
  // Tags and repo digests across the workspace's hosts, sorted.
  refs: string[];
  ecosystem: string;
  distro: string;
  release: string;
  name: string;
  version: string;
  arch: string;
  sourceName: string | null;
  sourceVersion: string | null;
  paths: string[];
  // Hosts with the image.
  hosts: number;
  // The image's Vulnerabilities tab rows this package belongs to
  // (image_sbom_vulns, while the list's score is current).
  vulns: number;
  kevVulns: number;
  fixableVulns: number;
  topSeverity: string | null;
  // The list's score is current and the package is compared with
  // advisories (assessed.ts): no vulnerabilities means nothing otherwise.
  assessed: boolean;
};

// Packages of the effective lists (image_sbom_effective(user)) of the
// image keys on the workspace's non-archived hosts; vulnerable first, then
// by reference.
export async function findPackageInImages(
  workspaceId: string,
  q: PackageSearch,
): Promise<{
  rows: ImagePackageMatchRow[];
  total: number;
  images: number;
  vulnerableImages: number;
  unassessedImages: number;
}> {
  const { rows } = await pool.query<{
    image_id: string;
    os: string;
    arch: string;
    variant: string;
    refs: string[] | null;
    ecosystem: string;
    distro: string;
    release: string;
    name: string;
    version: string;
    pkg_arch: string;
    source_name: string | null;
    source_version: string | null;
    paths: string[];
    hosts: string;
    vulns: string;
    kev: string;
    fixable: string;
    top_severity: string | null;
    assessed: boolean;
    total: string;
    images: string;
    vulnerable_images: string;
    unassessed_images: string;
  }>(
    `WITH hk AS (
       SELECT hi.host_id, hi.image_id, hi.os, hi.arch, hi.variant,
              array_remove(array_remove(hi.repo_tags || hi.repo_digests, '<none>:<none>'),
                           '<none>@<none>') AS refs
       FROM hosts h
       JOIN host_images hi ON hi.host_id = h.id AND hi.removed_at IS NULL
       WHERE h.workspace_id = $1 AND h.archived_at IS NULL AND hi.os IS NOT NULL
     ),
     k AS (
       SELECT image_id, os, arch, variant, count(DISTINCT host_id) AS hosts,
              (SELECT array_agg(DISTINCT r ORDER BY r)
               FROM hk h2, unnest(h2.refs) r
               WHERE h2.image_id = hk.image_id AND h2.os = hk.os AND h2.arch = hk.arch
                 AND h2.variant = hk.variant) AS refs
       FROM hk
       GROUP BY image_id, os, arch, variant
     ),
     m AS (
       SELECT k.image_id, k.os, k.arch, k.variant, k.refs, k.hosts, e.sbom_id,
              isw.software_id, isw.paths, sv.ecosystem, sv.distro, sv.release, sv.name,
              sv.version, sv.arch AS pkg_arch, sv.source_name, sv.source_version,
              ${ASSESSED} AND EXISTS (
                SELECT 1 FROM image_sbom_state st
                JOIN image_sbom_scores sc ON sc.sbom_id = st.id AND sc.computed_at >= st.updated_at
                WHERE st.id = e.sbom_id) AS assessed
       FROM k
       JOIN image_sbom_effective($1) e
         ON e.image_id = k.image_id AND e.os = k.os AND e.arch = k.arch AND e.variant = k.variant
       JOIN image_software isw ON isw.sbom_id = e.sbom_id
       JOIN software_versions sv ON sv.id = isw.software_id
       ${DISTRO_JOIN}
       WHERE (lower(sv.name) = lower($2) OR lower(sv.source_name) = lower($2))
         AND ($3::text IS NULL OR starts_with(sv.version, $3)
              OR starts_with(coalesce(sv.source_version, ''), $3))
     ),
     mv AS (
       SELECT m.*, coalesce(v.vulns, 0) AS vulns, coalesce(v.kev, 0) AS kev,
              coalesce(v.fixable, 0) AS fixable, v.top_severity, v.top_key
       FROM m
       LEFT JOIN LATERAL (
         SELECT count(*) AS vulns, count(*) FILTER (WHERE iv.is_kev) AS kev,
                count(*) FILTER (WHERE iv.fix_channel = 'standard') AS fixable,
                max(iv.severity_key) AS top_key,
                (array_agg(iv.severity ORDER BY iv.severity_key DESC))[1] AS top_severity
         FROM image_sbom_vulns iv
         JOIN image_sbom_state st ON st.id = iv.sbom_id
         JOIN image_sbom_scores sc ON sc.sbom_id = iv.sbom_id AND sc.computed_at >= st.updated_at
         WHERE iv.sbom_id = m.sbom_id AND m.software_id = ANY(iv.software_ids)
       ) v ON true
     )
     SELECT p.*, t.total, t.images, t.vulnerable_images, t.unassessed_images
     FROM (SELECT coalesce(sum(matches), 0) AS total, count(*) AS images,
                  count(*) FILTER (WHERE vulnerable) AS vulnerable_images,
                  count(*) FILTER (WHERE unassessed AND NOT vulnerable) AS unassessed_images
           FROM (SELECT count(*) AS matches, bool_or(vulns > 0) AS vulnerable,
                        bool_or(NOT assessed) AS unassessed
                 FROM mv
                 GROUP BY image_id, os, arch, variant) per_image) t
     LEFT JOIN (
       SELECT mv.*, row_number() OVER (
                ORDER BY mv.vulns = 0, mv.top_key DESC NULLS LAST, mv.refs[1] NULLS LAST,
                         mv.image_id, mv.os, mv.arch, mv.variant, mv.name, mv.pkg_arch,
                         mv.software_id) AS n
       FROM mv
       ORDER BY n
       LIMIT $4 OFFSET $5
     ) p ON true
     ORDER BY p.n`,
    [workspaceId, q.name, q.version, q.limit, q.offset],
  );
  const first = rows[0];
  const matched = rows.filter((r) => r.image_id !== null);

  return {
    rows: matched.map((r) => ({
      key: { imageId: r.image_id, os: r.os, arch: r.arch, variant: r.variant },
      refs: r.refs ?? [],
      ecosystem: r.ecosystem,
      distro: r.distro,
      release: r.release,
      name: r.name,
      version: r.version,
      arch: r.pkg_arch,
      sourceName: r.source_name,
      sourceVersion: r.source_version,
      paths: r.paths,
      hosts: Number(r.hosts),
      vulns: Number(r.vulns),
      kevVulns: Number(r.kev),
      fixableVulns: Number(r.fixable),
      topSeverity: r.top_severity,
      assessed: r.assessed,
    })),
    total: first ? Number(first.total) : 0,
    images: first ? Number(first.images) : 0,
    vulnerableImages: first ? Number(first.vulnerable_images) : 0,
    unassessedImages: first ? Number(first.unassessed_images) : 0,
  };
}
