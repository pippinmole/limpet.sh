// list_packages against a real database: a host's packages now and at past
// times (inventory before, between and after snapshots, a package removed and
// reinstalled, an OS upgrade off an unsupported release), the vulnerability
// counts and their severities, an image's list, every filter with exact
// results, and a host with more packages than one page.
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, expect, test } from "bun:test";

import type { ToolContext } from "@/lib/mcp/tool";

import { cleanup, createWorkspace, testPool } from "./harness";

// After the harness has pointed the app's pool at the test database.
const { MCP_TOOLS } = await import("@/lib/mcp/registry");
const { resultText, testDeps, testViewer } = await import("@/lib/mcp/test-utils");

const tag = randomUUID().slice(0, 8);
// Names without hyphens or digits in front, so every collation sorts them alike.
const name = (s: string) => `${s}${tag}`;
const ALPHA = name("alpha");
const BETA = name("beta");
const GAMMA = name("gamma");
const DELTA = name("delta");
const sbomImage = "sha256:" + randomUUID().replaceAll("-", "");
// Every image made here, deleted at the end.
const images = [sbomImage];

let ctx: ToolContext;
let hostOne: string;
let hostBig: string;
let hostFailed: string;
let hostBare: string;
let hostEmpty: string;
let imageId: string;
const software: Record<string, string> = {};

const one = async (sql: string, ...args: unknown[]): Promise<string> =>
  (await testPool.query<{ id: string }>(sql, args)).rows[0].id;

const ids = async (sql: string, ...args: unknown[]): Promise<string[]> =>
  (await testPool.query<{ id: string }>(sql, args)).rows.map((r) => r.id);

async function host(ws: string, hostname: string): Promise<string> {
  return one(
    `INSERT INTO hosts (workspace_id, hostname, last_seen_at) VALUES ($1, $2, now()) RETURNING id`,
    ws,
    hostname,
  );
}

// A snapshot of the host's OS, and the package collector's state at that time.
// As ingest does, only a successful collection records its package set hash.
async function snapshot(hostId: string, at: string, codename: string, ok = true) {
  const version = codename === "noble" ? "24.04" : "18.04";

  return one(
    `INSERT INTO snapshots (host_id, schema_version, collected_at, os_id, os_version_id, os_codename,
                            collector_status, package_set_hashes)
     VALUES ($1, 1, $2, 'ubuntu', $3, $4, $5, $6) RETURNING id`,
    hostId,
    at,
    version,
    codename,
    JSON.stringify({ deb_packages: ok ? { status: "ok" } : { status: "failed", error: "boom" } }),
    ok ? JSON.stringify({ deb: "h" }) : null,
  );
}

// The host's package inventory is known as of its newest snapshot.
async function inventoryKnown(hostId: string, snapshotId: string) {
  await testPool.query(
    `INSERT INTO host_inventory_state (host_id, ecosystem, package_set_hash, confirmed_at,
                                       confirmed_snapshot_id, changed_at)
     VALUES ($1, 'deb', 'h', now(), $2, now())`,
    [hostId, snapshotId],
  );
}

// A host_software range: installed from `from`, removed at `to` (null: still installed).
async function range(hostId: string, sw: string, from: string, to: string | null) {
  await testPool.query(
    `INSERT INTO host_software (host_id, software_id, first_seen_at, removed_at)
     VALUES ($1, $2, $3, $4)`,
    [hostId, software[sw], from, to],
  );
}

// An open finding of a package on a host; no severity when the feed gave none.
async function finding(hostId: string, sw: string, vulnKey: string, severity: string | null) {
  await testPool.query(
    `INSERT INTO findings (host_id, kind, dedup_key, vuln_key, source_package, packages,
                           installed_version, severity, severity_rank, severity_key, status,
                           software_ids)
     VALUES ($1, 'vulnerable_package', $2, $2, 'src-' || $3, ARRAY[$3], '1.0', $4,
             CASE WHEN $4 = 'critical' THEN 5 ELSE 0 END,
             CASE WHEN $4 = 'critical' THEN 500 ELSE 0 END, 'open', ARRAY[$5::bigint])`,
    [hostId, vulnKey, sw, severity, software[sw]],
  );
}

beforeAll(async () => {
  const { id: workspaceId, slug } = await createWorkspace();

  ctx = {
    viewer: { ...testViewer, workspaceId, slug },
    dashboardUrl: (p) => `https://limpet.example.com/dashboard/${slug}${p}`,
  };

  // Matched packages in noble; delta is from bionic, which is out of support,
  // so its advisories were never imported. gamma hasn't been matched yet.
  for (const [key, n, release, matched] of [
    ["alpha", ALPHA, "noble", true],
    ["beta", BETA, "noble", true],
    ["gamma", GAMMA, "noble", false],
    ["delta", DELTA, "bionic", true],
  ] as const) {
    software[key] = await one(
      `INSERT INTO software_versions (ecosystem, distro, release, name, version, arch, source_name,
                                      matcher_version)
       VALUES ('deb', 'ubuntu', $1, $2, '1.0', 'amd64', 'src-' || $2, $3) RETURNING id`,
      release,
      n,
      matched ? 1 : null,
    );
  }

  // Host one: an OS upgrade from bionic to noble on 2026-10-15, alpha removed
  // 2026-10-15 and reinstalled 2026-10-18.
  hostOne = await host(workspaceId, "web-01");
  await snapshot(hostOne, "2026-10-01T00:00:00Z", "bionic");
  const latest = await snapshot(hostOne, "2026-10-20T00:00:00Z", "noble");

  await inventoryKnown(hostOne, latest);
  await range(hostOne, "alpha", "2026-10-01T00:00:00Z", "2026-10-15T00:00:00Z");
  await range(hostOne, "alpha", "2026-10-18T00:00:00Z", null);
  await range(hostOne, "beta", "2026-10-01T00:00:00Z", null);
  await range(hostOne, "gamma", "2026-10-01T00:00:00Z", null);
  await range(hostOne, "delta", "2026-10-01T00:00:00Z", "2026-10-12T00:00:00Z");

  // Alpha: one finding with a severity, one the feed gave none for.
  await finding(hostOne, "alpha", "CVE-2026-7001", "critical");
  await finding(hostOne, "alpha", "CVE-2026-7002", null);
  await testPool.query(
    `INSERT INTO software_vulnerabilities (software_id, vuln_key, advisory_ids, fixed_version,
                                           fix_channel, matcher_version)
     SELECT $1, v, ARRAY[v], CASE WHEN v = 'CVE-2026-7001' THEN '1.0-1' END,
            CASE WHEN v = 'CVE-2026-7001' THEN 'standard' END, 1
     FROM unnest(ARRAY['CVE-2026-7001', 'CVE-2026-7002']) v`,
    [software.alpha],
  );

  // A host whose package collection failed first, and again between two good ones.
  hostFailed = await host(workspaceId, "flaky-01");
  await snapshot(hostFailed, "2026-09-28T00:00:00Z", "noble", false);
  await snapshot(hostFailed, "2026-10-01T00:00:00Z", "noble");
  await snapshot(hostFailed, "2026-10-10T00:00:00Z", "noble", false);
  await inventoryKnown(hostFailed, await snapshot(hostFailed, "2026-10-20T00:00:00Z", "noble"));
  await range(hostFailed, "alpha", "2026-10-01T00:00:00Z", "2026-10-20T00:00:00Z");
  await range(hostFailed, "beta", "2026-10-20T00:00:00Z", null);

  // Host two: a host whose packages were never read, so its counts are unknown.
  hostBare = await host(workspaceId, "bare-01");
  await range(hostBare, "beta", "2026-10-01T00:00:00Z", null);

  // Host three: no inventory yet, only an empty host.
  hostEmpty = await host(workspaceId, "new-01");

  // Host four: 120 packages, more than one page, all distinct and matched.
  hostBig = await host(workspaceId, "big-01");
  const bigSnap = await snapshot(hostBig, "2026-10-20T00:00:00Z", "noble");

  await inventoryKnown(hostBig, bigSnap);
  const bigIds = await ids(
    `INSERT INTO software_versions (ecosystem, distro, release, name, version, arch, source_name,
                                    matcher_version)
     SELECT 'deb', 'ubuntu', 'noble', 'big' || $1 || lpad(n::text, 3, '0'), '1.0', 'amd64', 'src',
            1
     FROM generate_series(0, 119) n RETURNING id`,
    tag,
  );

  await testPool.query(
    `INSERT INTO host_software (host_id, software_id, first_seen_at)
     SELECT $1, unnest($2::bigint[]), '2026-10-01T00:00:00Z'`,
    [hostBig, bigIds],
  );

  // An image with alpha, beta and gamma: alpha has one vulnerability with a
  // severity from the image scan and one without.
  await testPool.query(
    `INSERT INTO container_images (image_id, os, arch, variant) VALUES ($1, 'linux', 'amd64', '')`,
    [sbomImage],
  );
  imageId = sbomImage;
  await testPool.query(
    `INSERT INTO host_images (host_id, image_id, os, arch, variant, repo_tags, row_key, row_hash,
                              detail_hash, live_hash, first_seen_at)
     VALUES ($1, $2, 'linux', 'amd64', '', ARRAY['acme/app-' || $3 || ':latest'], $2, $2, $2, $2, now())`,
    [hostOne, sbomImage, tag],
  );
  const sbom = await one(
    `INSERT INTO image_sbom_state (image_id, os, arch, variant, status, source, generated_at)
     VALUES ($1, 'linux', 'amd64', '', 'ok', 'attestation', now()) RETURNING id`,
    sbomImage,
  );

  await testPool.query(
    `INSERT INTO image_software (sbom_id, software_id)
     SELECT $1, unnest($2::bigint[])`,
    [sbom, [software.alpha, software.beta, software.gamma]],
  );
  await testPool.query(
    `INSERT INTO image_sbom_vulns (sbom_id, source_package, vuln_key, ecosystem, installed_version,
                                   packages, software_ids, severity, severity_rank, severity_key)
     VALUES ($1, 'src-' || $2, 'CVE-2026-7001', 'deb', '1.0', ARRAY[$2], ARRAY[$3::bigint],
             'critical', 5, 500)`,
    [sbom, ALPHA, software.alpha],
  );
  await testPool.query(
    `INSERT INTO image_sbom_scores (sbom_id, package_count, not_assessed_count, vuln_count,
                                    matcher_version)
     VALUES ($1, 3, 0, 2, 1)`,
    [sbom],
  );
}, 60_000);

afterAll(async () => {
  await cleanup();
  await testPool.query("DELETE FROM image_sbom_state WHERE image_id = ANY($1)", [images]);
  await testPool.query("DELETE FROM container_images WHERE image_id = ANY($1)", [images]);
  await testPool.query("DELETE FROM software_versions WHERE name LIKE '%' || $1 || '%'", [tag]);
});

type Out = {
  packages: Record<string, any>[];
  total: number | null;
  next_cursor: string | null;
  at: string | null;
  inventory_at: string | null;
  changes_unknown_between: { from: string; to: string } | null;
  image_packages?: number | null;
  [k: string]: unknown;
};

async function run(args: Record<string, unknown>) {
  const tool = MCP_TOOLS.find((t) => t.name === "list_packages")!;

  return tool.call(args, ctx, testDeps().deps);
}

async function read(args: Record<string, unknown>): Promise<Out> {
  const res = await run(args);

  if (res.isError) throw new Error(resultText(res));

  return res.structuredContent as Out;
}

const names = (out: Out) => out.packages.map((p) => p.name.text as string);

test("the current packages: installed ones only, with their counts and severities", async () => {
  const out = await read({ host: hostOne });

  expect(names(out)).toEqual([ALPHA, BETA, GAMMA]);
  expect(out.total).toBe(3);
  expect(out.at).toBeNull();
  expect(out.inventory_at).toBeNull();

  const [alpha, beta, gamma] = out.packages;

  expect(alpha.vulnerabilities).toEqual({
    basis: "open_findings",
    count: 2,
    kev: 0,
    top_severity: "critical",
    by_severity: {
      critical: 1,
      high: 0,
      medium: 0,
      unknown: 0,
      low: 0,
      negligible: 0,
      no_severity: 1,
    },
  });
  expect(alpha.first_seen_at).toBe("2026-10-18T00:00:00.000Z");
  expect(beta.vulnerabilities).toMatchObject({ count: 0, top_severity: null });
  expect(beta.vulnerabilities.by_severity.no_severity).toBe(0);
  // Not matched yet: unknown, not 0.
  expect(gamma.vulnerabilities).toBeNull();
});

test("at a past time: what it had then, today's matches, and the inventory it shows", async () => {
  const out = await read({ host: hostOne, at: "2026-10-05T00:00:00Z" });

  expect(names(out)).toEqual([ALPHA, BETA, DELTA, GAMMA]);
  expect(out.inventory_at).toBe("2026-10-01T00:00:00.000Z");
  expect(out.changes_unknown_between).toEqual({
    from: "2026-10-01T00:00:00.000Z",
    to: "2026-10-05T00:00:00Z",
  });

  const alpha = out.packages[0];

  expect(alpha).toMatchObject({
    first_seen_at: "2026-10-01T00:00:00.000Z",
    removed_at: "2026-10-15T00:00:00.000Z",
    vulnerabilities: {
      basis: "today_matches",
      count: 2,
      kev: 0,
      top_severity: null,
      by_severity: null,
    },
  });
  // Bionic packages have no advisories, so no count, not 0.
  expect(out.packages[2].vulnerabilities).toBeNull();
});

test("a package removed and reinstalled is listed only while installed", async () => {
  const gone = await read({ host: hostOne, at: "2026-10-16T00:00:00Z" });

  // Delta was removed on the 12th.
  expect(names(gone)).toEqual([BETA, GAMMA]);

  const back = await read({ host: hostOne, at: "2026-10-19T00:00:00Z", query: ALPHA });

  expect(back.total).toBe(1);
  expect(back.packages[0]).toMatchObject({
    first_seen_at: "2026-10-18T00:00:00.000Z",
    removed_at: null,
  });
});

test("the inventory an at time shows is the last one before it, after the last one too", async () => {
  const after = await read({ host: hostOne, at: "2026-11-01" });

  expect(after.inventory_at).toBe("2026-10-20T00:00:00.000Z");
  expect(after.changes_unknown_between).toEqual({
    from: "2026-10-20T00:00:00.000Z",
    to: "2026-11-01T23:59:59.999999Z",
  });
});

test("a snapshot whose package collection failed is never the inventory shown", async () => {
  const out = await read({ host: hostFailed, at: "2026-10-12T00:00:00Z" });

  expect(names(out)).toEqual([ALPHA]);
  expect(out.inventory_at).toBe("2026-10-01T00:00:00.000Z");
  expect(out.changes_unknown_between).toEqual({
    from: "2026-10-01T00:00:00.000Z",
    to: "2026-10-12T00:00:00Z",
  });

  const after = await read({ host: hostFailed, at: "2026-10-21T00:00:00Z" });

  expect(names(after)).toEqual([BETA]);
  expect(after.inventory_at).toBe("2026-10-20T00:00:00.000Z");

  // The failed snapshot of 28 September doesn't count as a first inventory.
  const before = await run({ host: hostFailed, at: "2026-09-29T00:00:00Z" });

  expect(before.isError).toBe(true);
  expect(resultText(before)).toContain("first recorded one at 2026-10-01T00:00:00.000Z");
});

test("a time exactly on an inventory leaves no changes unknown", async () => {
  const out = await read({ host: hostFailed, at: "2026-10-20T00:00:00Z" });

  expect(names(out)).toEqual([BETA]);
  expect(out.inventory_at).toBe("2026-10-20T00:00:00.000Z");
  expect(out.changes_unknown_between).toBeNull();
});

test("today's date lists the packages as of now", async () => {
  const out = await read({ host: hostOne, at: new Date().toISOString().slice(0, 10) });

  expect(names(out)).toEqual([ALPHA, BETA, GAMMA]);
  expect(Date.parse(out.at!)).toBeLessThanOrEqual(Date.now());
});

test("a time before the first inventory is an error, and so is a future one", async () => {
  const before = await run({ host: hostOne, at: "2026-09-30" });

  expect(before.isError).toBe(true);
  expect(resultText(before)).toContain("has no package inventory from 2026-09-30");

  const future = await run({ host: hostOne, at: "2999-01-01" });

  expect(future.isError).toBe(true);
  expect(resultText(future)).toContain("is in the future");

  const none = await run({ host: hostEmpty, at: "2026-11-01" });

  expect(none.isError).toBe(true);
  expect(resultText(none)).toContain("has no package inventory recorded yet");
});

test("a host whose packages were never read has no counts, now or at a past time", async () => {
  const now = await read({ host: hostBare });

  expect(names(now)).toEqual([BETA]);
  expect(now.packages[0].vulnerabilities).toBeNull();
  expect(resultText(await run({ host: hostBare }))).toContain("Missing or out-of-date data");
});

test("the filters match exactly: the query by name, the ecosystem, and both together", async () => {
  expect(names(await read({ host: hostOne, query: ALPHA.toUpperCase() }))).toEqual([ALPHA]);
  expect((await read({ host: hostOne, query: "nothing-matches" })).total).toBe(0);
  expect((await read({ host: hostOne, ecosystem: "npm" })).total).toBe(0);
  expect(names(await read({ host: hostOne, ecosystem: "deb", query: BETA }))).toEqual([BETA]);
  expect(names(await read({ host: hostOne, at: "2026-10-05", query: DELTA }))).toEqual([DELTA]);
});

test("a host with more packages than one page pages with no row missed or repeated", async () => {
  const expected = Array.from({ length: 120 }, (_, i) => `big${tag}${String(i).padStart(3, "0")}`);
  const seen: string[] = [];
  let cursor: string | null = null;

  do {
    const out: Out = await read({ host: hostBig, limit: 25, ...(cursor ? { cursor } : {}) });

    seen.push(...names(out));
    cursor = out.next_cursor;
  } while (cursor);

  expect(seen).toEqual(expected);
  expect(new Set(seen).size).toBe(120);
});

test("an image's list: matched packages with their severities, and the unmatched ones", async () => {
  const out = await read({ image: imageId });

  expect(names(out)).toEqual([ALPHA, BETA, GAMMA]);
  expect(out.total).toBe(3);
  expect(out.image_packages).toBe(3);
  expect(out.packages[0]).toMatchObject({
    match_status: "vulnerable",
    vulnerabilities: {
      basis: "image_matches",
      count: 2,
      top_severity: "critical",
      by_severity: { critical: 1, no_severity: 1 },
    },
  });
  expect(out.packages[1]).toMatchObject({
    match_status: "no_known_vulnerabilities",
    vulnerabilities: { count: 0, by_severity: { critical: 0, no_severity: 0 } },
  });
  expect(out.packages[2]).toMatchObject({ match_status: "pending", vulnerabilities: null });
});

test("a filter that matches nothing says how many packages the image has", async () => {
  const out = await read({ image: imageId, query: "nothing-matches" });

  expect(out.total).toBe(0);
  expect(out.image_packages).toBe(3);
  expect(resultText(await run({ image: imageId, query: "nothing-matches" }))).toContain(
    "has 3 packages, and none match these filters",
  );
  expect((await read({ image: imageId, ecosystem: "npm" })).total).toBe(0);
});

async function find(args: Record<string, unknown>) {
  const tool = MCP_TOOLS.find((t) => t.name === "find_package")!;
  const res = await tool.call(args, ctx, testDeps().deps);

  return res.structuredContent as Record<string, any>;
}

test("find_package counts a vulnerable host or image once, on every page", async () => {
  const pair = name("pair");

  // One source package with two binaries, so a host with both matches twice.
  for (const binary of ["one", "two"]) {
    software[pair + binary] = await one(
      `INSERT INTO software_versions (ecosystem, distro, release, name, version, arch, source_name,
                                      matcher_version)
       VALUES ('deb', 'ubuntu', 'noble', $1, '1.0', 'amd64', $2, 1) RETURNING id`,
      pair + binary,
      pair,
    );
    await range(hostOne, pair + binary, "2026-10-01T00:00:00Z", null);
    await range(hostBig, pair + binary, "2026-10-01T00:00:00Z", null);
    await finding(hostOne, pair + binary, "CVE-2026-71" + binary, "critical");
  }

  const counts = { hosts: 2, vulnerable_hosts: 1, images: 0, vulnerable_images: 0, total: 4 };
  const first = await find({ name: pair, limit: 1 });

  expect(first).toMatchObject(counts);
  expect(first.matches).toHaveLength(1);
  expect(await find({ name: pair, limit: 1, cursor: first.next_cursor })).toMatchObject(counts);

  // Alpha is vulnerable in the image; beta is there and isn't.
  expect(await find({ name: ALPHA, kind: "image" })).toMatchObject({
    images: 1,
    vulnerable_images: 1,
  });
  expect(await find({ name: BETA, kind: "image" })).toMatchObject({
    images: 1,
    vulnerable_images: 0,
  });
});

// A matched package in a release; bionic is out of support, so not assessed.
async function packageIn(release: "noble" | "bionic", binary: string, source: string) {
  software[binary] = await one(
    `INSERT INTO software_versions (ecosystem, distro, release, name, version, arch, source_name,
                                    matcher_version)
     VALUES ('deb', 'ubuntu', $1, $2, '1.0', 'amd64', $3, 1) RETURNING id`,
    release,
    binary,
    source,
  );
}

test("find_package counts hosts that aren't assessed apart, and no archived host", async () => {
  const src = name("split");
  const [noble, bionic] = [src + "noble", src + "bionic"];
  const since = "2026-10-01T00:00:00Z";
  const ws = ctx.viewer.workspaceId;

  await packageIn("noble", noble, src);
  await packageIn("bionic", bionic, src);

  const clean = await host(ws, "split-clean");
  const vulnerable = await host(ws, "split-vulnerable");
  const unassessed = await host(ws, "split-unassessed");
  // One install with findings and one not assessed: vulnerable, and only that.
  const both = await host(ws, "split-both");
  // One install without findings and one not assessed: not known.
  const partly = await host(ws, "split-partly");

  for (const h of [clean, vulnerable, both, partly]) await range(h, noble, since, null);

  for (const h of [unassessed, both, partly]) await range(h, bionic, since, null);

  await finding(vulnerable, noble, "CVE-2026-7201", "critical");
  await finding(both, noble, "CVE-2026-7201", "critical");

  const counts = { hosts: 5, vulnerable_hosts: 2, unassessed_hosts: 2, total: 7 };

  expect(await find({ name: src })).toMatchObject(counts);

  // Archived hosts of both kinds change nothing.
  const archivedVulnerable = await host(ws, "split-archived-1");
  const archivedUnassessed = await host(ws, "split-archived-2");

  await range(archivedVulnerable, noble, since, null);
  await finding(archivedVulnerable, noble, "CVE-2026-7201", "critical");
  await range(archivedUnassessed, bionic, since, null);
  expect(await find({ name: src })).toMatchObject({
    hosts: 7,
    vulnerable_hosts: 3,
    unassessed_hosts: 3,
  });
  await testPool.query(`UPDATE hosts SET archived_at = now() WHERE id = ANY($1::uuid[])`, [
    [archivedVulnerable, archivedUnassessed],
  ]);

  const out = await find({ name: src });

  expect(out).toMatchObject(counts);
  expect(out.matches.map((m: any) => m.host.hostname)).not.toContain("split-archived-1");
  expect(out.matches.map((m: any) => m.host.hostname)).not.toContain("split-archived-2");
});

// An image on a host with these packages; scored unless the matcher hasn't run.
async function imageWith(hostId: string, packages: string[], scored: boolean) {
  const image = "sha256:" + randomUUID().replaceAll("-", "");

  images.push(image);
  await testPool.query(
    `INSERT INTO container_images (image_id, os, arch, variant) VALUES ($1, 'linux', 'amd64', '')`,
    [image],
  );
  await testPool.query(
    `INSERT INTO host_images (host_id, image_id, os, arch, variant, repo_tags, row_key, row_hash,
                              detail_hash, live_hash, first_seen_at)
     VALUES ($1, $2, 'linux', 'amd64', '', ARRAY['acme/' || $2], $2, $2, $2, $2, now())`,
    [hostId, image],
  );

  const sbom = await one(
    `INSERT INTO image_sbom_state (image_id, os, arch, variant, status, source, generated_at)
     VALUES ($1, 'linux', 'amd64', '', 'ok', 'attestation', now()) RETURNING id`,
    image,
  );

  await testPool.query(
    `INSERT INTO image_software (sbom_id, software_id) SELECT $1, unnest($2::bigint[])`,
    [sbom, packages.map((p) => software[p])],
  );

  if (scored)
    await testPool.query(
      `INSERT INTO image_sbom_scores (sbom_id, package_count, not_assessed_count, vuln_count,
                                      matcher_version)
       VALUES ($1, $2, 0, 0, 1)`,
      [sbom, packages.length],
    );

  return sbom;
}

async function imageVuln(sbom: string, binary: string) {
  await testPool.query(
    `INSERT INTO image_sbom_vulns (sbom_id, source_package, vuln_key, ecosystem, installed_version,
                                   packages, software_ids, severity, severity_rank, severity_key)
     VALUES ($1, 'src-' || $2, 'CVE-2026-7301', 'deb', '1.0', ARRAY[$2], ARRAY[$3::bigint],
             'critical', 5, 500)`,
    [sbom, binary, software[binary]],
  );
}

test("find_package counts images that aren't assessed apart", async () => {
  const src = name("layer");
  const [noble, bionic] = [src + "noble", src + "bionic"];

  await packageIn("noble", noble, src);
  await packageIn("bionic", bionic, src);

  await imageWith(hostBig, [noble], true);
  await imageVuln(await imageWith(hostBig, [noble], true), noble);
  // Not scored yet, an unsupported release, and one vulnerable either way.
  await imageWith(hostBig, [noble], false);
  await imageWith(hostBig, [bionic], true);
  await imageVuln(await imageWith(hostBig, [noble, bionic], true), noble);

  expect(await find({ name: src, kind: "image" })).toMatchObject({
    hosts: 0,
    unassessed_hosts: 0,
    images: 5,
    vulnerable_images: 2,
    unassessed_images: 2,
    total: 6,
  });
});

test("find_package counts nothing of another organization", async () => {
  const src = name("tenant");
  const [noble, bionic] = [src + "noble", src + "bionic"];
  const since = "2026-10-01T00:00:00Z";

  await packageIn("noble", noble, src);
  await packageIn("bionic", bionic, src);

  const { id: otherWorkspace, slug } = await createWorkspace();
  const otherVulnerable = await host(otherWorkspace, "other-vulnerable");
  const otherUnassessed = await host(otherWorkspace, "other-unassessed");

  await range(otherVulnerable, noble, since, null);
  await finding(otherVulnerable, noble, "CVE-2026-7401", "critical");
  await range(otherUnassessed, bionic, since, null);
  await imageVuln(await imageWith(otherVulnerable, [noble], true), noble);
  await imageWith(otherUnassessed, [bionic], true);

  expect(await find({ name: src })).toMatchObject({
    hosts: 0,
    vulnerable_hosts: 0,
    unassessed_hosts: 0,
    images: 0,
    vulnerable_images: 0,
    unassessed_images: 0,
    total: 0,
    matches: [],
  });

  // The same package on a host of this one: its own counts only.
  await range(await host(ctx.viewer.workspaceId, "tenant-own"), noble, since, null);
  expect(await find({ name: src })).toMatchObject({
    hosts: 1,
    vulnerable_hosts: 0,
    unassessed_hosts: 0,
    images: 0,
    total: 1,
  });

  // The other organization does see its own.
  const tool = MCP_TOOLS.find((t) => t.name === "find_package")!;
  const res = await tool.call(
    { name: src },
    { ...ctx, viewer: { ...ctx.viewer, workspaceId: otherWorkspace, slug } },
    testDeps().deps,
  );

  expect(res.structuredContent).toMatchObject({
    hosts: 2,
    vulnerable_hosts: 1,
    unassessed_hosts: 1,
    images: 2,
    vulnerable_images: 1,
    unassessed_images: 1,
    total: 4,
  });
});
