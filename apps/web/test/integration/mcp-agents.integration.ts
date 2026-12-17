// list_agents against a real database: agents in each status, hosts with
// several agents, an SSH host with a pending host key, an archived host and
// the refusal it causes, collector errors, a never-pushed and a revoked agent,
// the filters alone and together, and what stays out (other workspaces). It
// also checks that no credential, key or hash reaches the output.
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, expect, test } from "bun:test";

import type { ToolContext } from "@/lib/mcp/tool";

import { cleanup, createWorkspace, testPool } from "./harness";

// After the harness has pointed the app's pool at the test database.
const { MCP_TOOLS } = await import("@/lib/mcp/registry");
const { resultText, testDeps, testViewer } = await import("@/lib/mcp/test-utils");

const tag = randomUUID().replaceAll("-", "").slice(0, 12);
// Secrets seeded in the database. None may appear in any output.
const SECRET_HASH = `secrethash-${tag}`;
const PREV_HASH = `prevhash-${tag}`;
const SSH_PUBLIC_KEY = `ssh-ed25519 PUBKEY${tag}`;
const HOST_KEY = `ssh-ed25519 HOSTKEY${tag}`;
const PENDING_KEY = `ssh-ed25519 PENDKEY${tag}`;
// A host key fingerprint the agent puts in an error text (not a column).
const FINGERPRINT = `SHA256:FP${tag}`;
const SECRETS = [
  FINGERPRINT,
  "FP" + tag,
  SECRET_HASH,
  PREV_HASH,
  SSH_PUBLIC_KEY,
  HOST_KEY,
  PENDING_KEY,
  "PUBKEY" + tag,
  "PENDKEY" + tag,
  "HOSTKEY" + tag,
];

let ctx: ToolContext;

const one = async (sql: string, ...args: unknown[]): Promise<string> =>
  (await testPool.query<{ id: string }>(sql, args)).rows[0].id;

async function host(
  ws: string,
  hostname: string,
  { label = null, archived = false }: { label?: string | null; archived?: boolean } = {},
): Promise<string> {
  return one(
    `INSERT INTO hosts (workspace_id, hostname, label, last_seen_at, archived_at)
     VALUES ($1, $2, $3, now(), CASE WHEN $4 THEN now() END) RETURNING id`,
    ws,
    hostname,
    label,
    archived,
  );
}

async function agent(
  ws: string,
  name: string,
  {
    seen = "now()",
    interval = 900,
    revoked = false,
  }: { seen?: string | null; interval?: number | null; revoked?: boolean } = {},
): Promise<string> {
  const id = await one(
    `INSERT INTO agents (workspace_id, name, agent_version, platform, push_interval_seconds,
                         last_seen_at, revoked_at, ssh_public_key)
     VALUES ($1, $2, '1.4.0', 'linux/amd64', $3,
             ${seen === null ? "NULL" : seen}, CASE WHEN $4 THEN now() END, $5)
     RETURNING id`,
    ws,
    name,
    interval,
    revoked,
    SSH_PUBLIC_KEY,
  );

  await testPool.query(
    `INSERT INTO agent_credentials (agent_id, secret_hash, previous_secret_hash, previous_expires_at)
     VALUES ($1, $2, $3, now() + interval '1 hour')`,
    [id, SECRET_HASH, PREV_HASH],
  );

  return id;
}

async function assign(
  agentId: string,
  hostId: string,
  over: {
    mode?: "local" | "ssh";
    enabled?: boolean;
    collected?: string | null;
    errorCode?: string | null;
    error?: string | null;
    keyPending?: string | null;
  } = {},
) {
  const mode = over.mode ?? "local";
  const remote = mode === "ssh";

  await testPool.query(
    `INSERT INTO agent_hosts (agent_id, host_id, mode, target_ref, address, port, username,
                              enabled, last_collected_at, last_error, last_error_code, host_key,
                              host_key_pending)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, ${over.collected === null ? "NULL" : (over.collected ?? "now()")},
             $9, $10, $11, $12)`,
    [
      agentId,
      hostId,
      mode,
      remote ? hostId : "local",
      remote ? "db.internal" : null,
      remote ? 22 : null,
      remote ? "limpet" : null,
      over.enabled ?? true,
      over.error ?? null,
      over.errorCode ?? null,
      remote ? HOST_KEY : null,
      over.keyPending ?? null,
    ],
  );
}

// The agent's newest snapshot of a host, with the given collector status.
async function snapshot(agentId: string, hostId: string, collectors: Record<string, unknown>) {
  await testPool.query(
    `INSERT INTO snapshots (host_id, agent_id, schema_version, collected_at, os_id, os_version_id,
                            os_codename, collector_status)
     VALUES ($1, $2, 1, now(), 'ubuntu', '24.04', 'noble', $3)`,
    [hostId, agentId, JSON.stringify(collectors)],
  );
}

async function refuse(agentId: string, targetRef: string, reason: string, hostname: string | null) {
  await testPool.query(
    `INSERT INTO agent_refusals (agent_id, target_ref, reason, hostname, refused_at)
     VALUES ($1, $2, $3, $4, '2026-12-15T09:00:00Z')`,
    [agentId, targetRef, reason, hostname],
  );
}

beforeAll(async () => {
  const ws = await createWorkspace();
  const ws2 = await createWorkspace();

  ctx = {
    viewer: { ...testViewer, workspaceId: ws.id, slug: ws.slug },
    dashboardUrl: (p) => `https://limpet.example.com/dashboard/${ws.slug}${p}`,
  };

  // web-agent: online, reads its own machine and an SSH host with a pending
  // key and a connection error. Its local host has a failed collector.
  const webHost = await host(ws.id, "web-01");
  const dbHost = await host(ws.id, "db-1", { label: "prod-db" });
  const web = await agent(ws.id, "web-agent");

  await assign(web, webHost);
  await snapshot(web, webHost, {
    systemd_services: { status: "failed", error: "unit list unreadable" },
    docker_images: { status: "skipped", reason: "docker is not installed" },
    deb_packages: { status: "ok" },
  });
  await assign(web, dbHost, {
    mode: "ssh",
    errorCode: "host_key_mismatch",
    error: `host key ${FINGERPRINT} changed`,
    keyPending: PENDING_KEY,
    collected: null,
    enabled: false,
  });
  // The agent tried this host two hours ago; it is paused, so the error is old.
  await testPool.query(
    `UPDATE agent_hosts SET last_attempt_at = now() - interval '2 hours'
     WHERE agent_id = $1 AND host_id = $2`,
    [web, dbHost],
  );

  // old-agent: silent for a day, so stale. Its own host is archived, and its
  // newest push was refused for that reason.
  const oldHost = await host(ws.id, "old-01", { archived: true });
  const old = await agent(ws.id, "old-agent", { seen: "now() - interval '1 day'" });

  await assign(old, oldHost);
  await refuse(old, "local", "host_archived", "old-01.lan");

  // never-agent: never pushed, so no host and no version.
  const never = await agent(ws.id, "never-agent", { seen: null, interval: null });

  await testPool.query(`UPDATE agents SET agent_version = NULL, platform = NULL WHERE id = $1`, [
    never,
  ]);

  // gone-agent: revoked, with a push refused for size, its host not assigned.
  // Its refused hostname is "big-1", which a query finds it by.
  const gone = await agent(ws.id, "gone-agent", { revoked: true });

  await refuse(gone, "local", "too_large", "big-1");

  // Another workspace's agent and host: never listed here.
  const foreignHost = await host(ws2.id, "foreign-01");
  const foreign = await agent(ws2.id, "foreign-agent-" + tag);

  await assign(foreign, foreignHost);
}, 30_000);

afterAll(cleanup);

test("an agent with more than 20 hosts keeps the ones asked for and the ones with problems", async () => {
  const ws = await createWorkspace();
  const c: ToolContext = { ...ctx, viewer: { ...ctx.viewer, workspaceId: ws.id, slug: ws.slug } };
  const many = await agent(ws.id, "many-agent");
  const same: string[] = [];

  // 22 hosts with one name, so only the id orders them, then three after them.
  for (let i = 0; i < 22; i++) {
    const id = await host(ws.id, "aaa-host");

    same.push(id);
    await assign(many, id, { mode: "ssh" });
  }

  const broken = await host(ws.id, "yyy-broken");

  await assign(many, broken, { mode: "ssh", errorCode: "unreachable" });

  const asked = await host(ws.id, "zzz-1", { label: "Asked For" });

  await assign(many, asked, { mode: "ssh" });

  const refusedHost = await host(ws.id, "zzz-2");

  await assign(many, refusedHost, { mode: "ssh" });
  await refuse(many, refusedHost, "too_large", null);

  const item = (await read({ query: "asked for" }, c)).agents[0];

  expect(item.hosts.map((h) => h.host.id)).toEqual([
    asked,
    broken,
    refusedHost,
    ...same.toSorted().slice(0, 17),
  ]);
  expect(item.hosts_omitted).toBe(5);
});

type Untrusted = { untrusted: true; source: string; text: string; truncated: boolean };

type Item = {
  id: string;
  name: string;
  status: string;
  agent_version: string | null;
  push_interval_seconds: number | null;
  last_seen_at: string | null;
  hosts: {
    host: { id: string; hostname: string; label: string | null; archived: boolean };
    mode: string;
    enabled: boolean;
    last_collected_at: string | null;
    last_attempt_at: string | null;
    error_code: string | null;
    error_is_old: boolean;
    host_key_pending: boolean;
    collector_errors: { collector: Untrusted; error: Untrusted | null }[] | null;
    collectors_skipped: { collector: Untrusted; reason: Untrusted | null }[] | null;
  }[];
  hosts_omitted: number;
  refusals: {
    reason: string;
    host: {
      id: string;
      hostname: string;
      label: string | null;
      archived: boolean;
      dashboard_url: string;
    } | null;
    hostname: Untrusted | null;
    refused_at: string;
  }[];
};

type Out = { agents: Item[]; total: number; next_cursor: string | null; dashboard_url: string };

async function run(args: Record<string, unknown>, c = ctx) {
  const tool = MCP_TOOLS.find((t) => t.name === "list_agents")!;

  return tool.call({ limit: 100, ...args }, c, testDeps().deps);
}

async function read(args: Record<string, unknown> = {}, c = ctx): Promise<Out> {
  const res = await run(args, c);

  if (res.isError) throw new Error(resultText(res));

  return res.structuredContent as Out;
}

const names = (out: Out) => out.agents.map((a) => a.name);

test("lists every agent of the workspace, each once, and no other workspace's", async () => {
  const out = await read();

  expect(out.total).toBe(4);
  expect(names(out).toSorted()).toEqual(["gone-agent", "never-agent", "old-agent", "web-agent"]);
  expect(out.agents.some((a) => a.name.startsWith("foreign-agent"))).toBe(false);
  expect(out.next_cursor).toBeNull();
});

test("the status filter works alone, each status on its own agents", async () => {
  expect(names(await read({ status: "online" }))).toEqual(["web-agent"]);
  expect(names(await read({ status: "stale" }))).toEqual(["old-agent"]);
  expect(names(await read({ status: "revoked" }))).toEqual(["gone-agent"]);
  expect(names(await read({ status: "never" }))).toEqual(["never-agent"]);
});

test("the query matches an agent's name or any host's name or label, ignoring case", async () => {
  expect(names(await read({ query: "NEVER" }))).toEqual(["never-agent"]);
  // A host's label, on the SSH host of web-agent.
  expect(names(await read({ query: "prod-db" }))).toEqual(["web-agent"]);
  // An archived host is found by name too.
  expect(names(await read({ query: "old-01" }))).toEqual(["old-agent"]);
  expect(names(await read({ query: "no-such-thing" }))).toEqual([]);
});

test("the filters work together, and each one excludes something", async () => {
  expect(names(await read({ query: "web", status: "online" }))).toEqual(["web-agent"]);
  // web matches web-agent, which is online, not stale.
  expect(names(await read({ query: "web", status: "stale" }))).toEqual([]);
  expect(names(await read({ query: "prod-db", status: "revoked" }))).toEqual([]);
});

test("an archived host is listed and marked, and the refusal it caused shows the reason", async () => {
  const old = (await read({ status: "stale" })).agents[0];

  expect(old.hosts).toEqual([
    expect.objectContaining({
      host: expect.objectContaining({ hostname: "old-01", archived: true }),
    }),
  ]);
  expect(old.refusals).toEqual([
    {
      reason: "host_archived",
      host: expect.objectContaining({ hostname: "old-01", archived: true }),
      hostname: {
        untrusted: true,
        text: "old-01.lan",
        truncated: false,
        source: expect.any(String),
      },
      refused_at: "2026-12-15T09:00:00.000Z",
    },
  ]);
});

test("an SSH host shows its pending key, error and that it isn't collected", async () => {
  const web = (await read({ status: "online" })).agents[0];
  const db = web.hosts.find((h) => h.host.hostname === "db-1")!;

  expect(db).toMatchObject({
    mode: "ssh",
    enabled: false,
    last_collected_at: null,
    error_code: "host_key_mismatch",
    host_key_pending: true,
  });

  const local = web.hosts.find((h) => h.host.hostname === "web-01")!;

  expect(local).toMatchObject({ mode: "local", enabled: true, host_key_pending: false });
  expect(local.last_collected_at).not.toBeNull();
  expect(local.collector_errors).toEqual([
    {
      collector: expect.objectContaining({ text: "systemd_services" }),
      error: {
        untrusted: true,
        text: "unit list unreadable",
        truncated: false,
        source: expect.any(String),
      },
    },
  ]);
});

test("collectors that are ok or skipped are not errors", async () => {
  const local = (await read({ status: "online" })).agents[0].hosts.find(
    (h) => h.host.hostname === "web-01",
  )!;

  expect(local.collector_errors!.map((c) => c.collector.text)).not.toContain("docker_images");
  expect(local.collector_errors!.map((c) => c.collector.text)).not.toContain("deb_packages");
  expect(local.collectors_skipped!.map((c) => c.collector.text)).toEqual(["docker_images"]);
});

test("a skipped collector is listed with its reason, and a paused host's old error is marked", async () => {
  const web = (await read({ status: "online" })).agents[0];
  const local = web.hosts.find((h) => h.host.hostname === "web-01")!;
  const db = web.hosts.find((h) => h.host.hostname === "db-1")!;

  expect(local.collectors_skipped).toEqual([
    {
      collector: expect.objectContaining({ text: "docker_images" }),
      reason: expect.objectContaining({ text: "docker is not installed" }),
    },
  ]);
  expect(db.last_attempt_at).not.toBeNull();
  expect(db.error_is_old).toBe(true);
  expect(local.error_is_old).toBe(false);
});

test("a search finds an agent by the hostname of a refused push, within the organization", async () => {
  expect(names(await read({ query: "big-1" }))).toEqual(["gone-agent"]);
  expect(names(await read({ query: "big-1", status: "revoked" }))).toEqual(["gone-agent"]);
  expect(names(await read({ query: "big-1", status: "online" }))).toEqual([]);
  // The match ignores case.
  expect(names(await read({ query: "BIG-1" }))).toEqual(["gone-agent"]);
});

test("a never-pushed agent has no version, interval, last seen or hosts, and says so", async () => {
  const never = (await read({ status: "never" })).agents[0];

  expect(never).toMatchObject({
    agent_version: null,
    push_interval_seconds: null,
    last_seen_at: null,
    hosts: [],
    refusals: [],
  });
});

test("a revoked agent keeps its refusal, with no host still assigned", async () => {
  const gone = (await read({ status: "revoked" })).agents[0];

  expect(gone.refusals).toEqual([
    {
      reason: "too_large",
      host: null,
      hostname: { untrusted: true, text: "big-1", truncated: false, source: expect.any(String) },
      refused_at: "2026-12-15T09:00:00.000Z",
    },
  ]);
});

test("no credential, key or hash is in the output, in any form", async () => {
  const res = await run({});
  const text = resultText(res);
  const json = JSON.stringify(res.structuredContent);

  for (const secret of SECRETS) {
    expect(text).not.toContain(secret);
    expect(json).not.toContain(secret);
  }

  // The fingerprint is replaced by a marker, so no fingerprint value remains.
  expect(json).not.toMatch(/SHA256:[A-Za-z0-9]/);
  expect(json).toContain("SHA256:[removed]");

  // The agent's own key-material column names aren't in the output either.
  for (const key of [
    '"secret_hash"',
    '"previous_',
    '"ssh_public_key"',
    '"host_key"',
    '"enrolled_by"',
    '"address"',
    '"username"',
  ])
    expect(json).not.toContain(key);
});
