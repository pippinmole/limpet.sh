// getImageList (list_images) against a real database: an image inspected on
// a host, one not inspected on its hosts (listed with a null platform, last),
// digests, creation time and labels, the host filter (archived only when
// named), and what stays out (other workspaces).
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, expect, test } from "bun:test";

import { cleanup, createWorkspace, testPool } from "./harness";

// After the harness has pointed the app's pool at the test database.
const { getImageList } = await import("@/lib/queries-image-list");

const tag = randomUUID().slice(0, 8);
const A = `sha256:a${tag}`.padEnd(71, "0");
const B = `sha256:b${tag}`.padEnd(71, "0");
const C = `sha256:c${tag}`.padEnd(71, "0");
let ws: string;
let web: string;
let gone: string;
let web2: string;
const E = `sha256:e${tag}`.padEnd(71, "0");
const F = `sha256:f${tag}`.padEnd(71, "0");

const one = async (sql: string, ...args: unknown[]): Promise<string> =>
  (await testPool.query<{ id: string }>(sql, args)).rows[0].id;

async function host(workspaceId: string, hostname: string, archived: boolean) {
  return one(
    `INSERT INTO hosts (workspace_id, hostname, last_seen_at, archived_at)
     VALUES ($1, $2, now(), CASE WHEN $3 THEN now() END) RETURNING id`,
    workspaceId,
    hostname,
    archived,
  );
}

async function hostImage(
  hostId: string,
  imageId: string,
  platform: string | null,
  tags: string[],
  digests: string[],
) {
  // Never inspected: os, arch and variant NULL; inspected: variant '' when none.
  const [os, arch, variant] = platform ? [...platform.split("/"), ""] : [null, null, null];

  await testPool.query(
    `INSERT INTO host_images (host_id, image_id, os, arch, variant, repo_tags, repo_digests,
                              row_key, row_hash, detail_hash, live_hash, first_seen_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $2, $2, $2, $2, now())`,
    [hostId, imageId, os, arch, variant, tags, digests],
  );
}

beforeAll(async () => {
  ws = (await createWorkspace()).id;
  web = await host(ws, "web-01", false);
  gone = await host(ws, "gone-01", true);
  web2 = await host(ws, "web-02", false);

  await testPool.query(
    `INSERT INTO container_images (image_id, os, arch, variant, created, labels)
     VALUES ($1, 'linux', 'amd64', '', '2026-10-01T08:00:00Z',
             '{"org.opencontainers.image.version": "1.2"}'),
            ($2, 'linux', 'arm64', '', NULL, '{}'),
            ($3, 'linux', 'amd64', '', NULL, '{}')`,
    [A, C, E],
  );

  // A: inspected on both hosts; C: only on the archived one; B: on web-01 only, never inspected.
  await hostImage(web, A, "linux/amd64", ["acme/a:1"], ["acme/a@sha256:d1"]);
  await hostImage(gone, A, "linux/amd64", ["acme/a:1"], []);
  await hostImage(gone, C, "linux/arm64", ["acme/c:1"], []);
  await hostImage(web, B, null, ["acme/b:1"], []);
  // E: inspected on web-01 only, never on web-02. F: never inspected, and its
  // name sorts before E's, so it must still come after the inspected images.
  await hostImage(web, E, "linux/amd64", ["acme/e:1"], []);
  await hostImage(web2, E, null, ["acme/e:1"], []);
  await hostImage(web, F, null, ["acme/0-f:1"], []);

  // One open finding for A on web-01, two on the archived gone-01.
  await testPool.query(
    `INSERT INTO findings (host_id, kind, dedup_key, vuln_key, source_package, packages,
                           installed_version, severity, severity_rank, severity_key, status,
                           image_id, image_os, image_arch, image_variant)
     VALUES ($1, 'vulnerable_image', 'img-web', 'CVE-2026-0500', 'src', ARRAY['pkg'], '1.0-1',
             'critical', 5, 500, 'open', $3, 'linux', 'amd64', ''),
            ($2, 'vulnerable_image', 'img-gone-1', 'CVE-2026-0500', 'src', ARRAY['pkg'], '1.0-1',
             'critical', 5, 500, 'open', $3, 'linux', 'amd64', ''),
            ($2, 'vulnerable_image', 'img-gone-2', 'CVE-2026-0501', 'src', ARRAY['pkg'], '1.0-1',
             'critical', 5, 500, 'open', $3, 'linux', 'amd64', '')`,
    [web, gone, A],
  );
});

afterAll(async () => {
  await cleanup();
});

test("an inspected image carries its digests, creation time and labels", async () => {
  const { rows, total } = await getImageList(ws, { q: null, hostId: null, limit: 10, offset: 0 });

  expect(total).toBe(5);
  expect(rows.find((r) => r.imageId === A)).toMatchObject({
    platform: { os: "linux", arch: "amd64", variant: "" },
    refs: ["acme/a:1", "acme/a@sha256:d1"],
    digests: ["acme/a@sha256:d1"],
    created: "2026-10-01T08:00:00.000Z",
    labels: { "org.opencontainers.image.version": "1.2" },
  });
  expect(rows.find((r) => r.imageId === A)?.hosts.map((h) => [h.hostId, h.hostname])).toEqual([
    [web, "web-01"],
  ]);
});

test("an image inspected on one host only keeps the platform unknown on the other", async () => {
  const { rows } = await getImageList(ws, { q: null, hostId: null, limit: 10, offset: 0 });
  const e = rows.filter((r) => r.imageId === E);

  expect(e).toHaveLength(2);
  expect(e.find((r) => r.platform !== null)).toMatchObject({
    platform: { os: "linux", arch: "amd64", variant: "" },
    hosts: [expect.objectContaining({ hostId: web })],
  });
  expect(e.find((r) => r.platform === null)).toMatchObject({
    platform: null,
    score: null,
    labels: {},
    created: null,
    hosts: [expect.objectContaining({ hostId: web2 })],
  });
});

test("uninspected images come after every inspected one, whatever their names", async () => {
  const { rows } = await getImageList(ws, { q: null, hostId: null, limit: 10, offset: 0 });
  const ids = rows.map((r) => r.imageId);

  expect(ids.slice(0, 2).sort()).toEqual([A, E].sort());
  expect(ids.slice(2)).toEqual([F, B, E]);
});

test("an image not inspected on its hosts is listed last, with no platform", async () => {
  const { rows } = await getImageList(ws, { q: null, hostId: null, limit: 10, offset: 0 });

  expect(rows.at(-2)).toMatchObject({
    imageId: B,
    platform: null,
    refs: ["acme/b:1"],
    digests: [],
    created: null,
    labels: {},
    score: null,
  });
});

test("a host filter lists that host's images, archived or not; no filter leaves archived out", async () => {
  const named = await getImageList(ws, { q: null, hostId: gone, limit: 10, offset: 0 });

  expect(named.rows.map((r) => r.imageId).sort()).toEqual([A, C].sort());
  const all = await getImageList(ws, { q: null, hostId: null, limit: 10, offset: 0 });

  expect(all.rows.map((r) => r.imageId)).not.toContain(C);
});

test("open findings count only the hosts the filter covers", async () => {
  const named = await getImageList(ws, { q: null, hostId: gone, limit: 10, offset: 0 });

  expect(named.rows.find((r) => r.imageId === A)?.openFindings).toBe(2);
  const all = await getImageList(ws, { q: null, hostId: null, limit: 10, offset: 0 });

  expect(all.rows.find((r) => r.imageId === A)?.openFindings).toBe(1);
});

test("other workspaces' images never show", async () => {
  const other = (await createWorkspace()).id;
  const { rows, total } = await getImageList(other, {
    q: null,
    hostId: null,
    limit: 10,
    offset: 0,
  });

  expect(total).toBe(0);
  expect(rows).toEqual([]);
});

test("one image id on two platforms is two images, each with its own hosts and data", async () => {
  const two = (await createWorkspace()).id;
  const D = `sha256:d${tag}`.padEnd(71, "0");
  const amd = await host(two, "amd-01", false);
  const arm = await host(two, "arm-01", false);
  const unread = await host(two, "unread-01", false);

  await testPool.query(
    `INSERT INTO container_images (image_id, os, arch, variant, created, labels)
     VALUES ($1, 'linux', 'amd64', '', '2026-10-01T08:00:00Z',
             '{"org.opencontainers.image.version": "amd"}'),
            ($1, 'linux', 'arm64', '', '2026-10-02T08:00:00Z',
             '{"org.opencontainers.image.version": "arm"}')`,
    [D],
  );
  await hostImage(amd, D, "linux/amd64", ["acme/d:amd"], ["acme/d@sha256:d1"]);
  await hostImage(arm, D, "linux/arm64", ["acme/d:arm"], ["acme/d@sha256:d2"]);
  await hostImage(unread, D, null, ["acme/d:new"], []);
  await testPool.query(
    `INSERT INTO findings (host_id, kind, dedup_key, vuln_key, source_package, packages,
                           installed_version, severity, severity_rank, severity_key, status,
                           image_id, image_os, image_arch, image_variant)
     VALUES ($1, 'vulnerable_image', 'img-arm', 'CVE-2026-0500', 'src', ARRAY['pkg'], '1.0-1',
             'critical', 5, 500, 'open', $2, 'linux', 'arm64', '')`,
    [arm, D],
  );

  const { rows, total } = await getImageList(two, { q: null, hostId: null, limit: 10, offset: 0 });

  expect(total).toBe(3);
  expect(
    rows.map((r) => ({
      id: r.imageId,
      arch: r.platform?.arch ?? null,
      refs: r.refs,
      digests: r.digests,
      created: r.created,
      labels: r.labels,
      openFindings: r.openFindings,
      hosts: r.hosts.map((h) => h.hostname),
    })),
  ).toEqual([
    {
      id: D,
      arch: "amd64",
      refs: ["acme/d:amd", "acme/d@sha256:d1"],
      digests: ["acme/d@sha256:d1"],
      created: "2026-10-01T08:00:00.000Z",
      labels: { "org.opencontainers.image.version": "amd" },
      openFindings: 0,
      hosts: ["amd-01"],
    },
    {
      id: D,
      arch: "arm64",
      refs: ["acme/d:arm", "acme/d@sha256:d2"],
      digests: ["acme/d@sha256:d2"],
      created: "2026-10-02T08:00:00.000Z",
      labels: { "org.opencontainers.image.version": "arm" },
      openFindings: 1,
      hosts: ["arm-01"],
    },
    {
      id: D,
      arch: null,
      refs: ["acme/d:new"],
      digests: [],
      created: null,
      labels: {},
      openFindings: 0,
      hosts: ["unread-01"],
    },
  ]);
});
