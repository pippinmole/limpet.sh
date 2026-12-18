// list_listening_ports against a real database: listeners, Docker's
// published ports and Swarm's ingress ports merged into one row per port,
// the filters, the order, and what stays out (archived hosts, stopped
// containers, other workspaces).
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, expect, test } from "bun:test";

import type { ToolContext } from "@/lib/mcp/tool";

import { cleanup, createWorkspace, testPool } from "./harness";

// After the harness has pointed the app's pool at the test database.
const { MCP_TOOLS } = await import("@/lib/mcp/registry");
const { resultText, testDeps, testViewer } = await import("@/lib/mcp/test-utils");

const tag = randomUUID().slice(0, 8);
let ctx: ToolContext;
let other: ToolContext;
const ids: Record<string, string> = {};

const one = async (sql: string, ...args: unknown[]): Promise<string> =>
  (await testPool.query<{ id: string }>(sql, args)).rows[0].id;

async function host(ws: string, hostname: string, archived = false): Promise<string> {
  const id = await one(
    `INSERT INTO hosts (workspace_id, hostname, last_seen_at, archived_at)
     VALUES ($1, $2, now(), CASE WHEN $3 THEN now() END) RETURNING id`,
    ws,
    hostname,
    archived,
  );

  ids[hostname] = id;

  return id;
}

async function listener(
  hostId: string,
  addr: string,
  port: number,
  process: string | null,
  transport = "tcp",
) {
  const key = `${transport}:${addr}:${port}`;

  await testPool.query(
    `INSERT INTO host_listeners (host_id, transport, proto, local_addr, port, process_name,
                                 row_key, row_hash, first_seen_at)
     VALUES ($1, $2, $2 || CASE WHEN $3 LIKE '%:%' THEN '6' ELSE '' END, $3, $4, $5, $6, $6, now())`,
    [hostId, transport, addr, port, process, key],
  );
}

async function container(
  hostId: string,
  name: string,
  state: string,
  ports: unknown[] | null,
  stack: string | null = null,
) {
  await testPool.query(
    `INSERT INTO host_containers (host_id, container_id, name, state, ports, swarm_stack, row_key,
                                  row_hash, detail_hash, live_hash, first_seen_at)
     VALUES ($1, $2, $6, $3, $4, $5, $2, $2, $2, $2, now())`,
    [hostId, `${name}-${tag}`, state, ports && JSON.stringify(ports), stack, name],
  );
}

// A local agent that read the listeners and containers of the host, so "no"
// can be said about its ports.
async function readFully(workspaceId: string, hostId: string) {
  const agentId = await one(
    `INSERT INTO agents (workspace_id, name, push_interval_seconds, last_seen_at)
     VALUES ($1, 'a', 900, now()) RETURNING id`,
    workspaceId,
  );

  await testPool.query(
    `INSERT INTO agent_hosts (agent_id, host_id, mode, target_ref) VALUES ($1, $2, 'local', 'local')`,
    [agentId, hostId],
  );

  const snap = await one(
    `INSERT INTO snapshots (host_id, agent_id, schema_version, collected_at, os_id, os_version_id,
                            os_codename, collector_status)
     VALUES ($1, $2, 1, now(), 'ubuntu', '24.04', 'noble', $3) RETURNING id`,
    hostId,
    agentId,
    JSON.stringify({
      tcp_listeners: { status: "ok" },
      udp_listeners: { status: "ok" },
      docker_containers: { status: "ok" },
    }),
  );

  for (const kind of ["listeners:tcp", "listeners:udp", "containers:docker"]) {
    await testPool.query(
      `INSERT INTO host_fact_state (host_id, kind, set_hash, confirmed_at, confirmed_snapshot_id, changed_at)
       VALUES ($1, $2, 'h', now(), $3, now())`,
      [hostId, kind, snap],
    );
  }
}

async function swarmCluster(workspaceId: string, cluster: string, manager: string | null) {
  await testPool.query(
    `INSERT INTO swarm_clusters (workspace_id, cluster_id, last_manager_host_id, confirmed_at,
                                 changed_at, first_seen_at)
     VALUES ($1, $2, $3, now(), now(), now())`,
    [workspaceId, cluster, manager],
  );
}

async function swarmService(
  workspaceId: string,
  cluster: string,
  id: string,
  name: string,
  published: number,
) {
  await testPool.query(
    `INSERT INTO swarm_services (workspace_id, cluster_id, service_id, name, swarm_stack, ports,
                                 row_key, row_hash, live_hash, first_seen_at)
     VALUES ($1, $2, $3, $4, 'stk', $5, $3, 'h', 'h', now())`,
    [
      workspaceId,
      cluster,
      id,
      name,
      JSON.stringify([{ published, target: 80, proto: "tcp", publish_mode: "ingress" }]),
    ],
  );
}

// A Swarm task of the service running on the host.
async function task(hostId: string, serviceId: string) {
  await testPool.query(
    `INSERT INTO host_containers (host_id, container_id, name, state, ports, swarm_service_id,
                                  row_key, row_hash, detail_hash, live_hash, first_seen_at)
     VALUES ($1, $2, $2, 'running', '[]', $3, $2, $2, $2, $2, now())`,
    [hostId, `task-${serviceId}-${hostId}`, serviceId],
  );
}

beforeAll(async () => {
  const ws = await createWorkspace();
  const ws2 = await createWorkspace();

  ctx = {
    viewer: { ...testViewer, workspaceId: ws.id, slug: ws.slug },
    dashboardUrl: (p) => `https://limpet.example.com/dashboard/${ws.slug}${p}`,
  };
  other = {
    viewer: { ...testViewer, workspaceId: ws2.id, slug: ws2.slug },
    dashboardUrl: (p) => `https://limpet.example.com/dashboard/${ws2.slug}${p}`,
  };

  // web-01: ssh on all interfaces, Postgres published by Docker with its
  // proxy on IPv4 and IPv6, Redis published without any proxy, a loopback
  // listener, a UDP one, and a stopped container's port.
  const web = await host(ws.id, "web-01");

  // Read in full by a local agent, so "no" can be said about its ports.
  await readFully(ws.id, web);

  await listener(web, "0.0.0.0", 22, "sshd");
  await listener(web, "127.0.0.1", 631, "cupsd");
  await listener(web, "10.0.0.5", 9100, null);
  await listener(web, "0.0.0.0", 5353, "avahi", "udp");
  await listener(web, "0.0.0.0", 5432, "docker-proxy");
  await listener(web, "::", 5432, "docker-proxy");
  await container(web, "db", "running", [
    { host_ip: "0.0.0.0", host_port: 5432, container_port: 5432, proto: "tcp" },
    { host_ip: "::", host_port: 5432, container_port: 5432, proto: "tcp" },
  ]);
  await container(web, "redis", "running", [
    { host_ip: "0.0.0.0", host_port: 6379, container_port: 6379, proto: "tcp" },
    { container_port: 9999, proto: "tcp" },
  ]);
  await container(web, "stopped", "exited", [
    { host_ip: "0.0.0.0", host_port: 7777, container_port: 7777, proto: "tcp" },
  ]);
  await container(web, "local", "running", [
    { host_ip: "127.0.0.1", host_port: 8081, container_port: 80, proto: "tcp" },
  ]);
  await listener(web, "127.0.0.1", 8081, "docker-proxy");

  // swarm-01: ingress port 8080 through dockerd, and dockerd's own 2377.
  const swarm = await host(ws.id, "swarm-01");
  const cluster = `cl-${tag}`;

  await testPool.query(
    `INSERT INTO swarm_clusters (workspace_id, cluster_id, last_manager_host_id, confirmed_at,
                                 changed_at, first_seen_at)
     VALUES ($1, $2, $3, now(), now(), now())`,
    [ws.id, cluster, swarm],
  );
  await testPool.query(
    `INSERT INTO host_docker (host_id, swarm_cluster_id, swarm_role, swarm_state)
     VALUES ($1, $2, 'manager', 'active')`,
    [swarm, cluster],
  );
  await testPool.query(
    `INSERT INTO swarm_services (workspace_id, cluster_id, service_id, name, swarm_stack, ports,
                                 row_key, row_hash, live_hash, first_seen_at)
     VALUES ($1, $2, 'svc1', 'shop_web', 'shop',
             '[{"published":8080,"target":80,"proto":"tcp","publish_mode":"ingress"},
               {"published":9090,"target":90,"proto":"tcp","publish_mode":"host"}]',
             'svc1', 'h', 'h', now())`,
    [ws.id, cluster],
  );
  await listener(swarm, "::", 8080, "dockerd");
  await listener(swarm, "0.0.0.0", 2377, "dockerd");

  // Paused containers keep their ports; one published on IPv6 only.
  await container(web, "paused", "paused", [
    { host_ip: "0.0.0.0", host_port: 7778, container_port: 7778, proto: "tcp" },
  ]);
  await container(web, "v6", "running", [
    { host_ip: "::", host_port: 7779, container_port: 7779, proto: "tcp" },
  ]);
  await listener(web, "::", 7779, "docker-proxy");

  // Two Swarms publishing 443: A's service sorts first by name.
  const clA = `ca-${tag}`;
  const clB = `cb-${tag}`;
  const clC = `cc-${tag}`;
  const mgrB = await host(ws.id, "mgr-b");
  const mgrC = await host(ws.id, "mgr-c");

  await swarmCluster(ws.id, clA, null);
  await swarmCluster(ws.id, clB, mgrB);
  await swarmCluster(ws.id, clC, mgrC);
  await swarmService(ws.id, clA, `sa-${tag}`, "aaa_api", 443);
  await swarmService(ws.id, clB, `sb-${tag}`, "zzz_api", 443);

  for (const [h, c] of [
    [mgrB, clB],
    [mgrC, clC],
  ]) {
    await testPool.query(
      `INSERT INTO host_docker (host_id, swarm_cluster_id, swarm_role, swarm_state)
       VALUES ($1, $2, 'manager', 'active')`,
      [h, c],
    );
    await readFully(ws.id, h);
    await listener(h, "::", 443, "dockerd");
  }

  // A worker never knows its cluster: it is the one its tasks belong to.
  const worker = await host(ws.id, "wrk-b");

  await readFully(ws.id, worker);
  await task(worker, `sb-${tag}`);
  await listener(worker, "::", 443, "dockerd");
  // The agent couldn't name the process: still the ingress port.
  await listener(worker, "0.0.0.0", 9999, null);

  const worker2 = await host(ws.id, "wrk-null");

  await readFully(ws.id, worker2);
  await task(worker2, `sb-${tag}`);
  await listener(worker2, "0.0.0.0", 443, null);

  // Tasks of both clusters: which one owns the port is not known.
  const both = await host(ws.id, "wrk-both");

  await readFully(ws.id, both);
  await task(both, `sa-${tag}`);
  await task(both, `sb-${tag}`);
  await listener(both, "::", 443, "dockerd");

  // A worker with no tasks and no cluster id, and a Docker host outside any
  // Swarm: both with a port whose process the agent couldn't name.
  const idle = await host(ws.id, "wrk-idle");

  await readFully(ws.id, idle);
  await testPool.query(
    `INSERT INTO host_docker (host_id, swarm_state, swarm_node_id, swarm_role)
     VALUES ($1, 'active', 'node-1', 'worker')`,
    [idle],
  );
  await listener(idle, "0.0.0.0", 7000, null);

  const plain = await host(ws.id, "docker-plain");

  await readFully(ws.id, plain);
  await testPool.query(`INSERT INTO host_docker (host_id) VALUES ($1)`, [plain]);
  await listener(plain, "0.0.0.0", 7000, null);

  // A container never inspected: a port it publishes may be missing.
  const blind = await host(ws.id, "blind-01");

  await listener(blind, "0.0.0.0", 3000, "node");
  await container(blind, "app", "running", null);

  // Left out unless named: an archived host, and another workspace's.
  const gone = await host(ws.id, "gone-01", true);

  await listener(gone, "0.0.0.0", 4444, "old");
  const foreign = await host(ws2.id, "foreign-01");

  await listener(foreign, "0.0.0.0", 22, "sshd");
  await listener(foreign, "0.0.0.0", 31337, "secret-" + tag);
}, 30_000);

afterAll(cleanup);

type Port = {
  host: { hostname: string };
  port: number;
  transport: string;
  local_address: string;
  binding: string;
  process: { text: string } | null;
  listener_reported: boolean | null;
  published_by_docker: string;
  container: { name: { text: string } } | null;
  swarm_service: { name: { text: string }; stack: { text: string } } | null;
};
type Out = {
  ports: Port[];
  total: number;
  by_published: Record<string, number>;
  hosts_with_gaps: number;
  hosts_with_listener_gaps: number;
  data_status: { source: string; gaps: { host: { id: string } | null }[]; more_gaps: number }[];
  notes: string[];
  next_cursor: string | null;
};

async function run(args: Record<string, unknown>, c = ctx) {
  const tool = MCP_TOOLS.find((t) => t.name === "list_listening_ports")!;

  return tool.call({ limit: 100, ...args }, c, testDeps().deps);
}

async function read(args: Record<string, unknown> = {}, c = ctx): Promise<Out> {
  const res = await run(args, c);

  if (res.isError) throw new Error(resultText(res));

  return res.structuredContent as Out;
}

const find = (out: Out, host: string, port: number, transport = "tcp") =>
  out.ports.filter((p) => p.host.hostname === host && p.port === port && p.transport === transport);

test("lists ports across hosts, all interfaces first", async () => {
  const out = await read();
  const bindings = out.ports.map((p) => p.binding);

  expect(out.total).toBe(out.ports.length);
  expect(bindings).toEqual(bindings.toSorted((a, b) => rank(a) - rank(b)));
  expect(out.ports.some((p) => p.host.hostname === "gone-01")).toBe(false);
});

const rank = (b: string) => ["all_interfaces", "specific_address", "loopback"].indexOf(b);

test("a plain listener is not published by Docker", async () => {
  const [ssh] = find(await read(), "web-01", 22);

  expect(ssh).toMatchObject({
    binding: "all_interfaces",
    local_address: "0.0.0.0",
    process: { text: "sshd" },
    published_by_docker: "no",
    container: null,
    listener_reported: true,
  });
});

test("a port published with docker-proxy on IPv4 and IPv6 is one row", async () => {
  const rows = find(await read(), "web-01", 5432);

  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    published_by_docker: "yes",
    container: { name: { text: "db" } },
    process: { text: "docker-proxy" },
    binding: "all_interfaces",
  });
});

test("a port published without any listener is still listed", async () => {
  const rows = find(await read(), "web-01", 6379);

  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    published_by_docker: "yes",
    container: { name: { text: "redis" } },
    process: null,
    listener_reported: false,
  });
});

test("a loopback publication is one row, and a stopped container's port isn't listed", async () => {
  const out = await read();

  expect(find(out, "web-01", 8081)).toHaveLength(1);
  expect(find(out, "web-01", 8081)[0]).toMatchObject({
    binding: "loopback",
    published_by_docker: "yes",
  });
  expect(find(out, "web-01", 7777)).toHaveLength(0);
});

test("a Swarm ingress port names its service; dockerd's own port is unknown", async () => {
  const out = await read();

  expect(find(out, "swarm-01", 8080)[0]).toMatchObject({
    published_by_docker: "yes",
    swarm_service: { name: { text: "shop_web" }, stack: { text: "shop" } },
  });
  expect(find(out, "swarm-01", 2377)[0]).toMatchObject({
    published_by_docker: "unknown",
    swarm_service: null,
  });
});

test("the counts per published state cover every page and follow the filters", async () => {
  const count = (out: Out) =>
    Object.fromEntries(
      ["yes", "no", "unknown"].map((s) => [
        s,
        out.ports.filter((p) => p.published_by_docker === s).length,
      ]),
    );
  const all = await read();

  expect(all.next_cursor).toBeNull();
  expect(all.by_published).toEqual(count(all));
  expect(Math.min(...Object.values(all.by_published))).toBeGreaterThan(0);

  const first = await read({ limit: 2 });

  expect(first.ports).toHaveLength(2);
  expect(first.by_published).toEqual(all.by_published);

  const one = await read({ host: "docker-plain" });

  expect(one.by_published).toEqual({ yes: 0, no: 1, unknown: 0 });
  expect(one.hosts_with_listener_gaps).toBe(0);
  expect(one.notes).toEqual([expect.stringContaining("gaps only in Docker or Swarm data: 1")]);

  const idle = await read({ host: "wrk-idle" });

  expect(idle.by_published).toEqual({ yes: 0, no: 0, unknown: 1 });
  expect(idle.notes.join()).toContain("whether Docker publishes 1 of the ports");
});

test("a container that was never inspected makes published_by_docker unknown", async () => {
  expect(find(await read(), "blind-01", 3000)[0].published_by_docker).toBe("unknown");
});

test("no Docker data for a host: unknown, not no", async () => {
  // swarm-01 has no containers:docker fact, so its ports can't be called "no".
  const out = await read({ host: "swarm-01" });

  expect(out.ports.every((p) => p.published_by_docker !== "no")).toBe(true);
});

test("the filters work alone and together", async () => {
  const byHost = await read({ host: "web-01" });

  expect(new Set(byHost.ports.map((p) => p.host.hostname))).toEqual(new Set(["web-01"]));

  const byPort = await read({ port: 22 });

  expect(byPort.ports.map((p) => p.host.hostname)).toEqual(["web-01"]);

  const byBinding = await read({ binding: "loopback" });

  expect(byBinding.ports.length).toBeGreaterThan(0);
  expect(new Set(byBinding.ports.map((p) => p.binding))).toEqual(new Set(["loopback"]));

  const specific = await read({ binding: "specific_address" });

  expect(specific.ports.map((p) => p.port)).toEqual([9100]);

  const together = await read({ host: "web-01", port: 5432, binding: "all_interfaces" });

  expect(together.ports).toHaveLength(1);
  expect((await read({ host: "web-01", port: 22, binding: "loopback" })).ports).toHaveLength(0);
});

test("an archived host is found by name, and not listed otherwise", async () => {
  expect((await read({ host: "gone-01" })).ports.map((p) => p.port)).toEqual([4444]);
  expect((await read({ port: 4444 })).ports).toHaveLength(0);
});

test("another workspace's ports and hosts never appear", async () => {
  const out = await read();

  expect(JSON.stringify(out)).not.toContain("foreign-01");
  expect(JSON.stringify(out)).not.toContain("secret-" + tag);
  expect((await run({ host: "foreign-01" })).isError).toBe(true);

  const theirs = await read({}, other);

  expect(theirs.ports.map((p) => p.host.hostname)).toEqual(["foreign-01", "foreign-01"]);
  expect(JSON.stringify(theirs)).not.toContain("web-01");
});

test("hosts that were never read are named in data_status, and counted once each", async () => {
  const res = await run({});
  const out = res.structuredContent as Out;
  const named = out.data_status.flatMap((s) => s.gaps.flatMap((g) => g.host?.id ?? []));

  expect(out.data_status.every((s) => s.more_gaps === 0)).toBe(true);
  expect(named.length).toBeGreaterThan(new Set(named).size);
  expect(out.hosts_with_gaps).toBe(new Set(named).size);
  const listeners = out.data_status
    .filter((s) => s.source.startsWith("listeners:"))
    .flatMap((s) => s.gaps.flatMap((g) => g.host?.id ?? []));

  expect(out.hosts_with_listener_gaps).toBe(new Set(listeners).size);
  expect(out.hosts_with_listener_gaps).toBeLessThan(out.hosts_with_gaps);
  expect(resultText(res)).toContain("gaps only in Docker or Swarm data");
  expect((await read({ host: "mgr-b" })).hosts_with_gaps).toBe(0);

  expect(resultText(res)).toStartWith("Missing or out-of-date data");
  expect(resultText(res)).toContain("listeners:tcp");
});

const svc = (out: Out, host: string, port = 443) => {
  const [p] = find(out, host, port);

  return { service: p.swarm_service?.name.text ?? null, docker: p.published_by_docker };
};

test("a Swarm port names the service of the host's own cluster", async () => {
  const out = await read({ port: 443 });

  expect(svc(out, "mgr-b")).toEqual({ service: "zzz_api", docker: "yes" });
  // A worker's cluster comes from its tasks.
  expect(svc(out, "wrk-b")).toEqual({ service: "zzz_api", docker: "yes" });
  // A cluster with no such service: no other cluster's.
  expect(svc(out, "mgr-c")).toEqual({ service: null, docker: "unknown" });
  // Tasks of two clusters: ambiguous, so no service.
  expect(svc(out, "wrk-both")).toEqual({ service: null, docker: "unknown" });
});

test("an ingress port whose process the agent couldn't name is matched too", async () => {
  const out = await read();

  expect(svc(out, "wrk-null")).toEqual({ service: "zzz_api", docker: "yes" });
  // On a Swarm node with no service naming it, not "no".
  expect(find(out, "wrk-b", 9999)[0].published_by_docker).toBe("unknown");
});

test("a paused container's published port is listed", async () => {
  const [p] = find(await read(), "web-01", 7778);

  expect(p).toMatchObject({ published_by_docker: "yes", container: { name: { text: "paused" } } });
});

test("a port published on IPv6 only keeps its address", async () => {
  const rows = find(await read(), "web-01", 7779);

  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ local_address: "::", published_by_docker: "yes" });
});

test("an unnamed port on a Swarm worker without tasks is unknown, outside a Swarm it is no", async () => {
  const out = await read({ port: 7000 });

  expect(find(out, "wrk-idle", 7000)[0].published_by_docker).toBe("unknown");
  expect(find(out, "docker-plain", 7000)[0].published_by_docker).toBe("no");
});
