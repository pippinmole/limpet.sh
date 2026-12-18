// Pages through every MCP list tool against a real database: following
// next_cursor returns each item once, in the order of one big page. The seed
// is full of ties (equal severities and times, one vulnerability in several
// images), so a query without a unique last sort key can fail here.
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, expect, test } from "bun:test";

import type { ToolContext } from "@/lib/mcp/tool";
import reportExample from "@/lib/report-snapshot.example.json";

import { cleanup, createWorkspace, testPool } from "./harness";

// After the harness has pointed the app's pool at the test database.
const { MCP_TOOLS } = await import("@/lib/mcp/registry");
const { resultText, testDeps, testViewer } = await import("@/lib/mcp/test-utils");

const tag = randomUUID().slice(0, 8);
const PKG = `pkg-${tag}`;
const GONE = `gone-${tag}-`;
const imageIds = Array.from({ length: 5 }, () => "sha256:" + randomUUID().replaceAll("-", ""));

let ctx: ToolContext;

const ids = async (sql: string, ...args: unknown[]): Promise<string[]> =>
  (await testPool.query<{ id: string }>(sql, args)).rows.map((r) => r.id);

beforeAll(async () => {
  const { id: workspaceId, slug } = await createWorkspace();

  ctx = {
    viewer: { ...testViewer, workspaceId, slug },
    dashboardUrl: (p) => `https://limpet.example.com/dashboard/${slug}${p}`,
  };
  const hosts = await ids(
    `INSERT INTO hosts (workspace_id, hostname, last_seen_at)
     SELECT $1, 'page-' || n, now() FROM generate_series(1, 5) n RETURNING id`,
    workspaceId,
  );

  // Something else for list_attention_items than the vulnerabilities.
  await testPool.query(`UPDATE hosts SET duplicate_of = $1 WHERE id = $2`, [hosts[0], hosts[4]]);
  // One package name in several versions, so installs tie on name and arch.
  const software = await ids(
    `INSERT INTO software_versions (ecosystem, distro, release, name, version, arch)
     SELECT 'deb', 'ubuntu', 'noble', $1, '1.0-' || n, 'amd64' FROM generate_series(1, 5) n
     RETURNING id`,
    PKG,
  );

  await testPool.query(
    `INSERT INTO host_software (host_id, software_id, first_seen_at)
     SELECT $1, unnest($2::bigint[]), now()`,
    [hosts[0], software],
  );
  // Host packages: five to upgrade and three without a fix, open on two
  // hosts; the same again resolved at one moment.
  await testPool.query(
    `INSERT INTO findings (host_id, kind, dedup_key, vuln_key, source_package, packages,
                           installed_version, fixed_version, fix_channel, severity, severity_rank,
                           severity_key, is_kev, status, resolved_at)
     SELECT h, 'vulnerable_package', s || n, 'CVE-2026-' || (1000 + n), 'src' || n,
            ARRAY[$2, 'lib' || n], '1.0-1', CASE WHEN n <= 5 THEN '1.0-9' END,
            CASE WHEN n <= 5 THEN 'standard' END, 'critical', 5, 500, true, s,
            CASE WHEN s = 'resolved' THEN date_trunc('hour', now()) END
     FROM unnest($1::uuid[]) h, unnest(ARRAY['open', 'resolved']) s, generate_series(1, 8) n`,
    [hosts.slice(0, 2), PKG],
  );
  await testPool.query(
    `INSERT INTO container_images (image_id, os, arch, variant)
     SELECT unnest($1::text[]), 'linux', 'amd64', ''`,
    [imageIds],
  );
  await testPool.query(
    `INSERT INTO host_images (host_id, image_id, os, arch, variant, repo_tags, row_key, row_hash,
                              detail_hash, live_hash, first_seen_at)
     SELECT $1, i, 'linux', 'amd64', '', ARRAY['acme/' || $3 || ':latest'], i, i, i, i, now()
     FROM unnest($2::text[]) i`,
    [hosts[0], imageIds, tag],
  );
  // One vulnerability and package in every image: equal but for the image.
  // Its CVE sorts before the others, because a missing unique sort key only
  // showed up here with the ties at the start of the list.
  await testPool.query(
    `INSERT INTO findings (host_id, kind, dedup_key, vuln_key, source_package, packages,
                           installed_version, severity, severity_rank, severity_key, status,
                           resolved_at, image_id, image_os, image_arch, image_variant)
     SELECT $1, 'vulnerable_image', s || i, 'CVE-2026-0500', 'src', ARRAY[$3], '1.0-1',
            'critical', 5, 500, s,
            CASE WHEN s = 'resolved' THEN date_trunc('hour', now()) END, i, 'linux', 'amd64', ''
     FROM unnest($2::text[]) i, unnest(ARRAY['open', 'resolved']) s`,
    [hosts[0], imageIds, PKG],
  );
  // Alerts that tie on state, fired and resolved times: each host has firing
  // and resolved ones, and only the id tells them apart.
  await testPool.query(
    `INSERT INTO alert_instances (workspace_id, rule_id, rule_name, host_id, subject, property,
                                  condition, state, title, details, fired_at, updated_at,
                                  resolved_at, resolved_reason)
     SELECT $1, NULL, 'tie ' || $2, h, s || '-' || $2, 'listening_port', '{"property":"listening_port","operator":"in","value":[22]}',
            st, 'tie ' || s, '{}', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z',
            CASE WHEN st = 'resolved' THEN '2026-10-02T00:00:00Z'::timestamptz END,
            CASE WHEN st = 'resolved' THEN 'cleared' END
     FROM unnest($3::uuid[]) h, unnest(ARRAY['a', 'b', 'c']) s, unnest(ARRAY['firing', 'resolved']) st`,
    [workspaceId, tag, hosts.slice(0, 2)],
  );
  const sboms = await ids(
    `INSERT INTO image_sbom_state (image_id, os, arch, variant, status, source, generated_at)
     SELECT unnest($1::text[]), 'linux', 'amd64', '', 'ok', 'attestation', now() RETURNING id`,
    imageIds,
  );

  await testPool.query(
    `INSERT INTO image_software (sbom_id, software_id)
     SELECT b, s FROM unnest($1::bigint[]) b, unnest($2::bigint[]) s`,
    [sboms, software.slice(0, 2)],
  );
  await testPool.query(
    `INSERT INTO image_sbom_vulns (sbom_id, source_package, vuln_key, ecosystem, installed_version,
                                   packages, software_ids, severity, severity_rank, severity_key)
     SELECT b, 'src' || n, 'CVE-2026-' || (3000 + n % 2), 'deb', '1.0-1', ARRAY[$3],
            $2::bigint[], 'critical', 5, 500
     FROM unnest($1::bigint[]) b, generate_series(1, 5) n`,
    [sboms, software.slice(0, 1), PKG],
  );
  // Scored, so the images count as scanned.
  await testPool.query(
    `INSERT INTO image_sbom_scores (sbom_id, package_count, not_assessed_count, vuln_count,
                                    matcher_version)
     SELECT unnest($1::bigint[]), 2, 0, 5, 1`,
    [sboms],
  );
  // The same port on every host, all interfaces, first in the list: equal
  // but for the host. The same again over UDP, then a loopback one.
  await testPool.query(
    `INSERT INTO host_listeners (host_id, transport, proto, local_addr, port, process_name, row_key,
                                 row_hash, first_seen_at)
     SELECT h, t, t, a, p, 'svc', t || a || p, t || a || p, now()
     FROM unnest($1::uuid[]) h,
          (VALUES ('tcp', '0.0.0.0', 1), ('udp', '0.0.0.0', 1), ('tcp', '0.0.0.0', 22),
                  ('tcp', '127.0.0.1', 631)) v(t, a, p)`,
    [hosts],
  );
  // The same container name on every host, sorting first, in each real state:
  // equal on the name and different on the rest.
  await testPool.query(
    `INSERT INTO host_containers (host_id, container_id, name, state, row_key, row_hash,
                                  detail_hash, live_hash, first_seen_at)
     SELECT h, 'aaa-' || s || '-' || h, 'aaa', s, 'aaa-' || s || '-' || h, 'x', 'x', 'x', now()
     FROM unnest($1::uuid[]) h,
          unnest(ARRAY['created', 'running', 'paused', 'restarting', 'exited', 'dead']) s`,
    [hosts],
  );
  // The same unit name on every host, sorting first, in each real start mode and state.
  await testPool.query(
    `INSERT INTO host_services (host_id, manager, name, start_mode, state, run_as, row_key, row_hash,
                                first_seen_at)
     SELECT h, 'systemd', 'aaa.service', m, st, 'root', 'aaa-' || m || '-' || st || '-' || h, 'x', now()
     FROM unnest($1::uuid[]) h,
          unnest(ARRAY['auto', 'manual', 'disabled', 'static', 'masked']) m,
          unnest(ARRAY['running', 'stopped']) st`,
    [hosts],
  );
  // The same account name on every host, sorting first, with each admin and
  // login shell combination: equal on the name and different on the rest.
  await testPool.query(
    `INSERT INTO host_users (host_id, name, uid, gid, groups, login_shell, admin, row_key, row_hash,
                             first_seen_at)
     SELECT h, 'aaa', 1000, 1000, ARRAY['aaa'], l, a, 'aaa-' || l || a || '-' || h, 'x', now()
     FROM unnest($1::uuid[]) h, unnest(ARRAY[true, false]) l, unnest(ARRAY[true, false]) a`,
    [hosts],
  );
  // Two Swarms with the same service names, in each real mode: equal but for
  // the ids. Those short of tasks (replicated, global) come first. More
  // clusters than a page, and Swarm hosts that are in none of them.
  await testPool.query(
    `INSERT INTO swarm_clusters (workspace_id, cluster_id, set_hash, confirmed_at, changed_at,
                                 first_seen_at, last_manager_host_id)
     SELECT $1, 'page' || n, 'h', now(), now(), now(), $2 FROM generate_series(1, 3) n`,
    [workspaceId, hosts[0]],
  );
  await testPool.query(
    `INSERT INTO swarm_services (workspace_id, cluster_id, service_id, name, mode, running_tasks,
                                 desired_tasks, row_key, row_hash, live_hash, first_seen_at)
     SELECT $1, c, m || n || c, 'aaa', m, 0, 1, m || n || c, 'x', 'x', now()
     FROM unnest(ARRAY['page1', 'page2']) c, generate_series(1, 2) n,
          unnest(ARRAY['replicated', 'global', 'replicated-job', 'global-job']) m`,
    [workspaceId],
  );
  await testPool.query(
    `INSERT INTO host_docker (host_id, swarm_state, swarm_role)
     SELECT h, 'active', 'worker' FROM unnest($1::uuid[]) h`,
    [hosts],
  );
  // The same agent name, sorting first, three agents in each status: equal
  // but for the id, and each status has more than one page of them.
  await testPool.query(
    `INSERT INTO agents (workspace_id, name, last_seen_at, revoked_at)
     SELECT $1, 'aaa-agent',
            CASE s WHEN 'never' THEN NULL WHEN 'stale' THEN now() - interval '1 day' ELSE now() END,
            CASE WHEN s = 'revoked' THEN now() END
     FROM unnest(ARRAY['online', 'stale', 'revoked', 'never']) s, generate_series(1, 3) n`,
    [workspaceId],
  );
  // Schedules with one name, and reports generated at one moment, each with
  // more hosts than a page.
  const schedules = await ids(
    `INSERT INTO report_schedules (workspace_id, name, cadence, weekday, hour, timezone)
     SELECT $1, 'Weekly', 'weekly', 1, 9, 'UTC' FROM generate_series(1, 5) RETURNING id`,
    workspaceId,
  );

  await testPool.query(
    `INSERT INTO reports (workspace_id, schedule_id, generated_at, period_start, period_end,
                          ranking_version, snapshot, trigger)
     SELECT $1, s, date_trunc('hour', now()), now() - interval '7 days', now(), 1, $3, 'scheduled'
     FROM unnest($2::uuid[]) s`,
    [
      workspaceId,
      schedules,
      {
        ...reportExample,
        hosts: Array.from({ length: 5 }, (_, i) => ({
          ...reportExample.hosts[0],
          id: hosts[i],
          name: `page-${i + 1}`,
        })),
      },
    ],
  );
  // Some of every kind that all went in one push, the same on every host:
  // list_changes has nothing but its key to tell them apart. Being older than
  // its window, they also make the rows above additions and not a first
  // inventory.
  const gone = await ids(
    `INSERT INTO software_versions (ecosystem, distro, release, name, version, arch)
     SELECT 'deb', 'ubuntu', 'noble', $1 || n, '1', 'amd64' FROM generate_series(1, 3) n
     RETURNING id`,
    GONE,
  );
  const range = `now() - interval '30 days', date_trunc('day', now()) - interval '1 day'`;

  await testPool.query(
    `INSERT INTO host_software (host_id, software_id, first_seen_at, removed_at)
     SELECT h, s, ${range} FROM unnest($1::uuid[]) h, unnest($2::bigint[]) s`,
    [hosts, gone],
  );
  await testPool.query(
    `INSERT INTO host_containers (host_id, container_id, name, state, row_key, row_hash,
                                  detail_hash, live_hash, first_seen_at, removed_at)
     SELECT h, 'gone' || n, 'gone' || n, 'exited', 'gone' || n, 'x', 'x', 'x', ${range}
     FROM unnest($1::uuid[]) h, generate_series(1, 3) n`,
    [hosts],
  );
  await testPool.query(
    `INSERT INTO host_images (host_id, image_id, repo_tags, row_key, row_hash, detail_hash,
                              live_hash, first_seen_at, removed_at)
     SELECT h, 'gone' || n, ARRAY['gone:' || n], 'gone' || n, 'x', 'x', 'x', ${range}
     FROM unnest($1::uuid[]) h, generate_series(1, 3) n`,
    [hosts],
  );
  await testPool.query(
    `INSERT INTO host_services (host_id, manager, name, start_mode, state, run_as, row_key, row_hash,
                                first_seen_at, removed_at)
     SELECT h, 'systemd', 'gone' || n, 'auto', 'running', 'root', 'gone' || n, 'x', ${range}
     FROM unnest($1::uuid[]) h, generate_series(1, 3) n`,
    [hosts],
  );
  // The same port over TCP, also on IPv6, and over UDP.
  await testPool.query(
    `INSERT INTO host_listeners (host_id, transport, proto, local_addr, port, process_name, row_key,
                                 row_hash, first_seen_at, removed_at)
     SELECT h, left(p, 3), p, a, 53, 'gone', p || a, 'x', ${range}
     FROM unnest($1::uuid[]) h,
          (VALUES ('tcp', '0.0.0.0'), ('tcp6', '::'), ('udp', '0.0.0.0')) v(p, a)`,
    [hosts],
  );
  await testPool.query(
    `INSERT INTO host_users (host_id, name, uid, gid, login_shell, admin, row_key, row_hash,
                             first_seen_at, removed_at)
     SELECT h, 'gone' || n, 1, 1, false, false, 'gone' || n, 'x', ${range}
     FROM unnest($1::uuid[]) h, generate_series(1, 3) n`,
    [hosts],
  );
  // Two Swarms with services of the same names.
  await testPool.query(
    `INSERT INTO swarm_clusters (workspace_id, cluster_id, last_manager_host_id, confirmed_at,
                                 changed_at, first_seen_at)
     SELECT $1, 'swarm' || n, ($2::uuid[])[n], now(), now(), now() - interval '40 days'
     FROM generate_series(1, 2) n`,
    [workspaceId, hosts],
  );
  await testPool.query(
    `INSERT INTO swarm_services (workspace_id, cluster_id, service_id, name, row_key, row_hash,
                                 live_hash, first_seen_at, removed_at)
     SELECT $1, 'swarm' || c, 'gone' || n, 'gone' || n, 'gone' || n, 'x', 'x', ${range}
     FROM generate_series(1, 2) c, generate_series(1, 3) n`,
    [workspaceId],
  );
}, 30_000);

afterAll(async () => {
  await cleanup();
  await testPool.query("DELETE FROM image_sbom_state WHERE image_id = ANY($1)", [imageIds]);
  await testPool.query("DELETE FROM container_images WHERE image_id = ANY($1)", [imageIds]);
  await testPool.query("DELETE FROM software_versions WHERE name = $1 OR name LIKE $2 || '%'", [
    PKG,
    GONE,
  ]);
});

type Out = Record<string, unknown> & { next_cursor: string | null };
type Args = Record<string, unknown>;

async function run(name: string, args: Args) {
  const tool = MCP_TOOLS.find((t) => t.name === name);

  if (!tool) throw new Error(`no tool ${name}`);

  return tool.call(args, ctx, testDeps().deps);
}

async function read(name: string, args: Args): Promise<Out> {
  const res = await run(name, args);

  if (res.isError) throw new Error(`${name}: ${resultText(res)}`);

  return res.structuredContent as Out;
}

// After what went and before what is there now.
const yesterday = new Date(Date.now() - 12 * 60 * 60_000).toISOString();

// images: the list holds the finding of every seeded image, which tie.
type Case = { tool: string; args: Args; lists: string[]; limit?: number; images?: true };

// The lists a call returns: each is paged on its own by the shared cursor.
// Every list tool needs a case.
const CASES: Case[] = [
  { tool: "list_attention_items", args: {}, lists: ["items"], limit: 1 },
  { tool: "list_top_vulnerabilities", args: {}, lists: ["items"], images: true },
  { tool: "list_top_vulnerabilities", args: { host: "page-1" }, lists: ["items"], images: true },
  { tool: "list_hosts", args: {}, lists: ["hosts"] },
  { tool: "get_host_remediation", args: { host: "page-1" }, lists: ["upgrades", "no_fix"] },
  { tool: "list_images", args: {}, lists: ["images"] },
  { tool: "get_image_vulnerabilities", args: { image: imageIds[0] }, lists: ["vulnerabilities"] },
  { tool: "find_package", args: { name: PKG }, lists: ["matches"] },
  { tool: "find_package", args: { name: PKG, kind: "image" }, lists: ["matches"] },
  { tool: "get_finding_status", args: { host: "page-1", package: PKG }, lists: ["findings"] },
  {
    tool: "get_finding_status",
    args: { image: imageIds[0], package: PKG },
    lists: ["image_vulnerabilities"],
  },
  { tool: "list_resolved", args: {}, lists: ["items"], images: true },
  { tool: "list_listening_ports", args: {}, lists: ["ports"] },
  { tool: "list_listening_ports", args: { port: 1 }, lists: ["ports"] },
  { tool: "list_containers", args: {}, lists: ["containers"] },
  { tool: "list_containers", args: { state: "exited" }, lists: ["containers"] },
  { tool: "list_packages", args: { host: "page-1" }, lists: ["packages"] },
  { tool: "list_packages", args: { image: imageIds[0] }, lists: ["packages"], limit: 1 },
  { tool: "list_services", args: {}, lists: ["services"] },
  { tool: "list_services", args: { state: "running" }, lists: ["services"] },
  { tool: "list_services", args: { start_mode: "manual" }, lists: ["services"] },
  { tool: "list_host_users", args: {}, lists: ["users"] },
  { tool: "list_host_users", args: { admin_only: true }, lists: ["users"] },
  { tool: "list_host_users", args: { login_only: true }, lists: ["users"] },
  {
    tool: "list_swarm_services",
    args: {},
    lists: ["clusters", "services", "hosts_without_cluster"],
  },
  { tool: "list_swarm_services", args: { cluster: "page1", query: "aaa" }, lists: ["services"] },
  { tool: "list_agents", args: {}, lists: ["agents"] },
  { tool: "list_agents", args: { status: "online" }, lists: ["agents"] },
  { tool: "list_alerts", args: {}, lists: ["alerts"] },
  { tool: "list_alerts", args: { state: "firing" }, lists: ["alerts"] },
  { tool: "list_alerts", args: { state: "resolved" }, lists: ["alerts"] },
  { tool: "list_reports", args: {}, lists: ["reports", "schedules"] },
  { tool: "get_report", args: {}, lists: ["host_actions", "image_actions", "hosts"] },
  { tool: "get_report", args: { section: "hosts" }, lists: ["hosts"] },
  // Every kind, all at one time.
  { tool: "list_changes", args: { until: yesterday }, lists: ["changes"] },
  { tool: "list_changes", args: { kinds: ["packages"] }, lists: ["changes"] },
  { tool: "list_changes", args: { kinds: ["containers"] }, lists: ["changes"] },
  { tool: "list_changes", args: { kinds: ["images"] }, lists: ["changes"] },
  { tool: "list_changes", args: { kinds: ["services"] }, lists: ["changes"] },
  { tool: "list_changes", args: { kinds: ["ports"] }, lists: ["changes"] },
  { tool: "list_changes", args: { kinds: ["users"] }, lists: ["changes"] },
  { tool: "list_changes", args: { kinds: ["swarm_services"] }, lists: ["changes"] },
];

// find_package puts its two lists in one array, hosts first.
const split = (out: Out, lists: string[]) =>
  lists.flatMap((list) => {
    const items = out[list] as { kind?: unknown }[];

    return list === "matches"
      ? [items.filter((i) => i.kind === "host"), items.filter((i) => i.kind === "image")]
      : [items];
  });

test("every tool that pages has a case", () => {
  const paged = MCP_TOOLS.filter((t) => "cursor" in t.input.shape).map((t) => t.name);

  expect([...new Set(CASES.map((c) => c.tool))].sort()).toEqual(paged.sort());
});

test.each(CASES)("$tool $args: next_cursor returns every item once", async (c) => {
  const limit = c.limit ?? 2;
  const whole = await read(c.tool, { ...c.args, limit: 100 });
  const expected = split(whole, c.lists);

  expect(whole.next_cursor).toBeNull();
  expect(Math.max(...expected.map((l) => l.length))).toBeGreaterThan(limit);

  if (c.images) {
    const items = whole.items as { kind: string; image: { id: string } | null }[];
    const found = items.filter((i) => i.kind === "image").map((i) => i.image?.id);

    expect(found.sort()).toEqual(imageIds.toSorted());
  }

  const seen: unknown[][] = expected.map(() => []);
  let cursor: string | null = null;
  let pages = 0;

  do {
    const out: Out = await read(c.tool, { ...c.args, limit, ...(cursor ? { cursor } : {}) });

    split(out, c.lists).forEach((items, i) => {
      expect(items.length).toBeLessThanOrEqual(limit);
      seen[i].push(...items);
    });

    // Everything about the whole list reads the same on each page.
    if ("total" in whole) expect(out.total).toEqual(whole.total);

    if ("totals" in whole) expect(out.totals).toEqual(whole.totals);

    if ("data_status" in whole) expect(out.data_status).toEqual(whole.data_status);

    if ("window_gaps" in whole) expect(out.window_gaps).toEqual(whole.window_gaps);

    cursor = out.next_cursor;
    expect(++pages).toBeLessThanOrEqual(50);
  } while (cursor);

  expect(seen).toEqual(expected);

  for (const items of seen)
    expect(new Set(items.map((i) => JSON.stringify(i))).size).toBe(items.length);
});

test.each(CASES)("$tool $args: refuses a cursor from another call", async (c) => {
  const limit = c.limit ?? 2;
  const { next_cursor: cursor } = await read(c.tool, { ...c.args, limit });
  const other = CASES.find((o) => o.tool !== c.tool)!;

  for (const res of [
    await run(c.tool, { ...c.args, limit: limit + 1, cursor }),
    await run(other.tool, { ...other.args, limit, cursor }),
  ]) {
    expect(res.isError).toBe(true);
    expect(resultText(res)).toContain("This cursor belongs to a different call");
  }
});

test("list_host_users pages through the tied accounts that sort first", async () => {
  const whole = (await read("list_host_users", { limit: 100 })) as Out & {
    users: { name: { text: string } | null; admin: boolean; login_shell: boolean }[];
  };
  const tied = whole.users.filter((u) => u.name?.text === "aaa");

  // Every host, each admin and login shell combination.
  expect(tied).toHaveLength(5 * 2 * 2);
  expect(new Set(tied.map((u) => `${u.admin}/${u.login_shell}`))).toEqual(
    new Set(["true/true", "true/false", "false/true", "false/false"]),
  );
  expect(whole.users.slice(0, tied.length).every((u) => u.name?.text === "aaa")).toBe(true);
});

test("list_services pages through the tied services that sort first", async () => {
  const whole = (await read("list_services", { limit: 100 })) as Out & {
    services: { name: { text: string } | null; start_mode: string | null; state: string | null }[];
  };
  const tied = whole.services.filter((s) => s.name?.text === "aaa.service");

  // Every host, each start mode and state.
  expect(tied).toHaveLength(5 * 5 * 2);
  expect(new Set(tied.map((s) => s.start_mode))).toEqual(
    new Set(["auto", "manual", "disabled", "static", "masked"]),
  );
  expect(new Set(tied.map((s) => s.state))).toEqual(new Set(["running", "stopped"]));
  expect(whole.services.slice(0, tied.length).every((s) => s.name?.text === "aaa.service")).toBe(
    true,
  );
});

test("list_changes pages through ties of every kind", async () => {
  const { changes } = (await read("list_changes", { until: yesterday, limit: 100 })) as Out & {
    changes: { kind: string; at: string }[];
  };
  const count = (kind: string) => changes.filter((c) => c.kind === kind).length;

  expect(new Set(changes.map((c) => c.at)).size).toBe(1);
  expect(["packages", "containers", "images", "services", "ports", "users"].map(count)).toEqual(
    Array(6).fill(15),
  );
  expect(count("swarm_services")).toBe(6);
});
