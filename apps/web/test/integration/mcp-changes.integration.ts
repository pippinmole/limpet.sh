// list_changes against a real database: how the validity ranges of packages,
// containers and images become one item per change.
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";

import type { ToolContext } from "@/lib/mcp/tool";

import { cleanup, createWorkspace, testPool } from "./harness";

// After the harness has pointed the app's pool at the test database.
const { listChanges } = await import("@/lib/mcp/tools/changes");
const { resultText, testDeps, testViewer } = await import("@/lib/mcp/test-utils");

const tag = randomUUID().slice(0, 8);

let workspaceId: string;
let ctx: ToolContext;

// Hours and minutes before now, with microseconds that a Date would lose.
const BASE = Date.now();
const ago = (hours: number, minutes = 0) =>
  new Date(BASE - (hours * 60 + minutes) * 60_000).toISOString().replace("Z", "417Z");

// Older than the default window, so it isn't a first inventory in it.
const OLD = ago(24 * 30);

type Value = { text: string };
type Item = {
  kind: string;
  change: string;
  at: string;
  first_at: string;
  times: number;
  host: { hostname: string };
  name: Value | null;
  count: number | null;
  ecosystem: string | null;
  architectures: string[] | null;
  compose_project: Value | null;
  differences: { field: string; before: Value[]; after: Value[] }[];
  dashboard_url: string;
  unchecked_since: string | null;
};
type Gap = { host: { hostname: string }; kinds: string[]; from: string | null; to: string | null };
type Out = {
  window_gaps: Gap[];
  changes: Item[];
  total: number;
  next_cursor: string | null;
  since: string;
  until: string;
};

beforeAll(async () => {
  const ws = await createWorkspace();

  workspaceId = ws.id;
  ctx = {
    viewer: { ...testViewer, workspaceId, slug: ws.slug },
    dashboardUrl: (p) => `https://limpet.example.com/dashboard/${ws.slug}${p}`,
  };
});

beforeEach(() => testPool.query("DELETE FROM hosts WHERE workspace_id = $1", [workspaceId]));

afterAll(async () => {
  await cleanup();
  await testPool.query("DELETE FROM software_versions WHERE release = $1", [tag]);
  await testPool.query("DELETE FROM software_versions WHERE release = $1", [tag + "-next"]);
});

const addHost = async (hostname: string, archived = false, ws = workspaceId): Promise<string> =>
  (
    await testPool.query<{ id: string }>(
      `INSERT INTO hosts (workspace_id, hostname, last_seen_at, archived_at)
       VALUES ($1, $2, now(), CASE WHEN $3 THEN now() END) RETURNING id`,
      [ws, hostname, archived],
    )
  ).rows[0].id;

async function addPackage(
  host: string,
  name: string,
  version: string,
  from: string,
  to: string | null = null,
  { arch = "amd64", release = tag, ecosystem = "deb" } = {},
) {
  await testPool.query(
    `WITH sv AS (
       INSERT INTO software_versions (ecosystem, distro, release, name, version, arch)
       VALUES ($1, 'ubuntu', $2, $3, $4, $5)
       ON CONFLICT ON CONSTRAINT software_versions_key DO UPDATE SET name = excluded.name
       RETURNING id)
     INSERT INTO host_software (host_id, software_id, first_seen_at, removed_at)
     SELECT $6, id, $7, $8 FROM sv`,
    [ecosystem, release, name, version, arch, host, from, to],
  );
}

type Container = {
  id?: string;
  name?: string;
  image?: string;
  imageId?: string;
  state?: string;
  project?: string;
  service?: string;
  swarm?: string;
  ports?: object[] | null;
  restart?: string | null;
};

async function addContainer(host: string, from: string, to: string | null, c: Container = {}) {
  const id = c.id ?? "c1";

  await testPool.query(
    `INSERT INTO host_containers (host_id, container_id, name, image, image_id, state, compose_project,
                                  compose_service, swarm_service_name, ports, networks, privileged,
                                  restart_policy, mounts, row_key, row_hash, detail_hash, live_hash,
                                  first_seen_at, removed_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, '{bridge}', false, $11, '[]', $2, 'x', 'x', 'x',
             $12, $13)`,
    [
      host,
      id,
      c.name ?? "web",
      c.image ?? "acme/web:1",
      c.imageId ?? "sha256:one",
      c.state ?? "running",
      c.project ?? null,
      c.service ?? null,
      c.swarm ?? null,
      c.ports === null ? null : JSON.stringify(c.ports ?? []),
      c.restart === undefined ? "always" : c.restart,
      from,
      to,
    ],
  );
}

async function addImage(
  host: string,
  imageId: string,
  tags: string[],
  from: string,
  to: string | null = null,
  digests: string[] = [],
) {
  await testPool.query(
    `INSERT INTO host_images (host_id, image_id, repo_tags, repo_digests, row_key, row_hash, detail_hash,
                              live_hash, first_seen_at, removed_at)
     VALUES ($1, $2, $3, $4, $2, 'x', 'x', 'x', $5, $6)`,
    [host, imageId, tags, digests, from, to],
  );
}

const ALL_OK = ["deb_packages", "docker_containers", "docker_images"];

// One push at each time, with these collectors ok and the others failed, and
// what ingest keeps of the newest one.
// `ahead`: how far the host's clock is ahead, which only collected_at shows.
async function addPushes(
  host: string,
  times: string[],
  ok = ALL_OK,
  agent: string | null = null,
  ahead = "0",
) {
  const status = Object.fromEntries(
    ALL_OK.map((c) => [c, { status: ok.includes(c) ? "ok" : "error" }]),
  );

  await testPool.query(
    `INSERT INTO snapshots (host_id, schema_version, collected_at, received_at, os_id, os_version_id,
                            collector_status, agent_id)
     SELECT $1, 1, t + $5::interval, t, 'ubuntu', '24.04', $3, $4 FROM unnest($2::timestamptz[]) t`,
    [host, times, status, agent, ahead],
  );

  if (ok.includes("deb_packages"))
    await testPool.query(
      `INSERT INTO host_inventory_state (host_id, ecosystem, confirmed_at, changed_at)
       SELECT $1, 'deb', max(t), max(t) FROM unnest($2::timestamptz[]) t
       ON CONFLICT (host_id, ecosystem) DO UPDATE
         SET confirmed_at = greatest(host_inventory_state.confirmed_at, excluded.confirmed_at)`,
      [host, times],
    );

  for (const kind of ["containers", "images"])
    if (ok.includes(`docker_${kind}`))
      await testPool.query(
        `INSERT INTO host_fact_state (host_id, kind, set_hash, confirmed_at, changed_at)
         SELECT $1, $2, 'x', max(t), max(t) FROM unnest($3::timestamptz[]) t
         ON CONFLICT (host_id, kind) DO UPDATE
           SET confirmed_at = greatest(host_fact_state.confirmed_at, excluded.confirmed_at)`,
        [host, `${kind}:docker`, times],
      );
}

// Every quarter of an hour, the oldest first, both ends included.
const pushes = (fromHours: number, toHours: number) =>
  Array.from({ length: (fromHours - toHours) * 4 + 1 }, (_, i) => ago(fromHours, -15 * i));

async function call(args: Record<string, unknown> = {}) {
  const res = await listChanges.call({ limit: 100, ...args }, ctx, testDeps().deps);

  if (res.isError) throw new Error(resultText(res));

  return { out: res.structuredContent as Out, text: resultText(res) };
}

// An item without what every one has: [change, name, differences].
const short = (i: Item) => [
  i.change,
  i.name?.text ?? null,
  Object.fromEntries(
    i.differences.map((d) => [d.field, [d.before.map((v) => v.text), d.after.map((v) => v.text)]]),
  ),
];

const changes = async (args?: Record<string, unknown>) => (await call(args)).out.changes.map(short);

test("packages: added, removed, and an upgrade as one item with both versions", async () => {
  const host = await addHost("web-01");

  await addPackage(host, "bash", "5.1", OLD);
  await addPackage(host, "openssl", "3.0.1", OLD, ago(5));
  await addPackage(host, "openssl", "3.0.2", ago(5));
  await addPackage(host, "telnet", "0.17", OLD, ago(4));
  await addPackage(host, "curl", "8.5", ago(3));
  const { out, text } = await call();

  expect(out.changes.map(short)).toEqual([
    ["added", "curl", { version: [[], ["8.5"]] }],
    ["removed", "telnet", { version: [["0.17"], []] }],
    ["changed", "openssl", { version: [["3.0.1"], ["3.0.2"]] }],
  ]);
  expect(out.total).toBe(3);
  expect(out.changes[2]).toMatchObject({
    kind: "packages",
    at: ago(5),
    first_at: ago(5),
    times: 1,
    count: null,
    ecosystem: "deb",
    architectures: ["amd64"],
    dashboard_url: expect.stringContaining(`/hosts/${host}/history`),
  });
  expect(text).toContain(`package "openssl" [amd64] changed on web-01: version "3.0.1" -> "3.0.2"`);
});

test("packages: several versions side by side, two architectures, a new OS release", async () => {
  const host = await addHost("web-01");

  // The oldest of three kernels goes when the fourth comes.
  await addPackage(host, "kernel", "1", OLD, ago(5));
  await addPackage(host, "kernel", "2", OLD);
  await addPackage(host, "kernel", "3", OLD);
  await addPackage(host, "kernel", "4", ago(5));
  // Both architectures in one push are one upgrade.
  await addPackage(host, "libc6", "1", OLD, ago(4));
  await addPackage(host, "libc6", "1", OLD, ago(4), { arch: "i386" });
  await addPackage(host, "libc6", "2", ago(4));
  await addPackage(host, "libc6", "2", ago(4), null, { arch: "i386" });
  await addPackage(host, "doc", "1", OLD, ago(3), { arch: "all" });
  await addPackage(host, "doc", "1", ago(3));
  // Listed for another release in the same version.
  await addPackage(host, "same", "1", OLD, ago(2));
  await addPackage(host, "same", "1", ago(2), null, { release: tag + "-next" });

  expect(await changes()).toEqual([
    ["changed", "doc", { architecture: [["all"], ["amd64"]] }],
    ["changed", "libc6", { version: [["1"], ["2"]] }],
    ["changed", "kernel", { version: [["1"], ["4"]] }],
  ]);
});

test("a host's first inventory is one item per kind, with a count", async () => {
  const host = await addHost("new-01");

  for (let i = 0; i < 30; i++) {
    await addPackage(host, `pkg${i}`, "1", ago(5));
    await addContainer(host, ago(5), null, { id: `c${i}`, name: `c${i}` });
    await addImage(host, `sha256:${i}`, [`acme/${i}:1`], ago(5));
  }

  await addPackage(host, "curl", "8.5", ago(3));
  await addContainer(host, ago(2), null, { id: "later", name: "later" });
  await addImage(host, "sha256:later", ["acme/later:1"], ago(1));
  const { out, text } = await call();

  expect(out.changes.slice(0, 3).map(short)).toEqual([
    ["added", "acme/later:1", { image_id: [[], ["sha256:later"]] }],
    [
      "added",
      "later",
      { image: [[], ["acme/web:1"]], image_id: [[], ["sha256:one"]], state: [[], ["running"]] },
    ],
    ["added", "curl", { version: [[], ["8.5"]] }],
  ]);
  expect(
    out.changes
      .slice(3)
      .map((i) => [i.kind, i.change, i.name, i.count])
      .toSorted(),
  ).toEqual([
    ["containers", "first_inventory", null, 30],
    ["images", "first_inventory", null, 30],
    ["packages", "first_inventory", null, 30],
  ]);
  expect(out.total).toBe(6);
  expect(text).toContain("first list of deb packages on new-01: 30");
});

test("the first container or image after an empty list is an addition", async () => {
  const host = await addHost("web-01");

  await testPool.query(
    `INSERT INTO snapshots (host_id, schema_version, collected_at, received_at, os_id, os_version_id,
                            collector_status)
     VALUES ($1, 1, $2, $2, 'ubuntu', '24.04', '{"docker_containers":{"status":"ok"},"docker_images":{"status":"ok"}}')`,
    [host, ago(9)],
  );
  await addContainer(host, ago(5), null);
  await addImage(host, "sha256:one", ["acme/web:1"], ago(5));

  expect((await call()).out.changes.map((i) => [i.kind, i.change]).toSorted()).toEqual([
    ["containers", "added"],
    ["images", "added"],
  ]);
});

test("containers: added, removed, and a recreation with a new image as one item", async () => {
  const host = await addHost("web-01");
  const web = { project: "shop", service: "web" };

  await addContainer(host, OLD, ago(5), { ...web, id: "a", name: "shop-web-1" });
  await addContainer(host, ago(5), null, {
    ...web,
    id: "b",
    name: "shop-web-1",
    image: "acme/web:2",
    imageId: "sha256:two",
  });
  // The same service name in another project is another service.
  await addContainer(host, OLD, null, { ...web, project: "blog", id: "x", name: "blog-web-1" });
  await addContainer(host, OLD, ago(4), { id: "old", name: "old" });
  await addContainer(host, ago(3), null, { id: "new", name: "new", state: "created" });
  const { out, text } = await call({ kinds: ["containers"] });
  const image = (side: 0 | 1) => ({
    image: side ? [[], ["acme/web:1"]] : [["acme/web:1"], []],
    image_id: side ? [[], ["sha256:one"]] : [["sha256:one"], []],
  });

  expect(out.changes.map(short)).toEqual([
    ["added", "new", { ...image(1), state: [[], ["created"]] }],
    ["removed", "old", { ...image(0), state: [["running"], []] }],
    [
      "changed",
      "web",
      {
        image: [["acme/web:1"], ["acme/web:2"]],
        image_id: [["sha256:one"], ["sha256:two"]],
        state: [["running"], ["running"]],
      },
    ],
  ]);
  expect(out.changes[2].compose_project?.text).toBe("shop");
  expect(text).toContain(
    `container "web" (Compose project "shop") changed on web-01: image "acme/web:1" -> "acme/web:2"`,
  );
});

test("containers: one that a push didn't see is removed, then added with its new image", async () => {
  const host = await addHost("web-01");
  const two = { image: "acme/web:2", imageId: "sha256:two" };

  await addContainer(host, OLD, ago(5), { id: "a" });
  await addContainer(host, ago(4), null, { id: "b", ...two });
  // Back as it was, so it only went and came back.
  await addContainer(host, OLD, ago(3), { id: "c", name: "db" });
  await addContainer(host, ago(2), null, { id: "d", name: "db" });

  expect((await call()).out.changes.map((i) => [i.change, i.name?.text, i.times])).toEqual([
    ["changed", "db", 2],
    ["added", "web", 1],
    ["removed", "web", 1],
  ]);
});

test("a host that was silent in the window is a gap, also after it has recovered", async () => {
  const host = await addHost("web-01");
  const steady = await addHost("steady-01");

  await addPushes(host, [...pushes(60, 48), ...pushes(24, 0)]);
  await addPushes(steady, pushes(60, 0));
  await addPackage(host, "curl", "1", OLD, ago(24));
  await addPackage(host, "curl", "2", ago(24));
  await addPackage(host, "bash", "1", OLD, ago(23));
  await addPackage(steady, "curl", "1", OLD, ago(24));
  const gaps = async (args: Record<string, unknown>) =>
    (await call(args)).out.window_gaps.map((g) => [g.host.hostname, g.kinds, g.from, g.to]);
  const kinds = ["packages", "containers", "images"];

  // Only silence, with the last list from before it and none up to its end.
  const silent = await call({ since: ago(40), until: ago(30) });

  expect(silent.out.window_gaps).toMatchObject([
    { host: { hostname: "web-01" }, kinds, from: ago(48), to: null },
  ]);
  expect(silent.text).toContain("web-01: no list of packages, containers or images");
  expect(silent.text).toContain("in the data limpet.sh has");
  // Its end is the first list after it, where the changes show.
  expect(await gaps({ since: ago(50) })).toEqual([["web-01", kinds, ago(48), ago(24)]]);
  expect(await gaps({ since: ago(20) })).toEqual([]);
  expect(await gaps({ since: ago(50), host: "steady-01" })).toEqual([]);
  const { out } = await call({ since: ago(50), kinds: ["packages"] });

  expect(out.window_gaps[0].kinds).toEqual(["packages"]);
  expect(out.changes.map((i) => [i.host.hostname, i.name?.text, i.unchecked_since])).toEqual([
    ["web-01", "bash", null],
    ...out.changes
      .slice(1)
      .map((i) => [i.host.hostname, "curl", i.host.hostname === "web-01" ? ago(48) : null]),
  ]);
  expect(out.changes).toHaveLength(3);
});

test("a host whose clock is ahead has the same gaps, and changes after them", async () => {
  const host = await addHost("fast-01");
  // Ingest clamps the time of a range to its own clock, just before the
  // database sets received_at.
  const clamped = new Date(Date.parse(ago(24)) - 3).toISOString().replace("Z", "417Z");

  await addPushes(host, [...pushes(60, 48), ...pushes(24, 0)], ALL_OK, null, "5 hours");
  await addPackage(host, "curl", "1", OLD, clamped);
  await addPackage(host, "curl", "2", clamped);
  await addPackage(host, "bash", "1", OLD, ago(48));
  const gaps = async (args: Record<string, unknown>) =>
    (await call(args)).out.window_gaps.map((g) => [g.from, g.to]);
  const { out } = await call({ since: ago(50) });

  expect(out.window_gaps.map((g) => [g.from, g.to])).toEqual([[ago(48), ago(24)]]);
  expect(out.changes.map((i) => [i.name?.text, i.unchecked_since])).toEqual([
    ["curl", ago(48)],
    ["bash", null],
  ]);
  // Also when the window starts or ends in the gap, or between a list's two
  // times.
  expect(await gaps({ since: ago(45) })).toEqual([[ago(48), ago(24)]]);
  expect(await gaps({ since: ago(40), until: ago(30) })).toEqual([[ago(48), null]]);
  expect(await gaps({ since: ago(55), until: ago(50) })).toEqual([]);
  expect(await gaps({ since: ago(22), until: ago(20) })).toEqual([]);
  expect(await gaps({ since: ago(1) })).toEqual([]);
});

test("gaps are per kind, and go by the agent's interval", async () => {
  const docker = await addHost("docker-01");
  const daily = await addHost("daily-01");
  const fresh = await addHost("new-01");
  const other = await addHost("other-01", false, (await createWorkspace()).id);
  const gone = await addHost("gone-01", true);
  const { rows } = await testPool.query<{ id: string }>(
    `INSERT INTO agents (workspace_id, name, push_interval_seconds)
     VALUES ($1, 'daily', 86400) RETURNING id`,
    [workspaceId],
  );

  // Docker failed for a day while packages went on.
  await addPushes(docker, pushes(60, 40));
  await addPushes(docker, pushes(40, 15).slice(1, -1), ["deb_packages"]);
  await addPushes(docker, pushes(15, 0));
  await addPushes(daily, [ago(60), ago(36), ago(12)], ALL_OK, rows[0].id);
  // Docker was never read there: data_status says so.
  await addPushes(fresh, pushes(10, 0), ["deb_packages"]);
  await addPushes(other, [ago(60)]);
  await addPushes(gone, [ago(60)]);
  const { out, text } = await call({ since: ago(50) });

  expect(out.window_gaps.map((g) => [g.host.hostname, g.kinds, g.from, g.to])).toEqual([
    ["new-01", ["packages"], null, ago(10)],
    ["docker-01", ["containers", "images"], ago(40), ago(15)],
  ]);
  expect(text).toContain(`new-01: no list of packages before ${ago(10)}`);
  expect((await call({ since: ago(50), host: "gone-01" })).out.window_gaps).toMatchObject([
    { host: { hostname: "gone-01" }, from: ago(60), to: null },
  ]);
  // The end of the window is still to come.
  expect(
    (await call({ since: ago(50), until: ago(-72), host: "docker-01", kinds: ["packages"] })).out
      .window_gaps,
  ).toEqual([]);
});

test("a window of 31 days is allowed, a longer one isn't", async () => {
  const since = ago(24 * 31);

  await call({ since, until: ago(0) });
  const res = await listChanges.call({ since, until: ago(0, -1) }, ctx, testDeps().deps);

  expect(res.isError).toBe(true);
  expect(resultText(res)).toContain("at most 31 days");
});

test("containers: repeated starts and stops are one item, apart from a real change", async () => {
  const host = await addHost("web-01");
  let from = OLD;

  for (let i = 0; i < 20; i++) {
    const to = ago(5, -5 * i);

    await addContainer(host, from, to, { state: i % 2 ? "exited" : "running" });
    from = to;
  }

  await addContainer(host, from, ago(1), {});
  await addContainer(host, ago(1), null, { restart: "no" });
  const { out, text } = await call();

  expect(out.changes.map(short)).toEqual([
    ["changed", "web", { restart_policy: [["always"], ["no"]], state: [["running"], ["running"]] }],
    ["changed", "web", { state: [["running"], ["running"]] }],
  ]);
  expect(out.changes[1]).toMatchObject({ times: 20, first_at: ago(5), at: ago(5, -95) });
  expect(text).toContain("20 times since");
});

test("other organizations, archived hosts, kinds and times are left out", async () => {
  const web = await addHost("web-01");
  const gone = await addHost("gone-01", true);
  const other = await addHost("other-01", false, (await createWorkspace()).id);

  for (const host of [web, gone, other]) {
    await addPackage(host, "bash", "1", OLD);
    await addPackage(host, "curl", "1", ago(5));
    await addContainer(host, OLD, ago(4));
    await addImage(host, "sha256:one", ["acme/web:1"], OLD, ago(3));
  }

  const of = async (args: Record<string, unknown>) =>
    (await call(args)).out.changes.map((i) => `${i.host.hostname} ${i.kind}`);

  expect(await of({})).toEqual(["web-01 images", "web-01 containers", "web-01 packages"]);
  expect(await of({ kinds: ["packages"] })).toEqual(["web-01 packages"]);
  expect(await of({ kinds: ["images", "containers"] })).toEqual([
    "web-01 images",
    "web-01 containers",
  ]);
  expect(await of({ host: "gone-01", kinds: ["containers"] })).toEqual(["gone-01 containers"]);
  expect(await of({ since: ago(4, 30) })).toEqual(["web-01 images", "web-01 containers"]);
  expect(await of({ until: ago(3, 30) })).toEqual(["web-01 containers", "web-01 packages"]);
  expect(await of({ since: ago(3, 30).slice(0, 23) + "Z", until: ago(2) })).toEqual([
    "web-01 images",
  ]);
});

test("images: by tag, whatever the id", async () => {
  const host = await addHost("web-01");

  // A newer image takes the tag; the old one stays without any, then goes.
  await addImage(host, "sha256:one", ["acme/web:1", "acme/web:latest"], OLD, ago(5));
  await addImage(host, "sha256:one", ["<none>:<none>"], ago(5), ago(4));
  await addImage(host, "sha256:two", ["acme/web:1", "acme/web:latest"], ago(5));
  await addImage(host, "sha256:old", ["redis:7"], OLD, ago(3));
  await addImage(host, "sha256:pin", [], ago(2), null, ["nginx@sha256:abc"]);
  // One more tag, and a digest that became known.
  await addImage(host, "sha256:multi", ["app:1"], OLD, ago(1));
  await addImage(host, "sha256:multi", ["app:1", "app:stable"], ago(1), null, ["app@sha256:d"]);
  const items = await changes();

  expect(items.slice(0, 4)).toEqual([
    ["added", "app:stable", { image_id: [[], ["sha256:multi"]] }],
    ["added", "nginx@sha256:abc", { image_id: [[], ["sha256:pin"]] }],
    ["removed", "redis:7", { image_id: [["sha256:old"], []] }],
    ["removed", null, { image_id: [["sha256:one"], []] }],
  ]);
  expect(items.slice(4).toSorted()).toEqual([
    ["changed", "acme/web:1", { image_id: [["sha256:one"], ["sha256:two"]] }],
    ["changed", "acme/web:latest", { image_id: [["sha256:one"], ["sha256:two"]] }],
  ]);
});

test("paging through changes of one time, while new ones arrive", async () => {
  const hosts = [await addHost("web-01"), await addHost("web-02")];
  const at = ago(5);

  for (const host of hosts) {
    await addPackage(host, "base", "1", OLD);
    await addContainer(host, OLD, at, { id: "flap" });
    await addImage(host, "sha256:base", ["base:1"], OLD);
    await addImage(host, "sha256:new", ["new:1"], at);

    for (let i = 0; i < 5; i++) await addPackage(host, `pkg${i}`, "1", at);
  }

  const whole = (await call()).out;
  const seen: Item[] = [];
  const windows = new Set<string>();
  let cursor: string | undefined;

  do {
    const { out } = await call({ limit: 3, cursor });

    windows.add(`${out.since} ${out.until}`);
    expect(out.total).toBe(14);
    seen.push(...out.changes);
    cursor = out.next_cursor ?? undefined;
    // After the window the first page settled on.
    await addPackage(hosts[0], `late${seen.length}`, "1", new Date().toISOString());
  } while (cursor);

  expect(whole.changes).toHaveLength(14);
  expect(seen).toEqual(whole.changes);
  expect(windows.size).toBe(1);
});

test("since after until is a tool error, and a gap in the data is never 'none'", async () => {
  await addHost("unread-01");
  const { text } = await call();

  expect(text).toContain("unread-01: not_reported");
  expect(text).toContain("No changes of packages, containers or images seen");
  expect(text).toContain("in the data limpet.sh has");

  const res = await listChanges.call(
    { since: "2026-10-02", until: "2026-10-01" },
    ctx,
    testDeps().deps,
  );

  expect(res.isError).toBe(true);
  expect(resultText(res)).toContain("has to be before until");
});
