// list_host_users against a real database: the filters alone and together,
// an account on several hosts, admin and login shell, an account whose host's
// users data failed, a removed account, archived hosts and other workspaces.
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

type Acct = {
  uid?: number;
  shell?: string | null;
  groups?: string[];
  login?: boolean;
  admin?: boolean;
  removed?: boolean;
};

// A local account, its row key being its name (one per host).
async function account(hostId: string, name: string, over: Acct = {}) {
  await testPool.query(
    `INSERT INTO host_users (host_id, name, uid, gid, home, shell, groups, login_shell, admin,
                             row_key, row_hash, first_seen_at, removed_at)
     VALUES ($1, $2, $3, $3, $4, $5, $6, $7, $8, $2, $2, '2026-10-01T00:00:00Z', $9)`,
    [
      hostId,
      name,
      over.uid ?? 1000,
      `/home/${name}`,
      over.shell === undefined ? "/bin/bash" : over.shell,
      over.groups ?? [name],
      over.login ?? true,
      over.admin ?? false,
      over.removed ? "2026-11-01T00:00:00Z" : null,
    ],
  );
}

// An agent that read the host's local users (or failed to) in its newest snapshot.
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
        local_users: status === "ok" ? { status: "ok" } : { status: "failed", error: "boom" },
      }),
      ago,
    ],
  );
}

async function readFully(workspaceId: string, hostId: string) {
  await agentRead(workspaceId, hostId, "ok");
  await testPool.query(
    `INSERT INTO host_fact_state (host_id, kind, set_hash, confirmed_at, confirmed_snapshot_id, changed_at)
     VALUES ($1, 'users:local', 'h', now(),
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

  // web-01: read in full. Admin by uid 0, the sudo group, the wheel group (with
  // no login shell), and neither; a login shell with and without a login.
  const web = await host(ws.id, "web-01");

  await readFully(ws.id, web);
  await account(web, "root", { uid: 0, groups: ["root"], admin: true });
  await account(web, "alice", { groups: ["alice", "sudo"], admin: true });
  await account(web, "bob", { groups: ["bob", "docker"] });
  await account(web, "svc", {
    uid: 998,
    groups: ["svc", "wheel"],
    shell: "/usr/sbin/nologin",
    login: false,
    admin: true,
  });
  await account(web, "ghost", { uid: 1002, shell: "/usr/sbin/nologin", login: false });
  // Removed since it was first seen: not an account any more.
  await account(web, "former", { removed: true });

  // twin-01: two agents read the host; alice appears once, as on web-01.
  const twin = await host(ws.id, "twin-01");

  await readFully(ws.id, twin);
  await agentRead(ws.id, twin, "failed", "3600");
  await account(twin, "alice", { groups: ["alice", "sudo"], admin: true });
  await account(twin, "dave", { uid: 1003 });

  // unread-01: the latest read failed, so the list may be out of date.
  const unread = await host(ws.id, "unread-01");

  await agentRead(ws.id, unread, "failed");
  await account(unread, "carol", { uid: 1004 });

  // Left out unless named: an archived host, and another workspace's.
  const gone = await host(ws.id, "gone-01", true);

  await account(gone, "old");
  const foreign = await host(ws2.id, "foreign-01");

  await account(foreign, "secret-" + tag, { groups: ["secret-" + tag] });
}, 30_000);

afterAll(cleanup);

type Out = {
  users: Array<{
    host: { hostname: string };
    name: { text: string } | null;
    uid: number;
    groups: { text: string }[];
    admin: boolean;
    login_shell: boolean;
    missing_data: { source: string; reason: string }[];
  }>;
  total: number;
  next_cursor: string | null;
  data_status: { source: string; gaps: { host: { hostname: string } | null }[] }[];
};

async function run(args: Record<string, unknown>, c = ctx) {
  const tool = MCP_TOOLS.find((t) => t.name === "list_host_users")!;

  return tool.call({ limit: 100, ...args }, c, testDeps().deps);
}

async function read(args: Record<string, unknown> = {}, c = ctx): Promise<Out> {
  const res = await run(args, c);

  if (res.isError) throw new Error(resultText(res));

  return res.structuredContent as Out;
}

const names = (out: Out) => out.users.map((u) => u.name?.text);
const hostsOf = (out: Out) => out.users.map((u) => `${u.name?.text}@${u.host.hostname}`);

test("lists the accounts of every host by name, each once, without removed ones", async () => {
  const out = await read();

  expect(names(out)).toEqual(["alice", "alice", "bob", "carol", "dave", "ghost", "root", "svc"]);
  expect(out.total).toBe(out.users.length);
  expect(names(out)).not.toContain("former");
  expect(names(out)).not.toContain("old");
  expect(names(out)).not.toContain("secret-" + tag);
});

test("admin_only is admin by uid 0, sudo, wheel or adm, and nothing else", async () => {
  expect(names(await read({ admin_only: true }))).toEqual(["alice", "alice", "root", "svc"]);
});

test("login_only leaves out a nologin account, admin or not", async () => {
  expect(names(await read({ login_only: true }))).toEqual([
    "alice",
    "alice",
    "bob",
    "carol",
    "dave",
    "root",
  ]);
});

test("admin_only and login_only together", async () => {
  // svc is an admin, but its shell is nologin.
  expect(names(await read({ admin_only: true, login_only: true }))).toEqual([
    "alice",
    "alice",
    "root",
  ]);
});

test("the query matches the name or a group, ignoring case", async () => {
  expect(names(await read({ query: "ALICE" }))).toEqual(["alice", "alice"]);
  expect(names(await read({ query: "sudo" }))).toEqual(["alice", "alice"]);
  expect(names(await read({ query: "docker" }))).toEqual(["bob"]);
  expect(names(await read({ query: "wheel" }))).toEqual(["svc"]);
  expect(names(await read({ query: "nobody" }))).toEqual([]);
});

test("the filters work together with the host", async () => {
  expect(hostsOf(await read({ host: "web-01", admin_only: true }))).toEqual([
    "alice@web-01",
    "root@web-01",
    "svc@web-01",
  ]);
  expect(hostsOf(await read({ host: "twin-01", admin_only: true }))).toEqual(["alice@twin-01"]);
  expect(names(await read({ host: "web-01", query: "sudo", login_only: true }))).toEqual(["alice"]);
  expect(names(await read({ host: "web-01", query: "docker", admin_only: true }))).toEqual([]);
  expect(names(await read({ host: "twin-01" }))).toEqual(["alice", "dave"]);
});

test("an account has its uid, groups, admin and login shell as read", async () => {
  const web = await read({ host: "web-01" });
  const svc = web.users.find((u) => u.name?.text === "svc")!;

  expect(svc).toMatchObject({ uid: 998, admin: true, login_shell: false });
  expect(svc.groups.map((g) => g.text)).toEqual(["svc", "wheel"]);
  expect(web.users.find((u) => u.name?.text === "root")!).toMatchObject({ uid: 0 });
});

test("a host whose users list failed has a gap on its rows", async () => {
  const out = await read({ host: "unread-01" });

  expect(out.users[0].missing_data).toEqual([
    expect.objectContaining({ source: "users:local", reason: "failed" }),
  ]);
  expect(out.data_status.find((s) => s.source === "users:local")!.gaps).toEqual([
    expect.objectContaining({ host: expect.objectContaining({ hostname: "unread-01" }) }),
  ]);
  expect(names(await read({}))).toContain("carol");
  expect((await read({})).users.find((u) => u.name?.text === "carol")!.missing_data).toEqual([
    expect.objectContaining({ source: "users:local", reason: "failed" }),
  ]);
});

test("a host with a good read and a failed one still shows each account once", async () => {
  // twin-01 has a failed second agent; the good read decides, so alice is not a gap.
  const out = await read({ host: "twin-01" });

  expect(out.users.every((u) => u.missing_data.length === 0)).toBe(true);
});

test("an archived host is listed only when named", async () => {
  expect(names(await read({ host: "gone-01" }))).toEqual(["old"]);
});

test("another workspace's accounts are never returned", async () => {
  const mine = await read({ query: "secret-" + tag });
  const theirs = await read({ query: "secret-" + tag }, other);

  expect(mine.total).toBe(0);
  expect(names(theirs)).toEqual(["secret-" + tag]);

  const res = await run({ host: "foreign-01" });

  expect(res.isError).toBe(true);
  expect(JSON.stringify(res)).not.toContain("secret-" + tag);
});

test("a cut list pages without losing or repeating accounts", async () => {
  const whole = hostsOf(await read());
  const seen: (string | undefined)[] = [];
  let cursor: string | undefined;

  do {
    const out = await read({ limit: 3, ...(cursor ? { cursor } : {}) });

    seen.push(...hostsOf(out));
    cursor = out.next_cursor ?? undefined;
  } while (cursor);

  expect(seen).toEqual(whole);
});
