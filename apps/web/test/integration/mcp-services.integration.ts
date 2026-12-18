// list_services against a real database: services in every state and start
// mode, the filters alone and together, values the agent couldn't read (never
// stopped or root), a DynamicUser service, hosts with several agents, and what
// stays out (archived hosts, other workspaces).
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

const one = async (sql: string, ...args: unknown[]): Promise<string> =>
  (await testPool.query<{ id: string }>(sql, args)).rows[0].id;

async function host(ws: string, hostname: string, archived = false): Promise<string> {
  return one(
    `INSERT INTO hosts (workspace_id, hostname, last_seen_at, archived_at)
     VALUES ($1, $2, now(), CASE WHEN $3 THEN now() END) RETURNING id`,
    ws,
    hostname,
    archived,
  );
}

type Svc = {
  state?: string | null;
  start?: string | null;
  runAs?: string | null;
  display?: string | null;
  binary?: string | null;
  attrs?: Record<string, unknown>;
};

async function service(hostId: string, name: string, over: Svc = {}) {
  await testPool.query(
    `INSERT INTO host_services (host_id, manager, name, display_name, start_mode, state, run_as,
                                binary_path, attrs, row_key, row_hash, first_seen_at)
     VALUES ($1, 'systemd', $2, $3, $4, $5, $6, $7, $8, $2, $2, '2026-10-01T00:00:00Z')`,
    [
      hostId,
      name,
      over.display === undefined ? `${name} description` : over.display,
      over.start === undefined ? "auto" : over.start,
      over.state === undefined ? "running" : over.state,
      over.runAs === undefined ? "root" : over.runAs,
      over.binary === undefined ? `/usr/bin/${name}` : over.binary,
      JSON.stringify(over.attrs ?? {}),
    ],
  );
}

// An agent that read the host's systemd services (or failed to) in its newest snapshot.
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

  await testPool.query(
    `INSERT INTO snapshots (host_id, agent_id, schema_version, collected_at, os_id, os_version_id,
                            os_codename, collector_status)
     VALUES ($1, $2, 1, now() - ($4 || ' seconds')::interval, 'ubuntu', '24.04', 'noble', $3)`,
    [
      hostId,
      agentId,
      JSON.stringify({
        systemd_services: status === "ok" ? { status: "ok" } : { status: "failed", error: "boom" },
      }),
      ago,
    ],
  );
}

async function readFully(workspaceId: string, hostId: string) {
  await agentRead(workspaceId, hostId, "ok");
  await testPool.query(
    `INSERT INTO host_fact_state (host_id, kind, set_hash, confirmed_at, confirmed_snapshot_id, changed_at)
     VALUES ($1, 'services:systemd', 'h', now(),
             (SELECT id FROM snapshots WHERE host_id = $1 ORDER BY collected_at DESC LIMIT 1), now())`,
    [hostId],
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

  // web-01: read in full, with services in each state, start mode and user.
  const web = await host(ws.id, "web-01");

  await readFully(ws.id, web);
  await service(web, "ssh.service", { display: "OpenBSD Secure Shell server" });
  await service(web, "nginx.service", {
    display: "A high performance web server",
    runAs: "www-data",
    binary: "/usr/sbin/nginx",
  });
  await service(web, "nginx-cache.service", {
    state: "stopped",
    start: "manual",
    attrs: { activated_by: "nginx-cache.socket" },
  });
  await service(web, "old-cron.service", { state: "stopped", start: "disabled" });
  // A masked unit can't run, so it has no user (stored empty).
  await service(web, "masked-one.service", { state: "stopped", start: "masked", runAs: "" });
  await service(web, "helper.service", { start: "static", state: "running" });
  // DynamicUser=yes: no user name, and not an unknown one.
  await service(web, "dyn.service", { runAs: "", attrs: { dynamic_user: true } });
  // A unit file the agent couldn't read: the start mode and user are unknown.
  await service(web, "blind.service", {
    state: null,
    start: "",
    runAs: "",
    binary: null,
    display: null,
    attrs: { unreadable: ["/etc/systemd/system/blind.service"] },
  });
  // A state this tool doesn't know is unknown, not stopped.
  await service(web, "weird.service", { state: "failed" });

  // twin-01: two agents read the host; each service appears once.
  const twin = await host(ws.id, "twin-01");

  await readFully(ws.id, twin);
  await agentRead(ws.id, twin, "failed", "3600");
  await service(twin, "twin.service", { display: "Twin" });

  // unread-01: the latest read failed, so the list may be out of date.
  const unread = await host(ws.id, "unread-01");

  await agentRead(ws.id, unread, "failed");
  await service(unread, "unread.service", { state: "stopped" });

  // Left out unless named: an archived host, and another workspace's.
  const gone = await host(ws.id, "gone-01", true);

  await service(gone, "old.service");
  const foreign = await host(ws2.id, "foreign-01");

  await service(foreign, "secret-" + tag + ".service", { display: "secret-" + tag });
}, 30_000);

afterAll(cleanup);

type Out = {
  services: Array<{
    host: { hostname: string };
    name: { text: string } | null;
    state: string | null;
    start_mode: string | null;
    run_as: { text: string } | null;
    dynamic_user: boolean;
    unit_file_unreadable: boolean;
    activated_by: { text: string } | null;
    missing_data: { source: string; reason: string }[];
  }>;
  total: number;
  unknown_matches: { state: number; start_mode: number; run_as: number };
  next_cursor: string | null;
  data_status: { source: string; gaps: { host: { hostname: string } | null }[] }[];
};

async function run(args: Record<string, unknown>, c = ctx) {
  const tool = MCP_TOOLS.find((t) => t.name === "list_services")!;

  return tool.call({ limit: 100, ...args }, c, testDeps().deps);
}

async function read(args: Record<string, unknown> = {}, c = ctx): Promise<Out> {
  const res = await run(args, c);

  if (res.isError) throw new Error(resultText(res));

  return res.structuredContent as Out;
}

const names = (out: Out) => out.services.map((s) => s.name?.text);

test("lists services of every host, by name, each once", async () => {
  const out = await read();
  const n = names(out);

  expect(out.total).toBe(out.services.length);
  expect(n).toEqual(n.toSorted());
  expect(n.filter((x) => x === "twin.service")).toHaveLength(1);
  expect(n).toContain("ssh.service");
  expect(n).not.toContain("old.service");
  expect(n).not.toContain("secret-" + tag + ".service");
});

test("the filters work alone and together", async () => {
  expect(names(await read({ state: "stopped" }))).toEqual(
    expect.arrayContaining(["nginx-cache.service", "old-cron.service", "masked-one.service"]),
  );
  expect(names(await read({ state: "stopped" }))).not.toContain("ssh.service");
  expect(names(await read({ start_mode: "manual" }))).toEqual(["nginx-cache.service"]);
  // Each filter excludes something: only these two are running, auto and root.
  expect(names(await read({ run_as: "root", state: "running", start_mode: "auto" }))).toEqual([
    "ssh.service",
    "twin.service",
  ]);
  expect(names(await read({ host: "web-01", state: "stopped", start_mode: "disabled" }))).toEqual([
    "old-cron.service",
  ]);
  expect(names(await read({ run_as: "www-data" }))).toEqual(["nginx.service"]);
  expect(names(await read({ host: "web-01", run_as: "www-data" }))).toEqual(["nginx.service"]);
  expect(names(await read({ host: "web-01", run_as: "www-data" }))).not.toContain("ssh.service");
  // The host limits the result: twin-01 also runs as root, and is left out.
  expect(names(await read({ host: "web-01", run_as: "root" }))).toEqual([
    "helper.service",
    "nginx-cache.service",
    "old-cron.service",
    "ssh.service",
    "weird.service",
  ]);
});

test("text matches the unit name or its description, ignoring case", async () => {
  expect(names(await read({ query: "WEB SERVER" }))).toEqual(["nginx.service"]);
  expect(names(await read({ query: "nginx" }))).toEqual(
    expect.arrayContaining(["nginx.service", "nginx-cache.service"]),
  );
});

test("a service whose state is unknown is never called stopped", async () => {
  const stopped = names(await read({ state: "stopped" }));

  expect(stopped).not.toContain("blind.service");
  expect(stopped).not.toContain("weird.service");

  const blind = (await read({ host: "web-01" })).services.find(
    (s) => s.name?.text === "blind.service",
  )!;

  expect(blind).toMatchObject({
    state: null,
    start_mode: null,
    run_as: null,
    dynamic_user: false,
    unit_file_unreadable: true,
  });
});

test("a service whose user is unknown is never called root", async () => {
  const root = names(await read({ run_as: "root" }));

  expect(root).not.toContain("blind.service");
  expect(root).not.toContain("dyn.service");
});

test("unknown values are counted when a filter can't judge them", async () => {
  expect((await read({ state: "running" })).unknown_matches.state).toBe(2);
  expect((await read({ start_mode: "auto" })).unknown_matches.start_mode).toBe(1);
  // blind.service only: a DynamicUser service has a known, non-named user.
  expect((await read({ run_as: "root" })).unknown_matches.run_as).toBe(1);
  expect((await read({})).unknown_matches).toEqual({ state: 0, start_mode: 0, run_as: 0 });
});

test("a service unknown on two filters is counted once, in the first unknown filter", async () => {
  // blind.service is unknown on the start mode and the user: counted under start mode only.
  const startRoot = await read({ start_mode: "auto", run_as: "root" });

  expect(startRoot.unknown_matches).toEqual({ state: 0, start_mode: 1, run_as: 0 });

  const stateRoot = await read({ state: "running", run_as: "root" });

  expect(stateRoot.unknown_matches).toEqual({ state: 2, start_mode: 0, run_as: 0 });

  const disabledRoot = await read({ start_mode: "disabled", run_as: "root" });

  expect(names(disabledRoot)).toEqual(["old-cron.service"]);
  expect(disabledRoot.unknown_matches).toEqual({ state: 0, start_mode: 1, run_as: 0 });
});

test("a masked service has no user, so it is not counted as an unknown user", async () => {
  // masked-one.service has no user because it can't run; blind.service is the only unknown.
  expect((await read({ run_as: "root" })).unknown_matches.run_as).toBe(1);
  expect(names(await read({ run_as: "root", host: "web-01" }))).not.toContain("masked-one.service");
});

test("a DynamicUser service has no user name, and says so", async () => {
  const dyn = (await read({ host: "web-01" })).services.find(
    (s) => s.name?.text === "dyn.service",
  )!;

  expect(dyn).toMatchObject({ run_as: null, dynamic_user: true });
});

test("the trigger unit that starts a service is returned", async () => {
  const nc = (await read({ host: "web-01" })).services.find(
    (s) => s.name?.text === "nginx-cache.service",
  )!;

  expect(nc.activated_by).toMatchObject({ text: "nginx-cache.socket" });
});

test("a host whose services list failed has a gap on its rows", async () => {
  const out = await read({ host: "unread-01" });

  expect(out.services[0].missing_data).toEqual([
    expect.objectContaining({ source: "services:systemd", reason: "failed" }),
  ]);
  expect(out.data_status.find((s) => s.source === "services:systemd")!.gaps).toEqual([
    expect.objectContaining({ host: expect.objectContaining({ hostname: "unread-01" }) }),
  ]);
});

test("an archived host is listed only when named", async () => {
  expect(names(await read({ host: "gone-01" }))).toEqual(["old.service"]);
});

test("another workspace's services are never returned", async () => {
  const mine = await read({ query: "secret-" + tag });
  const theirs = await read({ query: "secret-" + tag }, other);

  expect(mine.total).toBe(0);
  expect(names(theirs)).toEqual(["secret-" + tag + ".service"]);

  const res = await run({ host: "foreign-01" });

  expect(res.isError).toBe(true);
  expect(JSON.stringify(res)).not.toContain("secret-" + tag);
});

test("a cut list pages without losing or repeating services", async () => {
  const whole = names(await read());
  const seen: (string | undefined)[] = [];
  let cursor: string | undefined;

  do {
    const out = await read({ limit: 3, ...(cursor ? { cursor } : {}) });

    seen.push(...names(out));
    cursor = out.next_cursor ?? undefined;
  } while (cursor);

  expect(seen).toEqual(whole);
});
