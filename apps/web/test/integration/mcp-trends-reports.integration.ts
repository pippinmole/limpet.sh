// get_vulnerability_trends, list_reports and get_report against a real
// database: the Overview's numbers beside which hosts were read when (silent,
// failed, truncated, several agents, archived), and stored reports without
// anything about where they are sent.
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import type { ToolContext } from "@/lib/mcp/tool";
import reportExample from "@/lib/report-snapshot.example.json";

import { cleanup, createWorkspace, testPool } from "./harness";

// After the harness has pointed the app's pool at the test database.
const { MCP_TOOLS } = await import("@/lib/mcp/registry");
const { resultText, testDeps, testViewer } = await import("@/lib/mcp/test-utils");
const { getVulnTrends } = await import("@/lib/queries-overview-trends");
const { getTrendCoverage } = await import("@/lib/queries-trend-coverage");
const { MCP_TREND_RANGES, weekStart } = await import("@/lib/overview-trends");

const DAY = 24 * 3_600_000;
const SECRET = `secret-${randomUUID()}`;

// trends: the history; reports: stored reports; empty: nothing at all.
let trends: ToolContext;
let reports: ToolContext;
let empty: ToolContext;

const one = async (sql: string, ...args: unknown[]): Promise<string> =>
  (await testPool.query<{ id: string }>(sql, args)).rows[0].id;

async function context(): Promise<ToolContext> {
  const { id, slug } = await createWorkspace();

  return {
    viewer: { ...testViewer, workspaceId: id, slug },
    dashboardUrl: (p) => `https://limpet.example.com/dashboard/${slug}${p}`,
  };
}

async function call(name: string, args: Record<string, unknown>, ctx: ToolContext) {
  const tool = MCP_TOOLS.find((t) => t.name === name);

  if (!tool) throw new Error(`no tool ${name}`);

  const res = await tool.call(args, ctx, testDeps().deps);

  return { error: res.isError === true, text: resultText(res), out: res.structuredContent as any };
}

// --- History ---------------------------------------------------------------

const host = (ws: string, hostname: string, archived = false) =>
  one(
    `INSERT INTO hosts (workspace_id, hostname, last_seen_at, archived_at)
     VALUES ($1, $2, now(), CASE WHEN $3 THEN now() END) RETURNING id`,
    ws,
    hostname,
    archived,
  );

const agent = (ws: string, interval: number | null) =>
  one(
    `INSERT INTO agents (workspace_id, name, push_interval_seconds, last_seen_at)
     VALUES ($1, 'a', $2, now()) RETURNING id`,
    ws,
    interval,
  );

const OK = { deb_packages: { status: "ok" } };
const IMAGES_OK = { docker_images: { status: "ok" }, docker_containers: { status: "ok" } };

// Snapshots five minutes before the moment `days` ago, so the point of that
// day (one a day for 30d) finds them recent.
async function pushed(hostId: string, agentId: string, days: number[], status: object | null) {
  await testPool.query(
    `INSERT INTO snapshots (host_id, agent_id, schema_version, collected_at, os_id, os_version_id,
                            os_codename, collector_status)
     SELECT $1, $2, 1, now() - make_interval(days => d, mins => 5), 'ubuntu', '24.04', 'noble', $4
     FROM unnest($3::int[]) d`,
    [hostId, agentId, days, status && JSON.stringify(status)],
  );
}

// What the server keeps once it has stored a full list of packages or images.
const packagesStored = (hostId: string) =>
  testPool.query(
    `INSERT INTO host_inventory_state (host_id, ecosystem, package_set_hash, confirmed_at, changed_at)
     VALUES ($1, 'deb', 'h', now(), now())`,
    [hostId],
  );
const imagesStored = (hostId: string) =>
  testPool.query(
    `INSERT INTO host_fact_state (host_id, kind, set_hash, confirmed_at, changed_at)
     VALUES ($1, 'images:docker', 'h', now(), now())`,
    [hostId],
  );

// A vulnerability found `opened` days ago, and fixed `closed` days ago.
async function vulnerability(
  hostId: string,
  kind: "vulnerable_package" | "vulnerable_image",
  severity: string,
  opened: number,
  closed: number | null = null,
) {
  const image = kind === "vulnerable_image";
  const id = await one(
    `INSERT INTO findings (host_id, kind, dedup_key, severity, image_id, image_os, image_arch, image_variant)
     VALUES ($1, $2, gen_random_uuid()::text, $3, $4, $5, $6, $7) RETURNING id`,
    hostId,
    kind,
    severity,
    ...(image ? ["sha256:x", "linux", "amd64", ""] : [null, null, null, null]),
  );

  await testPool.query(
    `INSERT INTO finding_periods (finding_id, host_id, kind, severity, opened_at, closed_at, detected, resolved)
     VALUES ($1, $2, $3, $4, now() - make_interval(days => $5, mins => 5),
             now() - make_interval(days => $6, mins => 5), true, $6::int IS NOT NULL)`,
    [id, hostId, kind, severity, opened, closed],
  );
}

// From a to b days ago, both included.
const days = (a: number, b: number) => Array.from({ length: a - b + 1 }, (_, i) => a - i);

let ids: Record<"web" | "slow" | "cut" | "old" | "images" | "silent", string>;

async function seedHistory() {
  const ws = trends.viewer.workspaceId;
  const quick = await agent(ws, 900);
  const second = await agent(ws, 900);
  const daily = await agent(ws, 86_400);
  const unknown = await agent(ws, null);

  // Read every day, except from 10 to 6 days ago. A second agent reports all
  // along, but can't read the packages.
  const web = await host(ws, "a-web");

  await packagesStored(web);
  await pushed(web, quick, [...days(30, 11), ...days(5, 0)], OK);
  await pushed(web, second, days(30, 0), { deb_packages: { status: "failed", error: "boom" } });
  await vulnerability(web, "vulnerable_package", "critical", 25, 9);
  await vulnerability(web, "vulnerable_package", "high", 25);

  // Pushes once a day, so two missed pushes are not silence yet: a snapshot
  // holds for the points up to two days later.
  const slow = await host(ws, "b-slow");

  await packagesStored(slow);
  await pushed(slow, daily, [20, 17], OK);
  await vulnerability(slow, "vulnerable_package", "medium", 20);
  await vulnerability(slow, "vulnerable_package", "negligible", 20);

  // Only ever part of its packages. The server stores that part.
  const cut = await host(ws, "c-cut");

  await packagesStored(cut);
  await pushed(cut, quick, days(30, 0), { deb_packages: { status: "ok", truncated: true } });

  // An agent from before collector statuses, without a known interval.
  const old = await host(ws, "d-old");

  await packagesStored(old);
  await pushed(old, unknown, [2], null);

  // No packages; its images in part, then in full, then without the containers.
  const images = await host(ws, "e-images");

  await imagesStored(images);
  await pushed(images, quick, [3], {
    ...IMAGES_OK,
    docker_containers: { status: "ok", truncated: true },
  });
  await pushed(images, quick, [1], IMAGES_OK);
  await pushed(images, quick, [0], { ...IMAGES_OK, docker_containers: { status: "failed" } });
  await vulnerability(images, "vulnerable_image", "low", 1);

  // Never reported anything.
  const silent = await host(ws, "f-silent");

  ids = { web, slow, cut, old, images, silent };

  // Not counted: an archived host, and another workspace's.
  const archived = await host(ws, "archived", true);
  const foreign = await host(reports.viewer.workspaceId, "foreign");
  const foreignAgent = await agent(reports.viewer.workspaceId, 900);

  for (const [h, a] of [
    [archived, quick],
    [foreign, foreignAgent],
  ]) {
    await packagesStored(h);
    await imagesStored(h);
    await pushed(h, a, days(30, 0), { ...OK, ...IMAGES_OK });
    await vulnerability(h, "vulnerable_package", "critical", 28);
    await vulnerability(h, "vulnerable_image", "critical", 28);
  }
}

// --- Reports ---------------------------------------------------------------

let report: { latest: string; older: string; unreadable: string };

async function seedReports() {
  const ws = reports.viewer.workspaceId;
  const channel = await one(
    `INSERT INTO notification_channels (workspace_id, name, type, config, secrets)
     VALUES ($1, $2, 'webhook', $3, $4) RETURNING id`,
    ws,
    `${SECRET}-channel`,
    { url: `https://${SECRET}.example.com/hook`, to: [`${SECRET}@example.com`] },
    { token: `${SECRET}-token` },
  );
  const weekly = await one(
    `INSERT INTO report_schedules (workspace_id, name, cadence, weekday, hour, timezone)
     VALUES ($1, 'Monday list', 'weekly', 1, 9, 'Europe/London') RETURNING id`,
    ws,
  );

  await testPool.query(
    `INSERT INTO report_schedules (workspace_id, name, enabled, cadence, day_of_month, hour, timezone)
     VALUES ($1, 'Off', false, 'monthly', 3, 7, 'UTC')`,
    [ws],
  );
  await testPool.query(
    `INSERT INTO report_schedule_channels (schedule_id, channel_id, workspace_id) VALUES ($1, $2, $3)`,
    [weekly, channel, ws],
  );
  const stored = (ago: number, snapshot: object) =>
    one(
      `INSERT INTO reports (workspace_id, schedule_id, generated_at, period_start, period_end,
                            ranking_version, snapshot, trigger)
       VALUES ($1, $2, now() - make_interval(days => $3), now() - make_interval(days => $3 + 7),
               now() - make_interval(days => $3), 1, $4, 'scheduled') RETURNING id`,
      ws,
      weekly,
      ago,
      snapshot,
    );

  report = {
    latest: await stored(1, reportExample),
    older: await stored(8, {
      ...reportExample,
      headline: { ...reportExample.headline, patch_now: 41 },
    }),
    unreadable: await stored(15, { schema_version: 99, anything: "else" }),
  };

  const notification = await one(
    `INSERT INTO notifications (workspace_id, kind, summary, payload, report_id)
     VALUES ($1, 'report', $2, $3, $4) RETURNING id`,
    ws,
    `${SECRET}-summary`,
    { note: SECRET },
    report.latest,
  );

  await testPool.query(
    `INSERT INTO notification_deliveries (workspace_id, notification_id, channel_id, channel_name,
                                          channel_type, status, last_error)
     VALUES ($1, $2, $3, $4, 'webhook', 'failed', $5)`,
    [ws, notification, channel, `${SECRET}-channel`, `${SECRET}-error`],
  );
}

beforeAll(async () => {
  trends = await context();
  reports = await context();
  empty = await context();
  await host(empty.viewer.workspaceId, "new");
  await seedHistory();
  await seedReports();
}, 60_000);

afterAll(cleanup);

test("rolling Overview ranges count only changes inside the window", async () => {
  const ws = (await context()).viewer.workspaceId;
  const server = await host(ws, "recent");

  await vulnerability(server, "vulnerable_package", "high", 2, 0);
  await vulnerability(server, "vulnerable_package", "low", 0);

  for (const range of ["1h", "24h", "3d"] as const) {
    const graph = await getVulnTrends(ws, { range, source: "packages" });

    expect(graph!.flows.reduce((sum, f) => sum + f.opened, 0)).toBe(range === "3d" ? 2 : 1);
    expect(graph!.flows.reduce((sum, f) => sum + f.fixed, 0)).toBe(1);
    expect(graph!.points.at(-1)).toMatchObject({ high: 0, low: 1 });
  }
});

describe("get_vulnerability_trends", () => {
  const SEVERITIES = ["critical", "high", "medium", "low", "other"] as const;

  test.each(
    MCP_TREND_RANGES.flatMap((range) => [
      { range, kind: "host" },
      { range, kind: "image" },
    ]),
  )("$kind $range: the numbers of the Overview's graphs", async ({ range, kind }) => {
    const { out } = await call("get_vulnerability_trends", { kind, range }, trends);
    const graph = await getVulnTrends(trends.viewer.workspaceId, {
      range,
      source: kind === "host" ? "packages" : "images",
    });

    expect(graph).not.toBeNull();
    expect(out.points).toHaveLength(graph!.points.length);
    // null is only for a 0 on the graph from before any host was read.
    expect(out.points.map((p: any) => SEVERITIES.map((s) => p[s] ?? 0))).toEqual(
      graph!.points.map((p) => SEVERITIES.map((s) => p[s])),
    );
    expect(out.weeks.map((w: any) => [Date.parse(w.week), w.opened ?? 0, w.fixed ?? 0])).toEqual(
      graph!.flows.map((w) => [w.at, w.opened, w.fixed]),
    );
  });

  test("says at every point who was read, and when that changed", async () => {
    const { out, text } = await call("get_vulnerability_trends", { range: "30d" }, trends);

    expect(out.hosts).toBe(6);
    expect(out.points).toHaveLength(31);

    // By days ago: open, read, partly read, out of date, not read yet, coverage changed.
    const at = (ago: number) => {
      const p = out.points[30 - ago];

      return [
        p.total,
        p.hosts_read,
        p.hosts_partly_read,
        p.hosts_out_of_date,
        p.hosts_not_read_yet,
        p.coverage_changed,
      ];
    };

    expect(at(30)).toEqual([0, 1, 1, 0, 4, false]);
    expect(at(26)).toEqual([0, 1, 1, 0, 4, false]);
    expect(at(25)).toEqual([2, 1, 1, 0, 4, false]);
    expect(at(20)).toEqual([4, 2, 1, 0, 3, true]);
    expect(at(15)).toEqual([4, 2, 1, 0, 3, false]);
    expect(at(14)).toEqual([4, 1, 1, 1, 3, true]);
    expect(at(10)).toEqual([4, 0, 1, 2, 3, true]);
    // Recorded as fixed while nobody was looking: the drop comes with no host read.
    expect(at(9)).toEqual([3, 0, 1, 2, 3, false]);
    expect(at(5)).toEqual([3, 1, 1, 1, 3, true]);
    expect(at(2)).toEqual([3, 2, 1, 1, 2, true]);
    expect(at(1)).toEqual([3, 1, 1, 2, 2, true]);
    expect(at(0)).toEqual([3, 1, 1, 2, 2, false]);

    const names = (hosts: any[]) => hosts.map((h) => h.hostname);

    expect(
      out.coverage_changes.map((c: any) => [
        names(c.first_read),
        names(c.resumed),
        names(c.stopped),
      ]),
    ).toEqual([
      [[], [], ["d-old"]],
      [["d-old"], [], []],
      [[], ["a-web"], []],
      [[], [], ["a-web"]],
      [[], [], ["b-slow"]],
      [["b-slow"], [], []],
    ]);
    expect(text).toContain("[coverage changed]");
    expect(text).not.toContain("foreign");
    expect(JSON.stringify(out)).not.toContain("foreign");
  });

  test("image counts from before any host was read are null, not 0", async () => {
    const { out } = await call("get_vulnerability_trends", { kind: "image", range: "30d" }, trends);

    // Nor is the 0 of three days ago, when only part of the lists was read.
    expect(out.points.slice(0, 29).every((p: any) => p.total === null && p.low === null)).toBe(
      true,
    );
    expect(
      out.points
        .slice(26)
        .map((p: any) => [p.total, p.hosts_read, p.hosts_partly_read, p.hosts_out_of_date]),
    ).toEqual([
      [null, 0, 0, 0],
      [null, 0, 1, 0],
      [null, 0, 0, 1],
      [1, 1, 0, 0],
      [1, 0, 0, 1],
    ]);
    expect(out.weeks[0]).toMatchObject({ opened: null, fixed: null, hosts_read: 0 });
  });

  test("getTrendCoverage: exactly the points and weeks each host was read in", async () => {
    const ws = trends.viewer.workspaceId;
    const [{ now }] = (await testPool.query<{ now: Date }>("SELECT now()")).rows;
    const at = days(30, 0).map((d) => now.getTime() - d * DAY);
    const weeks: number[] = [];

    for (let w = weekStart(at[0]); w <= at[30]; w += 7 * DAY) weeks.push(w);

    // When each host's full lists were collected, from the seed.
    const weeksOf = (ago: number[]) => [
      ...new Set(
        ago
          .map((d) => weeks.indexOf(weekStart(at[30 - d] - 5 * 60_000)))
          .filter((i) => i >= 0)
          .sort((a, b) => a - b),
      ),
    ];
    const points = (ago: number[]) => ago.map((d) => 30 - d);
    const webDays = [...days(30, 11), ...days(5, 0)];
    const ago = (t: number | null) => t && Math.round((now.getTime() - t) / DAY);
    const rows = (r: Awaited<ReturnType<typeof getTrendCoverage>>) =>
      Object.fromEntries(
        r.map((h) => [
          h.id,
          [
            ago(h.firstReadAt),
            ago(h.firstFullReadAt),
            h.points,
            h.partialPoints,
            h.weeks,
            h.partialWeeks,
          ],
        ]),
      );
    const never = [null, null, [], [], [], []];
    // Weeks with a full list are not also partly read ones.
    const partialImageWeeks = weeksOf([3]).filter((w) => !weeksOf([1]).includes(w));

    expect(rows(await getTrendCoverage(ws, "packages", at, weeks))).toEqual({
      [ids.web]: [30, 30, points(webDays), [], weeksOf(webDays), []],
      [ids.slow]: [20, 20, points(days(20, 15)), [], weeksOf([20, 17]), []],
      [ids.cut]: [30, null, [], points(days(30, 0)), [], weeksOf(days(30, 0))],
      [ids.old]: [2, 2, points([2]), [], weeksOf([2]), []],
      [ids.images]: never,
      [ids.silent]: never,
    });
    expect(rows(await getTrendCoverage(ws, "images", at, weeks))).toEqual({
      [ids.web]: never,
      [ids.slow]: never,
      [ids.cut]: never,
      [ids.old]: never,
      [ids.images]: [3, 1, points([1]), points([3]), weeksOf([1]), partialImageWeeks],
      [ids.silent]: never,
    });
  });

  test("no graph of zeros without any vulnerability ever", async () => {
    const { out, text } = await call("get_vulnerability_trends", {}, empty);

    expect(out).toMatchObject({
      ever_detected: false,
      hosts: 1,
      points: [],
      weeks: [],
      coverage_changes: [],
    });
    expect(text).toContain("No trend doesn't mean no vulnerabilities");
  });
});

describe("reports", () => {
  test("list_reports: newest first, with headline numbers and the schedules", async () => {
    const { out } = await call("list_reports", {}, reports);

    expect(out.reports.map((r: any) => [r.id, r.readable, r.headline?.patch_now ?? null])).toEqual([
      [report.latest, true, 1],
      [report.older, true, 41],
      [report.unreadable, false, null],
    ]);
    expect(out.schedules.map((s: any) => [s.name.text, s.enabled])).toEqual([
      ["Monday list", true],
      ["Off", false],
    ]);
    expect(out.totals).toEqual({ reports: 3, schedules: 2 });
  });

  test("get_report: the latest without an id, another one by id", async () => {
    const latest = await call("get_report", {}, reports);
    const older = await call("get_report", { id: report.older }, reports);

    expect([latest.out.id, latest.out.latest]).toEqual([report.latest, true]);
    expect([older.out.id, older.out.latest]).toEqual([report.older, false]);
    expect(older.out.headline.patch_now).toBe(41);
  });

  test("get_report: errors for an unknown format, another workspace's report, and none", async () => {
    const unreadable = await call("get_report", { id: report.unreadable }, reports);
    const foreign = await call("get_report", { id: report.latest }, trends);
    const none = await call("get_report", {}, empty);

    expect(unreadable.error).toBe(true);
    expect(unreadable.text).toContain("can't read");
    expect(foreign.error).toBe(true);
    expect(foreign.text).toContain("No report with the id");
    expect(none.error).toBe(true);
    expect(none.text).toContain("No report has been generated");

    const list = await call("list_reports", {}, empty);

    expect(list.out).toMatchObject({ reports: [], schedules: [], next_cursor: null });
  });

  test("nothing about channels or deliveries is returned", async () => {
    const tool = MCP_TOOLS.find((t) => t.name === "get_report")!;
    const sections = (tool.input.shape as any).section.unwrap().options as string[];

    expect(sections.length).toBeGreaterThan(5);

    for (const [name, args] of [
      ["list_reports", {}],
      ["get_report", {}],
      ...sections.map((section) => ["get_report", { section }]),
    ] as [string, Record<string, unknown>][]) {
      const { out, text, error } = await call(name, args, reports);

      expect(error, JSON.stringify(args)).toBe(false);

      for (const s of [JSON.stringify(out), text]) {
        expect(s).not.toContain(SECRET);
        expect(s).not.toMatch(/channel|deliver|webhook/i);
      }
    }
  });
});
