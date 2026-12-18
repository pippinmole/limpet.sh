// list_changes against a real database: how the validity ranges of every kind
// become one item per change.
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
  swarm_cluster_id: string | null;
  transport: string | null;
  rotating_ports: object | null;
  unknown: string[];
  name: Value | null;
  count: number | null;
  ecosystem: string | null;
  architectures: string[] | null;
  compose_project: Value | null;
  differences: { field: string; before: Value[]; after: Value[] }[];
  dashboard_url: string;
  unchecked_since: string | null;
};
type Gap = {
  host: { hostname: string };
  swarm_cluster_id: string | null;
  kinds: string[];
  transports: string[] | null;
  from: string | null;
  to: string | null;
};
type Out = {
  window_gaps: Gap[];
  host_swarm: string | null;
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

beforeEach(async () => {
  await testPool.query("DELETE FROM swarm_clusters WHERE workspace_id = $1", [workspaceId]);
  await testPool.query("DELETE FROM hosts WHERE workspace_id = $1", [workspaceId]);
});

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

type Service = {
  state?: string | null;
  mode?: string | null;
  user?: string | null;
  attrs?: object;
  description?: string | null;
};

const addService = (
  host: string,
  name: string,
  from: string,
  to: string | null = null,
  s: Service = {},
) =>
  testPool.query(
    `INSERT INTO host_services (host_id, manager, name, display_name, start_mode, state, run_as,
                                binary_path, attrs, row_key, row_hash, first_seen_at, removed_at)
     VALUES ($1, 'systemd', $2, $3, $4, $5, $6, '/usr/bin/x', $7, 'systemd/' || $2, 'x', $8, $9)`,
    [
      host,
      name,
      s.description ?? null,
      s.mode === undefined ? "auto" : s.mode,
      s.state === undefined ? "running" : s.state,
      s.user === undefined ? "root" : s.user,
      s.attrs ?? {},
      from,
      to,
    ],
  );

const addPort = (
  host: string,
  proto: "tcp" | "tcp6" | "udp",
  port: number,
  from: string,
  to: string | null = null,
  process: string | null = "svc",
) => {
  const addr = proto === "tcp6" ? "::" : "0.0.0.0";

  return testPool.query(
    `INSERT INTO host_listeners (host_id, transport, proto, local_addr, port, process_name, row_key,
                                 row_hash, first_seen_at, removed_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'x', $8, $9)`,
    [host, proto.slice(0, 3), proto, addr, port, process, `${proto} ${addr}:${port}`, from, to],
  );
};

const addUser = (
  host: string,
  name: string,
  from: string,
  to: string | null = null,
  { groups = [name], admin = false, uid = 1000 } = {},
) =>
  testPool.query(
    `INSERT INTO host_users (host_id, name, uid, gid, home, shell, groups, login_shell, admin,
                             row_key, row_hash, first_seen_at, removed_at)
     VALUES ($1, $2, $3, 1000, '/home/' || $2, '/bin/sh', $4, true, $5, $2, 'x', $6, $7)`,
    [host, name, uid, groups, admin, from, to],
  );

async function addSwarm(
  cluster: string,
  managers: string[],
  { since = OLD, confirmed = ago(0), ws = workspaceId } = {},
) {
  await testPool.query(
    `INSERT INTO swarm_clusters (workspace_id, cluster_id, set_hash, confirmed_at, changed_at,
                                 first_seen_at, last_manager_host_id)
     VALUES ($1, $2, 'x', $3, $3, $4, $5)`,
    [ws, cluster, confirmed, since, managers[0]],
  );
  await testPool.query(
    `INSERT INTO host_docker (host_id, swarm_cluster_id, swarm_role, swarm_state)
     SELECT unnest($1::uuid[]), $2, 'manager', 'active'`,
    [managers, cluster],
  );
}

const addSwarmService = (
  cluster: string,
  name: string,
  from: string,
  to: string | null = null,
  { id = name, image = "acme/api:1", replicas = 2, ports = [] as object[], ws = workspaceId } = {},
) =>
  testPool.query(
    `INSERT INTO swarm_services (workspace_id, cluster_id, service_id, name, image, mode, replicas,
                                 swarm_stack, labels, ports, row_key, row_hash, live_hash,
                                 first_seen_at, removed_at)
     VALUES ($1, $2, $3, $4, $5, 'replicated', $6, 'shop', '{"token":"label-secret"}', $7, $3, 'x', 'x',
             $8, $9)`,
    [ws, cluster, id, name, image, replicas, JSON.stringify(ports), from, to],
  );

const ALL_OK = [
  "deb_packages",
  "docker_containers",
  "docker_images",
  "systemd_services",
  "tcp_listeners",
  "udp_listeners",
  "local_users",
];
// The kinds they are of, as the answer lists them.
const HOST_KINDS = ["packages", "containers", "images", "services", "ports", "users"];

const FACTS: Record<string, string> = {
  docker_containers: "containers:docker",
  docker_images: "images:docker",
  systemd_services: "services:systemd",
  tcp_listeners: "listeners:tcp",
  udp_listeners: "listeners:udp",
  local_users: "users:local",
};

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
    [...ALL_OK, ...ok].map((c) => [c, { status: ok.includes(c) ? "ok" : "error" }]),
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

  for (const kind of ok.flatMap((c) => FACTS[c] ?? []))
    await testPool.query(
      `INSERT INTO host_fact_state (host_id, kind, set_hash, confirmed_at, changed_at)
       SELECT $1, $2, 'x', max(t), max(t) FROM unnest($3::timestamptz[]) t
       ON CONFLICT (host_id, kind) DO UPDATE
         SET confirmed_at = greatest(host_fact_state.confirmed_at, excluded.confirmed_at)`,
      [host, kind, times],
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
  const kinds = HOST_KINDS;

  // Only silence, with the last list from before it and none up to its end.
  const silent = await call({ since: ago(40), until: ago(30) });

  expect(silent.out.window_gaps).toMatchObject([
    { host: { hostname: "web-01" }, kinds, from: ago(48), to: null },
  ]);
  expect(silent.text).toContain(
    "web-01: no list of packages, containers, images, systemd services, listening ports or local " +
      "users after",
  );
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
  await addPushes(
    docker,
    pushes(40, 15).slice(1, -1),
    ALL_OK.filter((c) => !c.startsWith("docker")),
  );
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
  expect(text).toContain(
    "No changes of packages, containers, images, systemd services, listening ports, local users " +
      "or Swarm services seen",
  );
  expect(text).toContain("in the data limpet.sh has");

  const res = await listChanges.call(
    { since: "2026-10-02", until: "2026-10-01" },
    ctx,
    testDeps().deps,
  );

  expect(res.isError).toBe(true);
  expect(resultText(res)).toContain("has to be before until");
});

test("services, ports and users: added, removed and changed", async () => {
  const host = await addHost("web-01");

  await addService(host, "cron", OLD, ago(9));
  await addService(host, "api", OLD, ago(8), { description: "API", attrs: {} });
  await addService(host, "api", ago(8), null, {
    description: "API",
    user: null,
    attrs: { dynamic_user: true },
  });
  await addService(host, "new", ago(7), null, {
    state: null,
    mode: null,
    user: null,
    attrs: { unreadable: ["/etc/systemd/system/new.service"] },
  });
  await addPort(host, "tcp", 80, OLD, ago(6), "nginx");
  await addPort(host, "tcp", 80, ago(6), null, "caddy");
  await addPort(host, "tcp6", 22, ago(5), null, null);
  // It has no field: the row changed, but nothing that is shown.
  await addPort(host, "udp", 53, OLD, ago(5));
  await addPort(host, "udp", 53, ago(5));
  await addPort(host, "udp", 123, OLD, ago(4), "ntpd");
  await addUser(host, "ada", OLD, ago(3));
  await addUser(host, "ada", ago(3), null, { groups: ["sudo", "ada"], admin: true });
  await addUser(host, "bob", OLD, ago(2));
  await addUser(host, "eve", ago(1), null, { uid: 4294967294 });
  const { out, text } = await call({ kinds: ["services", "ports", "users"] });
  const user = (uid: string, name: string) => ({
    uid,
    gid: "1000",
    home: `/home/${name}`,
    shell: "/bin/sh",
    groups: name,
    login_shell: "true",
    admin: "false",
  });
  const side = (o: Record<string, string>, after: boolean) =>
    Object.fromEntries(Object.entries(o).map(([k, v]) => [k, after ? [[], [v]] : [[v], []]]));
  const service = { state: "running", start_mode: "auto", run_as: "root", dynamic_user: "false" };

  expect(out.changes.map((i) => [i.kind, i.transport, i.at, ...short(i)])).toEqual([
    ["users", null, ago(1), "added", "eve", side(user("4294967294", "eve"), true)],
    ["users", null, ago(2), "removed", "bob", side(user("1000", "bob"), false)],
    [
      "users",
      null,
      ago(3),
      "changed",
      "ada",
      { groups: [["ada"], ["ada", "sudo"]], admin: [["false"], ["true"]] },
    ],
    ["ports", "udp", ago(4), "removed", "0.0.0.0:123", { process: [["ntpd"], []] }],
    ["ports", "tcp", ago(5), "added", "[::]:22", {}],
    ["ports", "tcp", ago(6), "changed", "0.0.0.0:80", { process: [["nginx"], ["caddy"]] }],
    ["services", null, ago(7), "added", "new", { binary_path: [[], ["/usr/bin/x"]] }],
    [
      "services",
      null,
      ago(8),
      "changed",
      "api",
      {
        state: [["running"], ["running"]],
        run_as: [["root"], []],
        dynamic_user: [["false"], ["true"]],
      },
    ],
    [
      "services",
      null,
      ago(9),
      "removed",
      "cron",
      side({ ...service, binary_path: "/usr/bin/x" }, false),
    ],
  ]);
  expect(out.changes.map((i) => i.unknown).filter((u) => u.length)).toEqual([
    ["process"],
    ["state", "start_mode", "run_as"],
  ]);
  expect(out.changes.map((i) => i.dashboard_url.split(`/hosts/${host}/`)[1])).toEqual([
    ...Array(3).fill("users"),
    ...Array(3).fill("listeners"),
    ...Array(3).fill("services"),
  ]);
  expect(text).toContain(`TCP listening port "[::]:22" added on web-01: not known: process.`);
});

test("a service that starts and stops all week is one item, next to its real change", async () => {
  const host = await addHost("web-01");
  const state = (i: number) => (i % 2 ? "stopped" : "running");

  for (let i = 0; i < 60; i++)
    await addService(host, "flap", i ? ago(80 - i) : OLD, ago(79 - i), { state: state(i) });

  await addService(host, "flap", ago(20), null, { user: "ada" });
  expect(await changes({ kinds: ["services"] })).toEqual([
    ["changed", "flap", { state: [["stopped"], ["running"]], run_as: [["root"], ["ada"]] }],
    ["changed", "flap", { state: [["running"], ["stopped"]] }],
  ]);
  expect((await call({ kinds: ["services"] })).out.changes[1]).toMatchObject({
    times: 59,
    first_at: ago(79),
    at: ago(21),
  });
});

test("a new host gives one item per kind, and per transport, whenever each was first read", async () => {
  const host = await addHost("new-01");

  for (let i = 0; i < 40; i++) {
    await addService(host, `s${i}`, ago(9));
    await addUser(host, `u${i}`, ago(9));
    await addPort(host, "tcp", 1000 + i, ago(9));
    // UDP was read for the first time later.
    await addPort(host, "udp", 1000 + i, ago(5));
  }

  await addPort(host, "tcp", 22, ago(5));
  await addPort(host, "udp", 53, ago(3));
  const { out, text } = await call({ kinds: ["services", "ports", "users"] });

  expect(
    out.changes
      .map((i) => [i.at, i.kind, i.transport, i.change, i.name?.text ?? null, i.count])
      .toSorted((a, b) => (a.join() < b.join() ? -1 : 1)),
  ).toEqual([
    [ago(9), "ports", "tcp", "first_inventory", null, 40],
    [ago(9), "services", null, "first_inventory", null, 40],
    [ago(9), "users", null, "first_inventory", null, 40],
    [ago(5), "ports", "tcp", "added", "0.0.0.0:22", null],
    [ago(5), "ports", "udp", "first_inventory", null, 40],
    [ago(3), "ports", "udp", "added", "0.0.0.0:53", null],
  ]);
  expect(text).toContain("first list of UDP listening ports on new-01: 40, there already");
});

test("after an empty first list it is an addition, for the transport that was read", async () => {
  const host = await addHost("web-01");

  await addPushes(host, [ago(9)], ["tcp_listeners", "systemd_services"]);
  await addPort(host, "tcp", 80, ago(5));
  await addPort(host, "udp", 53, ago(5));
  await addService(host, "api", ago(5));
  await addUser(host, "ada", ago(5));
  expect((await call()).out.changes.map((i) => [i.kind, i.transport, i.change]).toSorted()).toEqual(
    [
      ["ports", "tcp", "added"],
      ["ports", "udp", "first_inventory"],
      ["services", null, "added"],
      ["users", null, "first_inventory"],
    ],
  );
});

test("an agent that doesn't report its collectors is read for TCP ports only", async () => {
  const host = await addHost("old-01");

  await testPool.query(
    `INSERT INTO snapshots (host_id, schema_version, collected_at, received_at, os_id, os_version_id)
     SELECT $1, 1, t, t, 'ubuntu', '22.04' FROM unnest($2::timestamptz[]) t`,
    [host, pushes(60, 30)],
  );
  await addPushes(host, pushes(60, 59), ["udp_listeners", "systemd_services"]);
  await testPool.query(
    `INSERT INTO host_fact_state (host_id, kind, set_hash, confirmed_at, changed_at)
     VALUES ($1, 'listeners:tcp', 'x', $2, $2)`,
    [host, ago(30)],
  );
  await addPort(host, "tcp", 80, ago(55));
  await addPort(host, "udp", 53, ago(55));
  const { out, text } = await call({ kinds: ["ports"], since: ago(57), until: ago(1) });

  // Both were read before, so neither is a first list.
  expect(out.changes.map((i) => i.change)).toEqual(["added", "added"]);
  expect(out.window_gaps.map((g) => [g.kinds, g.transports, g.from, g.to])).toEqual([
    [["ports"], ["udp"], ago(59), null],
    [["ports"], ["tcp"], ago(30), null],
  ]);
  expect(text).toContain("old-01: no list of UDP listening ports after");
});

test("a kind whose list failed has a gap, and nothing of it reads as removed", async () => {
  const host = await addHost("web-01");

  await addPushes(host, pushes(60, 40));
  await addPushes(
    host,
    pushes(40, 10).slice(1),
    ALL_OK.filter((c) => c !== "local_users" && c !== "udp_listeners"),
  );
  await addUser(host, "ada", OLD);
  await addPort(host, "udp", 53, OLD);
  const { out, text } = await call({ since: ago(50), until: ago(11) });

  expect(out.changes).toEqual([]);
  expect(out.window_gaps.map((g) => [g.kinds, g.transports, g.from, g.to])).toEqual([
    [["ports", "users"], ["udp"], ago(40), null],
  ]);
  expect(text).toContain("in the data limpet.sh has");
});

test("Swarm services: by name in each Swarm, with no host, and never their labels", async () => {
  const [one, two] = [await addHost("mgr-01"), await addHost("mgr-02")];
  const [a, b] = [`a-${tag}`, `b-${tag}`];

  await addSwarm(a, [one]);
  await addSwarm(b, [two], { since: ago(9) });
  await addSwarmService(a, "api", OLD, ago(8));
  // Created again by another deploy, then scaled twice.
  await addSwarmService(a, "api", ago(8), ago(7), { id: "api2", image: "acme/api:2" });
  await addSwarmService(a, "api", ago(7), ago(6), { id: "api2", image: "acme/api:2", replicas: 3 });
  await addSwarmService(a, "api", ago(6), null, {
    id: "api2",
    image: "acme/api:2",
    replicas: 5,
    ports: [{ published: 80, target: 8080, proto: "tcp", publish_mode: "ingress" }],
  });
  // The same name in another Swarm, whose first list is in the window.
  await addSwarmService(b, "api", ago(9));
  await addSwarmService(b, "db", ago(9), ago(5));
  await addSwarmService(b, "web", ago(4));
  const { out, text } = await call({ kinds: ["swarm_services"] });
  const shop = { mode: "replicated", replicas: "2", stack: "shop", image: "acme/api:1" };

  expect(out.changes.map((i) => [i.swarm_cluster_id, ...short(i)])).toEqual([
    [b, "added", "web", Object.fromEntries(Object.entries(shop).map(([k, v]) => [k, [[], [v]]]))],
    [b, "removed", "db", Object.fromEntries(Object.entries(shop).map(([k, v]) => [k, [[v], []]]))],
    [
      a,
      "changed",
      "api",
      { replicas: [["3"], ["5"]], published_ports: [[], ["80->8080/tcp (ingress)"]] },
    ],
    [a, "changed", "api", { replicas: [["2"], ["3"]] }],
    [a, "changed", "api", { image: [["acme/api:1"], ["acme/api:2"]] }],
    [b, "first_inventory", null, {}],
  ]);
  expect(out.changes.at(-1)).toMatchObject({ count: 2, host: null });
  expect(out.changes[0].dashboard_url).toEndWith(`/swarm/${b}`);
  expect(JSON.stringify(out) + text).not.toContain("label-secret");
});

test("Swarm services of a host are those of the Swarm it is in, in this organization", async () => {
  const [a, b, left] = [`a-${tag}`, `b-${tag}`, `left-${tag}`];
  const manager = await addHost("mgr-01");
  const worker = await addHost("worker-01");
  const gone = await addHost("gone-01", true);

  await addHost("alone-01");
  await addSwarm(a, [manager]);
  await addSwarm(b, [await addHost("mgr-02")]);
  // Only an archived host was ever in it.
  await addSwarm(left, [gone]);

  for (const cluster of [a, b, left]) {
    await addSwarmService(cluster, "base", OLD, null, { id: `${cluster}-base` });
    await addSwarmService(cluster, `new-${cluster}`, ago(5));
  }

  // A worker whose agent reads only containers.
  await addContainer(worker, OLD, null, { swarm: "base" });
  await testPool.query("UPDATE host_containers SET swarm_service_id = $2 WHERE host_id = $1", [
    worker,
    `${b}-base`,
  ]);
  // The same Swarm seen by another organization.
  const { id: ws } = await createWorkspace();

  await addSwarm(a, [await addHost("other-01", false, ws)], { ws });
  await addSwarmService(a, "theirs", ago(4), null, { ws });
  const of = async (host?: string) =>
    (await call({ kinds: ["swarm_services"], ...(host ? { host } : {}) })).out.changes.map(
      (i) => i.name?.text,
    );

  expect((await of()).toSorted()).toEqual([`new-${a}`, `new-${b}`]);
  expect(await of("mgr-01")).toEqual([`new-${a}`]);
  expect(await of("worker-01")).toEqual([`new-${b}`]);
  expect(await of("gone-01")).toEqual([`new-${left}`]);
  expect(await of("alone-01")).toEqual([]);
});

test("a host whose Swarm isn't known says so, instead of that nothing changed", async () => {
  const cluster = `a-${tag}`;
  const manager = await addHost("mgr-01");
  const worker = await addHost("worker-01");

  await addHost("unread-01");
  const outside = await addHost("alone-01");
  const locked = await addHost("locked-01");

  await addSwarm(cluster, [manager]);
  await addSwarmService(cluster, "base", OLD, null, { id: "base-id" });
  await addSwarmService(cluster, "new", ago(5));
  await testPool.query(
    `INSERT INTO host_docker (host_id, swarm_role, swarm_state, engine_collected_at)
     VALUES ($1, 'worker', 'active', now()), ($2, NULL, NULL, now()), ($3, NULL, 'locked', now())`,
    [worker, outside, locked],
  );

  const of = async (host: string) => {
    const { out, text } = await call({ kinds: ["swarm_services"], host });

    expect(text.includes("It isn't known whether this host is in a Swarm")).toBe(
      out.host_swarm === "unknown",
    );

    return [out.host_swarm, out.total, text.includes("No changes of Swarm services seen")];
  };

  expect(await of("mgr-01")).toEqual(["known", 1, false]);
  expect(await of("worker-01")).toEqual(["worker_unknown", 0, false]);
  expect(await of("unread-01")).toEqual(["unknown", 0, false]);
  expect(await of("locked-01")).toEqual(["unknown", 0, false]);
  expect(await of("alone-01")).toEqual(["none", 0, true]);

  // Once it runs a service that a manager has listed.
  await addContainer(worker, OLD, null, { swarm: "base" });
  await testPool.query(
    "UPDATE host_containers SET swarm_service_id = 'base-id' WHERE host_id = $1",
    [worker],
  );
  expect(await of("worker-01")).toEqual(["known", 1, false]);
});

test("a manager that left for another Swarm doesn't count for the first one", async () => {
  const manager = await addHost("mgr-01");
  const [a, b] = [`a-${tag}`, `b-${tag}`];

  await addPushes(manager, pushes(60, 0), [...ALL_OK, "swarm_services"]);
  await addSwarm(a, [manager], { confirmed: ago(30) });
  await addSwarmService(a, "api", OLD);
  await testPool.query("DELETE FROM host_docker WHERE host_id = $1", [manager]);
  await addSwarm(b, [manager], { since: ago(29, 45) });
  await addSwarmService(b, "api", ago(29, 45));

  const { out, text } = await call({ kinds: ["swarm_services"], since: ago(50) });

  expect(out.window_gaps.map((g) => [g.swarm_cluster_id, g.from, g.to])).toEqual([
    [a, ago(30), null],
    // Before its first list.
    [b, null, ago(29, 45)],
  ]);
  expect(text).toContain("although a former manager sent its services");
});

test("the last list of a manager whose clock is ahead counts", async () => {
  const manager = await addHost("mgr-01");
  const cluster = `a-${tag}`;

  await addPushes(manager, [ago(20), ago(0)], [...ALL_OK, "swarm_services"], null, "1 hour");
  // Ingest's clock, a moment before the database's.
  await addSwarm(cluster, [manager], { confirmed: new Date(BASE - 50).toISOString() });
  await testPool.query(
    `UPDATE swarm_clusters SET confirmed_snapshot_id =
       (SELECT id FROM snapshots WHERE host_id = $1 ORDER BY received_at DESC LIMIT 1)
     WHERE workspace_id = $2`,
    [manager, workspaceId],
  );
  await addSwarmService(cluster, "api", OLD);
  const { out } = await call({ kinds: ["swarm_services"], since: ago(21) });

  expect(out.window_gaps.map((g) => [g.from, g.to])).toContainEqual([ago(20), ago(0)]);
  expect(out.window_gaps.filter((g) => g.to === null)).toEqual([]);
});

test("a program with another port in every list is one item, on every page and in the total", async () => {
  const [one, two] = [await addHost("web-01"), await addHost("web-02")];

  for (const host of [one, two]) {
    await addPort(host, "udp", 53, OLD);
    await addPort(host, "udp", 33000, OLD, ago(20), "dns");

    for (let i = 1; i <= 8; i++)
      await addPort(host, "udp", 33000 + i, ago(21 - i), i < 8 ? ago(20 - i) : null, "dns");
  }

  // One that stays, one with no known process, and one that is replaced once.
  await addPort(one, "udp", 45000, ago(18), null, "dns");
  await addPort(one, "udp", 46000, ago(17), ago(16), null);
  await addPort(one, "udp", 46001, ago(16), ago(15), null);
  await addPort(one, "tcp", 47000, OLD, ago(14), "app");
  await addPort(one, "tcp", 47001, ago(14), null, "app");
  const { out } = await call({ kinds: ["ports"] });

  expect(
    out.changes.map((i) => `${i.host.hostname} ${i.change} ${i.name!.text}`).toSorted(),
  ).toEqual([
    "web-01 added 0.0.0.0:33008",
    "web-01 added 0.0.0.0:45000",
    "web-01 added 0.0.0.0:46000",
    "web-01 added 0.0.0.0:46001",
    "web-01 added 0.0.0.0:47001",
    "web-01 changed 0.0.0.0",
    "web-01 removed 0.0.0.0:33000",
    "web-01 removed 0.0.0.0:46000",
    "web-01 removed 0.0.0.0:46001",
    "web-01 removed 0.0.0.0:47000",
    "web-02 added 0.0.0.0:33008",
    "web-02 changed 0.0.0.0",
    "web-02 removed 0.0.0.0:33000",
  ]);
  expect(out.changes.find((i) => i.change === "changed")).toMatchObject({
    first_at: ago(20),
    at: ago(13),
    times: 8,
    rotating_ports: {
      total: 7,
      listed: [1, 2, 3, 4, 5, 6, 7].map((i) => 33000 + i),
      not_listed: 0,
    },
  });

  const paged: Item[] = [];
  let cursor: string | null = null;

  do {
    const page: Out = (await call({ kinds: ["ports"], limit: 2, ...(cursor ? { cursor } : {}) }))
      .out;

    expect(page.total).toBe(13);
    paged.push(...page.changes);
    cursor = page.next_cursor;
  } while (cursor);

  expect(paged).toEqual(out.changes);
});

test("a Swarm has a gap when none of its managers sent a list, and a worker never does", async () => {
  const [one, two] = [await addHost("mgr-01"), await addHost("mgr-02")];
  const worker = await addHost("worker-01");
  const cluster = `a-${tag}`;
  const ok = [...ALL_OK, "swarm_services"];

  await addSwarm(cluster, [one, two]);
  await testPool.query(
    `INSERT INTO host_docker (host_id, swarm_cluster_id, swarm_role, swarm_state)
     VALUES ($1, $2, 'worker', 'active')`,
    [worker, cluster],
  );
  await addPushes(worker, pushes(60, 0));
  // One takes over from the other, then neither can read it for ten hours.
  await addPushes(one, pushes(60, 40), ok);
  await addPushes(one, pushes(40, 0).slice(1));
  await addPushes(two, pushes(60, 45).slice(0, -1));
  await addPushes(two, pushes(45, 20), ok);
  await addPushes(two, pushes(20, 10).slice(1, -1));
  await addPushes(two, pushes(10, 0), ok);
  await addSwarmService(cluster, "api", OLD, ago(10));
  await addSwarmService(cluster, "db", OLD, ago(30));

  // Another organization, with a manager in the same Swarm that always sends
  // its list, and a Swarm of its own that never does.
  const ws = (await createWorkspace()).id;
  const other = await addHost("other-01", false, ws);
  const silent = await addHost("other-02", false, ws);

  await addPushes(other, pushes(60, 0), ok);
  await addSwarm(cluster, [other], { ws });
  await addPushes(silent, pushes(60, 0));
  await addSwarm(`other-${tag}`, [silent], { ws });

  const { out, text } = await call({ since: ago(50) });
  const gap = { swarm_cluster_id: cluster, kinds: ["swarm_services"], transports: null };

  expect(out.window_gaps).toEqual([{ host: null, ...gap, from: ago(20), to: ago(10) }] as never);
  expect(out.changes.map((i) => [i.name?.text, i.unchecked_since])).toEqual([
    ["api", ago(20)],
    ["db", null],
  ]);
  expect(text).toContain(`Swarm ${cluster}: no list of Swarm services from`);
  // The same for one host in it, and not for other kinds.
  expect((await call({ since: ago(50), host: "worker-01" })).out.window_gaps).toHaveLength(1);
  expect((await call({ since: ago(50), kinds: HOST_KINDS })).out.window_gaps).toEqual([]);
});

test("paging across kinds that changed at one time loses and repeats nothing", async () => {
  const at = ago(5);
  const hosts = [await addHost("web-01"), await addHost("web-02")];

  await addSwarm(`a-${tag}`, [hosts[0]]);

  for (let i = 0; i < 3; i++) await addSwarmService(`a-${tag}`, `svc${i}`, at);

  for (const host of hosts) {
    await addPackage(host, "curl", "1", OLD, at);
    await addContainer(host, OLD, at);
    await addImage(host, "sha256:one", ["acme/web:1"], OLD, at);
    // The first list of one kind, and additions and removals of the others.
    await addUser(host, "ada", at);
    await addUser(host, "bob", at);

    for (const proto of ["tcp", "tcp6", "udp"] as const) await addPort(host, proto, 53, OLD, at);

    await addService(host, "old", OLD, at);
    await addService(host, "new", at);
  }

  const whole = (await call()).out;
  const seen: Item[] = [];
  let cursor: string | undefined;

  do {
    const { out } = await call({ limit: 2, cursor });

    expect(out.total).toBe(whole.total);
    seen.push(...out.changes);
    cursor = out.next_cursor ?? undefined;
  } while (cursor);

  // Three of packages, containers and images, one of users, three ports and two
  // services for each host, and the Swarm's services.
  expect(whole.total).toBe(2 * (3 + 1 + 3 + 2) + 3);
  expect(new Set(whole.changes.map((i) => i.at))).toEqual(new Set([at]));
  expect(seen).toEqual(whole.changes);
});
