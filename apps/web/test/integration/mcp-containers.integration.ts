// list_containers against a real database: containers in every state, the
// filters alone and together, what a container that was never inspected
// shows, hosts with several agents, and what stays out (archived hosts, other
// workspaces).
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

type Detail = {
  ports: unknown[] | null;
  networks: string[] | null;
  mode: string | null;
  privileged: boolean | null;
  restart: string | null;
  mounts: unknown[] | null;
};

const INSPECTED: Detail = {
  ports: [],
  networks: ["bridge"],
  mode: "bridge",
  privileged: false,
  restart: "no",
  mounts: [],
};
const BLIND: Detail = {
  ports: null,
  networks: null,
  mode: null,
  privileged: null,
  restart: null,
  mounts: null,
};

async function container(
  hostId: string,
  name: string,
  state: string | null,
  over: Partial<Detail> & {
    image?: string;
    compose?: [string, string];
    swarm?: [string, string];
    labels?: Record<string, string>;
    started?: boolean;
    error?: string;
  } = {},
) {
  const d = { ...INSPECTED, ...over };

  await testPool.query(
    `INSERT INTO host_containers (host_id, container_id, name, image, image_id, state,
                                  compose_project, compose_service, swarm_stack, swarm_service_name,
                                  labels, ports, networks, network_mode, privileged, restart_policy,
                                  mounts, started_at, inspect_error, row_key, row_hash, detail_hash, live_hash,
                                  first_seen_at)
     VALUES ($1, $2, $3, $4, 'sha256:' || $2, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15,
             $16, CASE WHEN $17 THEN now() END, $18, $2, $2, $2, $2, '2026-10-01T00:00:00Z')`,
    [
      hostId,
      `${name}-${tag}`,
      name,
      over.image ?? "alpine:3",
      state,
      over.compose?.[0] ?? null,
      over.compose?.[1] ?? null,
      over.swarm?.[0] ?? null,
      over.swarm?.[1] ?? null,
      JSON.stringify(over.labels ?? {}),
      d.ports && JSON.stringify(d.ports),
      d.networks,
      d.mode,
      d.privileged,
      d.restart,
      d.mounts && JSON.stringify(d.mounts),
      over.started ?? state === "running",
      over.error ?? null,
    ],
  );
}

// An agent that read the host's containers (or failed to) in its newest snapshot.
async function agentRead(workspaceId: string, hostId: string, status: "ok" | "failed", ago = "0") {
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
     VALUES ($1, $2, 1, now() - ($4 || ' seconds')::interval, 'ubuntu', '24.04', 'noble', $3)
     RETURNING id`,
    hostId,
    agentId,
    JSON.stringify({
      docker_containers: status === "ok" ? { status: "ok" } : { status: "failed", error: "boom" },
    }),
    ago,
  );

  return snap;
}

async function readFully(workspaceId: string, hostId: string) {
  const snap = await agentRead(workspaceId, hostId, "ok");

  await testPool.query(
    `INSERT INTO host_fact_state (host_id, kind, set_hash, confirmed_at, confirmed_snapshot_id, changed_at)
     VALUES ($1, 'containers:docker', 'h', now(), $2, now())`,
    [hostId, snap],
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

  // web-01: read in full; one container in each state.
  const web = await host(ws.id, "web-01");

  await readFully(ws.id, web);
  await container(web, "db", "running", {
    image: "postgres:16",
    compose: ["shop", "database"],
    privileged: true,
    ports: [{ host_ip: "0.0.0.0", host_port: 5432, container_port: 5432, proto: "tcp" }],
    networks: ["shop_default", "backend"],
    labels: { "com.docker.compose.project": "shop" },
    mounts: [
      {
        type: "bind",
        source: "/var/run/docker.sock",
        destination: "/var/run/docker.sock",
        rw: true,
      },
      { type: "volume", source: "/var/lib/docker/volumes/pg", destination: "/data", rw: false },
    ],
  });
  await container(web, "web", "running", { image: "nginx:1.27", compose: ["shop", "web"] });
  await container(web, "paused-one", "paused", { privileged: true });
  await container(web, "restarting-one", "restarting");
  await container(web, "stopped", "exited", { started: false });
  await container(web, "made", "created", { started: false });
  await container(web, "gone", "dead", { started: false });
  await container(web, "leaving", "removing");
  // Two Swarm stacks on one host: each container keeps its own stack and service.
  await container(web, "task-a", "running", { swarm: ["stack-a", "stack-a_api"] });
  await container(web, "task-b", "running", { swarm: ["stack-b", "stack-b_api"] });

  // A container never inspected: unknown details, not empty ones.
  await container(web, "blind", "running", BLIND);

  // Its latest inspect failed: the old details stay, but may be out of date.
  await container(web, "failed-inspect", "running", { privileged: false, error: "boom" });
  // No state was reported.
  await container(web, "no-state", null, BLIND);

  // two-agents: the older agent's read failed, the newer one's was fine.
  const twin = await host(ws.id, "twin-01");

  await readFully(ws.id, twin);
  await agentRead(ws.id, twin, "failed", "3600");
  await container(twin, "twin", "running");

  // No Docker data at all for this host: an empty list says nothing.
  const unread = await host(ws.id, "unread-01");

  await container(unread, "unread", "running", { networks: [] });

  // Left out unless named: an archived host, and another workspace's.
  const gone = await host(ws.id, "gone-01", true);

  await container(gone, "old", "running", { privileged: true });
  const foreign = await host(ws2.id, "foreign-01");

  await container(foreign, "secret-" + tag, "running", { privileged: true });
}, 30_000);

afterAll(cleanup);

type Mount = { host_path: { text: string } | null; read_only: boolean; type: { text: string } };
type Container = {
  host: { hostname: string };
  name: { text: string };
  state: string | null;
  inspected: boolean;
  privileged: boolean | null;
  published_ports: unknown[] | null;
  networks: { text: string }[] | null;
  mounts: Mount[] | null;
  labels: { key: { text: string } }[];
  swarm_stack: { text: string } | null;
  swarm_service: { text: string } | null;
  compose_project: { text: string } | null;
  first_seen_at: string;
  missing_data: { source: string }[];
};
type Out = {
  unknown_matches: { privileged: number; state: number };
  containers: Container[];
  total: number;
  next_cursor: string | null;
  data_status: unknown[];
};

async function run(args: Record<string, unknown>, c = ctx) {
  const tool = MCP_TOOLS.find((t) => t.name === "list_containers")!;

  return tool.call({ limit: 100, ...args }, c, testDeps().deps);
}

async function read(args: Record<string, unknown> = {}, c = ctx): Promise<Out> {
  const res = await run(args, c);

  if (res.isError) throw new Error(resultText(res));

  return res.structuredContent as Out;
}

const names = (out: Out) => out.containers.map((c) => c.name.text);
const get = (out: Out, name: string) => out.containers.find((c) => c.name.text === name)!;

test("lists containers of every state across hosts, by name", async () => {
  const out = await read();
  const n = names(out);

  expect(out.total).toBe(out.containers.length);
  expect(n).toEqual(n.toSorted());
  expect(out.containers.map((c) => c.state)).toEqual(
    expect.arrayContaining([
      "running",
      "paused",
      "restarting",
      "exited",
      "created",
      "dead",
      "removing",
    ]),
  );
  expect(n).not.toContain("old");
  expect(n).not.toContain("secret-" + tag);
  expect(get(out, "stopped").state).toBe("exited");
  expect(get(out, "db").first_seen_at).toBe("2026-10-01T00:00:00.000Z");
});

test("the details of an inspected container: ports, networks, mounts, host paths", async () => {
  const db = get(await read(), "db");

  expect(db).toMatchObject({
    inspected: true,
    privileged: true,
    compose_project: { text: "shop" },
    published_ports: [{ host_port: 5432, container_port: 5432, protocol: "tcp" }],
    networks: [{ text: "shop_default" }, { text: "backend" }],
    labels: [{ key: { text: "com.docker.compose.project" } }],
  });
  expect(db.mounts![0]).toMatchObject({
    type: { text: "bind" },
    host_path: { text: "/var/run/docker.sock" },
    read_only: false,
  });
  expect(db.mounts![1]).toMatchObject({ host_path: null, read_only: true });
  expect(db.missing_data).toEqual([]);
});

test("a container that was never inspected has unknown details, not empty ones", async () => {
  const out = await read({ host: "web-01" });
  const blind = get(out, "blind");

  expect(blind).toMatchObject({
    inspected: false,
    privileged: null,
    published_ports: null,
    networks: null,
    mounts: null,
  });
  // One that was inspected and has none says so.
  expect(get(out, "web")).toMatchObject({ inspected: true, published_ports: [], mounts: [] });
});

test("filters work alone and together", async () => {
  expect(names(await read({ state: "exited" }))).toEqual(["stopped"]);
  expect(names(await read({ state: "running", host: "web-01" }))).toContain("blind");
  expect(names(await read({ query: "POSTGRES" }))).toEqual(["db"]);
  expect(names(await read({ query: "shop" }))).toEqual(["db", "web"]);
  expect(names(await read({ query: "stack-b_api" }))).toEqual(["task-b"]);
  expect(names(await read({ query: "stack-a" }))).toEqual(["task-a"]);
  expect(names(await read({ query: "nginx" }))).toEqual(["web"]);
  expect(names(await read({ query: "100%" }))).toEqual([]);
  expect(names(await read({ privileged: true }))).toEqual(["db", "paused-one"]);
  expect(names(await read({ privileged: true, state: "paused" }))).toEqual(["paused-one"]);
  expect(names(await read({ privileged: true, query: "shop", state: "running" }))).toEqual(["db"]);
  expect(names(await read({ privileged: true, query: "nginx" }))).toEqual([]);
  expect(await read({ host: "twin-01", query: "twin", state: "running" })).toMatchObject({
    total: 1,
  });
});

test("privileged false doesn't include containers never inspected", async () => {
  const n = names(await read({ privileged: false, host: "web-01" }));

  expect(n).toContain("web");
  expect(n).not.toContain("blind");
  expect(n).not.toContain("db");
});

test("a Swarm task keeps its own stack and service", async () => {
  const out = await read();

  expect(get(out, "task-a")).toMatchObject({
    swarm_stack: { text: "stack-a" },
    swarm_service: { text: "stack-a_api" },
  });
  expect(get(out, "task-b")).toMatchObject({
    swarm_stack: { text: "stack-b" },
    swarm_service: { text: "stack-b_api" },
  });
});

test("a host with two agents is judged by the best one", async () => {
  const out = await read({ host: "twin-01" });

  expect(get(out, "twin").missing_data).toEqual([]);
  expect(out.data_status).toEqual([
    expect.objectContaining({ source: "containers:docker", gaps: [] }),
  ]);
});

test("a host whose Docker data was never read: empty becomes unknown", async () => {
  const out = await read({ host: "unread-01" });
  const c = get(out, "unread");

  expect(c.missing_data[0]).toMatchObject({ source: "containers:docker" });
  expect(c).toMatchObject({
    privileged: null,
    published_ports: null,
    mounts: null,
    networks: null,
  });
  expect(resultText(await run({ host: "unread-01" }))).toStartWith("Missing or out-of-date data");
});

test("an archived host is listed only when named", async () => {
  expect(names(await read({ host: "gone-01" }))).toEqual(["old"]);
});

test("another workspace's containers are never returned", async () => {
  const mine = await read({ query: "secret-" + tag });
  const theirs = await read({ query: "secret-" + tag }, other);

  expect(mine.total).toBe(0);
  expect(names(theirs)).toEqual(["secret-" + tag]);
  expect((await read({}, other)).total).toBe(1);

  const res = await run({ host: ids["foreign-01"] });

  expect(res.isError).toBe(true);
  expect(JSON.stringify(res)).not.toContain("secret-" + tag);
});

test("a cut list pages without losing or repeating containers", async () => {
  const whole = names(await read());
  const seen: string[] = [];
  let cursor: string | undefined;

  do {
    const out = await read({ limit: 4, ...(cursor ? { cursor } : {}) });

    seen.push(...names(out));
    cursor = out.next_cursor ?? undefined;
  } while (cursor);

  expect(seen).toEqual(whole);
});

test("nothing says a port is public, exposed or blocked", async () => {
  const text = resultText(await run({}));

  expect(text).not.toMatch(/\b(public|publicly|exposed|exposure|blocked|internet)\b/i);
});

test("a failed inspect makes the old details unknown", async () => {
  const out = await read({ host: "web-01", query: "failed-inspect" });
  const c = get(out, "failed-inspect");

  expect(c).toMatchObject({ privileged: null, published_ports: null, mounts: null });
  expect(resultText(await run({ host: "web-01", query: "failed-inspect" }))).toContain(
    "from an earlier read and can be out of date",
  );
});

test("privileged filters count the containers whose value is unknown", async () => {
  const yes = await read({ privileged: true });

  expect(names(yes)).toEqual(["db", "paused-one"]);
  // blind: never inspected; failed-inspect: its false can't be trusted;
  // unread: on a host with no Docker data.
  expect(yes.unknown_matches.privileged).toBe(4);

  const no = await read({ privileged: false });

  expect(names(no)).not.toContain("failed-inspect");
  expect(names(no)).not.toContain("unread");
  expect(names(no)).not.toContain("blind");
  expect(no.unknown_matches.privileged).toBe(4);

  const none = await read({ privileged: true, host: "unread-01" });

  expect(none).toMatchObject({ total: 0, unknown_matches: { privileged: 1 } });
  expect(resultText(await run({ privileged: true, host: "unread-01" }))).toContain(
    "No containers are known to match",
  );
  expect((await read()).unknown_matches).toEqual({ privileged: 0, state: 0 });
});

test("a state filter counts the containers without a known state", async () => {
  const out = await read({ state: "running", host: "web-01" });

  expect(names(out)).not.toContain("no-state");
  expect(out.unknown_matches.state).toBe(1);
  expect(
    (await read({ state: "running", host: "web-01", query: "db" })).unknown_matches.state,
  ).toBe(0);
});

test("a container unknown on both filters is counted once", async () => {
  // no-state is never inspected and has no state: counted under privileged only, with blind and failed-inspect.
  const both = await read({ privileged: true, state: "running", host: "web-01" });

  expect(both.unknown_matches).toEqual({ privileged: 3, state: 0 });
  expect(both.containers.map((c) => c.name)).not.toContain("no-state");

  const text = resultText(await run({ privileged: false, state: "paused", host: "web-01" }));

  expect(text).toContain("may also match: ");
  expect(text).not.toContain("No containers match");
});
