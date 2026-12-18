// list_swarm_services against a real database: two Swarms with a service name
// in common, jobs and counts that weren't reported (never 0), nodes and tasks
// per cluster, hosts whose cluster isn't known, gaps per cluster, and what
// stays out (removed rows, archived hosts, other workspaces, even with the
// same cluster and service ids).
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, expect, test } from "bun:test";

import type { ToolContext } from "@/lib/mcp/tool";

import { cleanup, createWorkspace, testPool } from "./harness";

// After the harness has pointed the app's pool at the test database.
const { MCP_TOOLS } = await import("@/lib/mcp/registry");
const { resultText, testDeps, testViewer } = await import("@/lib/mcp/test-utils");

const tag = randomUUID().slice(0, 8);
const A = `aaaa${tag}`;
const B = `bbbb${tag}`;
const PENDING = `pppp${tag}`;
const GONE = `gggg${tag}`;
let ctx: ToolContext;
let other: ToolContext;

const one = async (sql: string, ...args: unknown[]): Promise<string> =>
  (await testPool.query<{ id: string }>(sql, args)).rows[0].id;

const host = (ws: string, hostname: string, archived = false) =>
  one(
    `INSERT INTO hosts (workspace_id, hostname, last_seen_at, archived_at)
     VALUES ($1, $2, now(), CASE WHEN $3 THEN now() END) RETURNING id`,
    ws,
    hostname,
    archived,
  );

// An agent whose newest snapshot read the host's containers and, on a
// manager, its Swarm's services. Returns the snapshot.
async function agent(ws: string, hostId: string, manager: boolean, minutesAgo = 0) {
  const id = await one(
    `INSERT INTO agents (workspace_id, name, push_interval_seconds, last_seen_at)
     VALUES ($1, 'a', 900, now()) RETURNING id`,
    ws,
  );

  await testPool.query(
    `INSERT INTO agent_hosts (agent_id, host_id, mode, target_ref) VALUES ($1, $2, 'local', 'local')`,
    [id, hostId],
  );

  return one(
    `INSERT INTO snapshots (host_id, agent_id, schema_version, collected_at, os_id, os_version_id,
                            collector_status)
     VALUES ($1, $2, 1, now() - make_interval(mins => $3), 'ubuntu', '24.04', $4) RETURNING id`,
    hostId,
    id,
    minutesAgo,
    JSON.stringify({
      docker_containers: { status: "ok" },
      swarm_services: manager
        ? { status: "ok" }
        : { status: "skipped", reason: "not a swarm manager" },
    }),
  );
}

const containersRead = (hostId: string, snapshot: string) =>
  testPool.query(
    `INSERT INTO host_fact_state (host_id, kind, set_hash, confirmed_at, confirmed_snapshot_id, changed_at)
     VALUES ($1, 'containers:docker', 'h', now(), $2, now())`,
    [hostId, snapshot],
  );

const swarm = (
  hostId: string,
  state: string | null,
  role: string | null,
  clusterId: string | null,
) =>
  testPool.query(
    `INSERT INTO host_docker (host_id, swarm_state, swarm_role, swarm_cluster_id) VALUES ($1, $2, $3, $4)`,
    [hostId, state, role, clusterId],
  );

// minutesAgo null: no manager has sent a first list yet.
const cluster = (
  ws: string,
  id: string,
  manager: string,
  { minutesAgo = 0, complete = true }: { minutesAgo?: number | null; complete?: boolean } = {},
) =>
  testPool.query(
    `INSERT INTO swarm_clusters (workspace_id, cluster_id, set_hash, confirmed_at, changed_at,
                                 first_seen_at, last_manager_host_id)
     VALUES ($1, $2, CASE WHEN $3 THEN 'h' END,
             coalesce(now() - make_interval(mins => $4), '-infinity'), now(), now(), $5)`,
    [ws, id, complete, minutesAgo, manager],
  );

type Svc = {
  stack?: string | null;
  image?: string | null;
  mode?: string | null;
  replicas?: number | null;
  running?: number | null;
  desired?: number | null;
  ports?: unknown[];
  removed?: boolean;
};

const service = (ws: string, clusterId: string, id: string, name: string, s: Svc = {}) =>
  testPool.query(
    `INSERT INTO swarm_services (workspace_id, cluster_id, service_id, name, image, mode, replicas,
                                 swarm_stack, ports, running_tasks, desired_tasks, row_key, row_hash,
                                 live_hash, first_seen_at, removed_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $3, 'x', 'x', '2026-10-01T00:00:00Z',
             CASE WHEN $12 THEN now() END)`,
    [
      ws,
      clusterId,
      id,
      name,
      s.image === undefined ? "acme/app:1" : s.image,
      s.mode === undefined ? "replicated" : s.mode,
      s.replicas ?? null,
      s.stack ?? null,
      JSON.stringify(s.ports ?? []),
      s.running === undefined ? 1 : s.running,
      s.desired === undefined ? 1 : s.desired,
      s.removed ?? false,
    ],
  );

const task = (hostId: string, id: string, serviceId: string, state = "running", removed = false) =>
  testPool.query(
    `INSERT INTO host_containers (host_id, container_id, name, state, swarm_service_id, row_key,
                                  row_hash, detail_hash, live_hash, first_seen_at, removed_at)
     VALUES ($1, $2, $2, $3, $4, $2, 'x', 'x', 'x', '2026-10-01T00:00:00Z',
             CASE WHEN $5 THEN now() END)`,
    [hostId, id, state, serviceId, removed],
  );

const S = (name: string) => `${name}-${tag}`;

beforeAll(async () => {
  const ws = await createWorkspace();
  const ws2 = await createWorkspace();
  const context = (w: { id: string; slug: string }): ToolContext => ({
    viewer: { ...testViewer, workspaceId: w.id, slug: w.slug },
    dashboardUrl: (p) => `https://limpet.example.com/dashboard/${w.slug}${p}`,
  });

  ctx = context(ws);
  other = context(ws2);

  // Cluster A, read in full: a manager with two agents, and a worker that is
  // known by its tasks.
  const mgrA = await host(ws.id, "mgr-a");

  await containersRead(mgrA, await agent(ws.id, mgrA, true));
  await agent(ws.id, mgrA, true, 5);
  await swarm(mgrA, "active", "manager", A);
  await cluster(ws.id, A, mgrA);
  const wrkA = await host(ws.id, "wrk-a");

  await containersRead(wrkA, await agent(ws.id, wrkA, false));
  await swarm(wrkA, "active", "worker", null);

  await service(ws.id, A, S("web-a"), "web", {
    stack: "shop",
    image: "acme/web:1",
    replicas: 30,
    running: 25,
    desired: 30,
    ports: [
      { published: 8080, target: 80, proto: "tcp", publish_mode: "ingress" },
      { target: 53, proto: "udp", publish_mode: "host" },
    ],
  });
  await service(ws.id, A, S("api"), "api", { image: "acme/api:1", running: 2, desired: 2 });
  await service(ws.id, A, S("agent"), "agent", { mode: "global", running: 0, desired: 2 });
  await service(ws.id, A, S("job"), "job", { mode: "replicated-job", running: 0, desired: 3 });
  await service(ws.id, A, S("gjob"), "gjob", { mode: "global-job", running: null, desired: null });
  await service(ws.id, A, S("old"), "old-engine", { running: null, desired: null, replicas: 2 });
  await service(ws.id, A, S("odd"), "odd-mode", { mode: null, running: 1, desired: 2 });
  await service(ws.id, A, S("plugin"), "plugin", { image: null });
  await service(ws.id, A, S("removed"), "removed", { removed: true, running: 0 });

  for (let i = 10; i < 34; i++) await task(wrkA, `web.${i}`, S("web-a"));

  await task(mgrA, "web.exited", S("web-a"), "exited");
  await task(wrkA, "web.removed", S("web-a"), "running", true);

  // Cluster B: its list was cut. Its manager still has a task of A.
  const mgrB = await host(ws.id, "mgr-b");

  await agent(ws.id, mgrB, true);
  await swarm(mgrB, "active", "manager", B);
  await cluster(ws.id, B, mgrB, { complete: false });
  await service(ws.id, B, S("web-b"), "web", { image: "acme/web:2" });
  await task(mgrB, "api.old", S("api"), "exited");

  // Known from its manager, which hasn't listed its services yet.
  const mgrP = await host(ws.id, "mgr-p");

  await swarm(mgrP, "active", "manager", PENDING);
  await cluster(ws.id, PENDING, mgrP, { minutesAgo: null });

  // Only an archived host was in this one; it also ran a task of A.
  const gone = await host(ws.id, "gone", true);

  await swarm(gone, "active", "manager", GONE);
  await cluster(ws.id, GONE, gone);
  await service(ws.id, GONE, S("gone"), "web");
  await task(gone, "api.gone", S("api"));

  // In a Swarm, but which one isn't known.
  await swarm(await host(ws.id, "stray-worker"), "active", "worker", null);
  await swarm(await host(ws.id, "stray-locked"), "locked", null, null);
  await task(await host(ws.id, "stray-task"), "x.1", S("nowhere"));
  // Docker, but no Swarm.
  await swarm(await host(ws.id, "plain"), null, null, null);

  // Another workspace with the same cluster and service ids.
  const foreign = await host(ws2.id, "foreign");

  await swarm(foreign, "active", "manager", A);
  await cluster(ws2.id, A, foreign);
  await service(ws2.id, A, S("api"), "api", { image: "foreign/api:9", running: 0, desired: 9 });
  await task(foreign, "api.foreign", S("api"));
  await swarm(await host(ws2.id, "foreign-stray"), "active", "worker", null);
}, 30_000);

afterAll(cleanup);

type Text = { text: string } | null;
type Node = {
  host: { hostname: string };
  role: string | null;
  state: string | null;
  missing_data: { source: string }[];
};
type Out = {
  data_status: {
    source: string;
    current: number;
    gaps: { host: { hostname: string } | null; swarm_cluster_id: string | null; reason: string }[];
  }[];
  clusters: {
    id: string;
    known_services: number | null;
    services_confirmed_at: string | null;
    nodes: Node[];
    more_nodes: number;
    more_nodes_missing_data: number;
    missing_data: { reason: string }[];
  }[];
  services: {
    id: string;
    cluster_id: string;
    name: Text;
    image: Text;
    mode: string | null;
    running_tasks: number | null;
    wanted_tasks: number | null;
    short_of_tasks: boolean | null;
    ports: { published: number | null; target: number }[] | null;
    task_containers: {
      name: Text;
      state: string;
      host: { hostname: string };
      missing_data: { source: string }[];
    }[];
    task_containers_seen: number;
    missing_data: { reason: string }[];
  }[];
  hosts_without_cluster: Node[];
  totals: Record<string, number>;
};

async function run(args: Record<string, unknown>, c = ctx) {
  const tool = MCP_TOOLS.find((t) => t.name === "list_swarm_services")!;

  return tool.call({ limit: 100, ...args }, c, testDeps().deps);
}

async function read(args: Record<string, unknown> = {}, c = ctx) {
  const res = await run(args, c);

  if (res.isError) throw new Error(resultText(res));

  return { out: res.structuredContent as Out, text: resultText(res) };
}

const ids = (out: Out) => out.services.map((s) => s.id);
const find = (out: Out, id: string) => out.services.find((s) => s.id === S(id))!;

test("without arguments: every cluster's services, those short of tasks first", async () => {
  const { out } = await read();

  expect(ids(out)).toEqual(
    ["agent", "web-a", "api", "gjob", "job", "odd", "old", "plugin", "web-b"].map(S),
  );
  expect(out.totals).toEqual({
    clusters: 3,
    services: 9,
    hosts_without_cluster: 3,
    short_of_tasks: 2,
    unknown_tasks: 2,
  });
});

test("counts that aren't known are null, and a job has no wanted number", async () => {
  const { out, text } = await read();
  const counts = Object.fromEntries(
    out.services.map((s) => [
      s.id.replace(`-${tag}`, ""),
      [s.running_tasks, s.wanted_tasks, s.short_of_tasks],
    ]),
  );

  expect(counts).toEqual({
    agent: [0, 2, true],
    "web-a": [25, 30, true],
    api: [2, 2, false],
    gjob: [null, null, null],
    job: [0, null, null],
    odd: [1, 2, null],
    old: [null, null, null],
    plugin: [1, 1, false],
    "web-b": [1, 1, false],
  });
  expect(text.split("\n").filter((l) => l.includes("SHORT OF TASKS"))).toHaveLength(2);
  expect(find(out, "plugin").image).toBeNull();
  expect(find(out, "odd").mode).toBeNull();
});

test("clusters have their own nodes, and a host that moved counts once", async () => {
  const { out } = await read();

  expect(
    out.clusters.map((c) => [
      c.id,
      c.known_services,
      c.nodes.map((n) => [n.host.hostname, n.role]),
    ]),
  ).toEqual([
    [
      A,
      8,
      [
        ["mgr-a", "manager"],
        ["wrk-a", "worker"],
      ],
    ],
    [B, 1, [["mgr-b", "manager"]]],
    [PENDING, null, [["mgr-p", "manager"]]],
  ]);
  expect(out.clusters[2].services_confirmed_at).toBeNull();
});

test("task containers: 20 at most with the count, only of hosts here", async () => {
  const { out } = await read();
  const web = find(out, "web-a");

  // 24 running on the worker and the stopped one, not the removed one.
  expect(web.task_containers_seen).toBe(25);
  expect(web.task_containers.map((t) => t.name?.text)).toEqual(
    Array.from({ length: 20 }, (_, i) => `web.${i + 10}`),
  );
  // Not the archived host's, nor the other workspace's under the same id.
  expect(find(out, "api").task_containers).toMatchObject([
    { name: { text: "api.old" }, state: "exited", host: { hostname: "mgr-b" } },
  ]);
  expect(find(out, "web-b").task_containers_seen).toBe(0);
  // Its host's containers were never confirmed; those of web's host were.
  expect(find(out, "api").task_containers[0].missing_data).toMatchObject([
    { source: "containers:docker" },
  ]);
  expect(web.task_containers.flatMap((t) => t.missing_data)).toEqual([]);
  expect(web.ports).toMatchObject([
    { published: 8080, target: 80 },
    { published: null, target: 53 },
  ]);
});

test("hosts in a Swarm nobody knows are listed apart", async () => {
  const { out } = await read();

  expect(out.hosts_without_cluster.map((n) => [n.host.hostname, n.role, n.state])).toEqual([
    ["stray-locked", null, "locked"],
    ["stray-task", null, null],
    ["stray-worker", "worker", "active"],
  ]);
});

test("gaps are per cluster, and per host for its containers", async () => {
  const { out } = await read();

  expect(out.clusters.map((c) => c.missing_data.map((m) => m.reason))).toEqual([
    [],
    ["incomplete"],
    ["not_reported"],
  ]);
  expect(find(out, "web-a").missing_data).toEqual([]);
  // No port known in a list that was cut isn't "publishes none".
  expect(find(out, "web-b")).toMatchObject({
    ports: null,
    missing_data: [{ reason: "incomplete" }],
  });
  expect(find(out, "api").ports).toEqual([]);

  const [services, containers] = out.data_status;

  expect(services).toMatchObject({ source: "services:swarm", current: 1 });
  expect(services.gaps.flatMap((g) => g.swarm_cluster_id ?? [])).toEqual([B, PENDING]);
  expect(containers).toMatchObject({ source: "containers:docker", current: 2 });
  expect(out.clusters[1].nodes[0].missing_data).toMatchObject([{ source: "containers:docker" }]);
});

test("cluster: only its services, nodes and gaps", async () => {
  const { out } = await read({ cluster: A });

  expect(out.clusters.map((c) => c.id)).toEqual([A]);
  expect(ids(out)).toEqual(["agent", "web-a", "api", "gjob", "job", "odd", "old", "plugin"].map(S));
  expect(out.totals).toMatchObject({ clusters: 1, services: 8, short_of_tasks: 2 });
  expect(out.data_status[0]).toMatchObject({ current: 1, gaps: [] });
  // Hosts of an unknown cluster can be in this one. mgr-p can't; mgr-b has a
  // task of it.
  expect(out.data_status[1].gaps.map((g) => g.host?.hostname)).toEqual([
    "mgr-b",
    "plain",
    "stray-locked",
    "stray-task",
    "stray-worker",
  ]);

  expect(ids((await read({ cluster: "bbbb" })).out)).toEqual([S("web-b")]);
});

test("query: the name, stack or image, ignoring case, alone and with a cluster", async () => {
  const of = async (args: Record<string, unknown>) => ids((await read(args)).out);

  expect(await of({ query: "WEB" })).toEqual([S("web-a"), S("web-b")]);
  expect(await of({ query: "web", cluster: B })).toEqual([S("web-b")]);
  expect(await of({ query: "shop" })).toEqual([S("web-a")]);
  expect(await of({ query: "acme/api" })).toEqual([S("api")]);

  const { out, text } = await read({ query: "nothing-like-it" });

  expect(out.totals).toMatchObject({ clusters: 3, services: 0, short_of_tasks: 0 });
  expect(text).toContain("No Swarm services match in the data limpet.sh has.");
});

test("a cluster that only an archived host was in, or nobody here, isn't found", async () => {
  for (const ref of [GONE, `zzzz${tag}`]) {
    const res = await run({ cluster: ref });

    expect(res.isError).toBe(true);
    expect(resultText(res)).toContain(`Known clusters: ${A}, ${B}, ${PENDING}.`);
  }

  expect((await run({ cluster: B }, other)).isError).toBe(true);
});

test("another workspace with the same ids sees only its own", async () => {
  const { out } = await read({}, other);

  expect(out.services).toMatchObject([
    {
      id: S("api"),
      image: { text: "foreign/api:9" },
      wanted_tasks: 9,
      task_containers: [{ name: { text: "api.foreign" }, host: { hostname: "foreign" } }],
      task_containers_seen: 1,
    },
  ]);
  expect(out.clusters[0].nodes.map((n) => n.host.hostname)).toEqual(["foreign"]);
  expect(out.hosts_without_cluster.map((n) => n.host.hostname)).toEqual(["foreign-stray"]);
});

test("more than 50 nodes: managers first, the rest counted with their gaps", async () => {
  const ws = await createWorkspace();
  const big = `big${tag}`;
  const managers: string[] = [];

  // Named to sort after every worker.
  for (const name of ["z-mgr-1", "z-mgr-2"]) {
    const id = await host(ws.id, name);

    await swarm(id, "active", "manager", big);
    managers.push(id);
  }

  await cluster(ws.id, big, managers[0]);
  await service(ws.id, big, S("big"), "big");

  // w-10 to w-62, known by their tasks. Two that aren't listed, w-58 and
  // w-62, are the only workers whose containers were read.
  for (let i = 10; i < 63; i++) {
    const id = await host(ws.id, `w-${i}`);

    await swarm(id, "active", "worker", null);
    await task(id, `big.${i}`, S("big"));

    if (i === 58 || i === 62) await containersRead(id, await agent(ws.id, id, false));
  }

  const { out } = await read(
    {},
    { ...ctx, viewer: { ...testViewer, workspaceId: ws.id, slug: ws.slug } },
  );

  expect(out.clusters).toHaveLength(1);
  expect(out.clusters[0].nodes.map((n) => n.host.hostname)).toEqual([
    "z-mgr-1",
    "z-mgr-2",
    ...Array.from({ length: 48 }, (_, i) => `w-${i + 10}`),
  ]);
  // w-58 to w-62.
  expect(out.clusters[0]).toMatchObject({ more_nodes: 5, more_nodes_missing_data: 3 });
  expect(out.hosts_without_cluster).toEqual([]);
});
