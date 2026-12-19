/// <reference types="bun" />

import { describe, expect, test } from "bun:test";

import type { RecentReportRow, ReportDetail, ScheduleRow } from "@/lib/queries-reports";
import type { ReportSnapshot } from "@/lib/report-snapshot";
import example from "@/lib/report-snapshot.example.json";

import { BASE, resultText, testCtx, testDeps, WORKSPACE } from "../test-utils";
import {
  getReportToolOf,
  listReportsTool,
  type GetReportResult,
  type ListReportsResult,
} from "./reports";

const SNAPSHOT = example as ReportSnapshot;
const ID = "a0000000-0000-4000-8000-000000000001";
const OTHER_ID = "a0000000-0000-4000-8000-000000000002";
const DASH = `${BASE}/dashboard/acme`;
// Everything the queries say about delivery carries this.
const SECRET = "ops-pager";

const recent = (over: Partial<RecentReportRow> = {}): RecentReportRow => ({
  id: ID,
  scheduleId: "s1",
  scheduleName: "Monday patch list",
  scheduleTimezone: "Europe/London",
  generatedAt: "2026-09-28T07:00:04.000Z",
  trigger: "scheduled",
  schemaVersion: 1,
  summary: SNAPSHOT,
  deliveries: { pending: 0, retrying: 0, delivered: 31337, failed: 0 },
  ...over,
});

const schedule = (over: Partial<ScheduleRow> = {}): ScheduleRow => ({
  id: "s1",
  name: "Monday patch list",
  enabled: true,
  cadence: "weekly",
  weekday: 1,
  dayOfMonth: null,
  hour: 9,
  minute: 0,
  timezone: "Europe/London",
  nextRunAt: "2026-10-05T08:00:00.000Z",
  lastRunAt: "2026-09-28T07:00:04.000Z",
  createdAt: "2026-01-01T00:00:00.000Z",
  channels: [{ id: "c1", name: SECRET, type: "email", enabled: true }],
  latestReportId: ID,
  reportCount: 3,
  ...over,
});

const detail = (over: Partial<ReportDetail> = {}): ReportDetail => ({
  id: ID,
  scheduleId: "s1",
  scheduleName: "Renamed since",
  scheduleTimezone: "Europe/London",
  generatedAt: "2026-09-28T07:00:04.000Z",
  trigger: "scheduled",
  snapshot: SNAPSHOT,
  deliveries: [
    {
      id: "d1",
      notificationId: "n1",
      channelId: "c1",
      channelName: SECRET,
      channelType: "email",
      status: "failed",
      attempts: 31337,
      updatedAt: "2026-09-28T07:00:05.000Z",
    },
  ],
  ...over,
});

describe("list_reports", () => {
  function fakes(reports: RecentReportRow[], schedules: ScheduleRow[], total = reports.length) {
    const calls: unknown[] = [];

    return {
      calls,
      deps: {
        getRecentReports: async (ws: string, limit?: number, offset?: number) => {
          calls.push([ws, limit, offset]);

          return reports;
        },
        countReports: async () => total,
        getReportSchedules: async () => schedules,
      },
    };
  }

  async function call(f: ReturnType<typeof fakes>, args: Record<string, unknown> = {}) {
    const tool = listReportsTool(f.deps);
    const res = await tool.call(args, testCtx, testDeps().deps);

    expect(res.isError).toBeUndefined();

    return {
      out: res.structuredContent as ListReportsResult & { notes: string[] },
      text: resultText(res),
    };
  }

  test("returns the headline at the time and the schedule, without delivery data", async () => {
    const f = fakes([recent()], [schedule()]);
    const { out, text } = await call(f);

    expect(f.calls).toEqual([[WORKSPACE, 15, 0]]);
    expect(out.reports).toEqual([
      {
        id: ID,
        schedule: {
          id: "s1",
          name: {
            untrusted: true,
            source: "report schedule name set in the workspace",
            text: "Monday patch list",
            truncated: false,
          },
        },
        generated_at: "2026-09-28T07:00:04.000Z",
        trigger: "scheduled",
        readable: true,
        headline: SNAPSHOT.headline,
        hosts_not_reporting: 1,
        dashboard_url: `${DASH}/reports/${ID}`,
      },
    ]);
    expect(out.schedules).toEqual([
      {
        id: "s1",
        name: out.reports[0].schedule.name,
        enabled: true,
        timing: "Weekly, Monday 09:00 Europe/London",
        next_run_at: "2026-10-05T08:00:00.000Z",
        last_run_at: "2026-09-28T07:00:04.000Z",
        reports: 3,
        latest_report_id: ID,
        dashboard_url: `${DASH}/reports/schedules/s1`,
      },
    ]);
    expect(out.totals).toEqual({ reports: 1, schedules: 1 });
    expect(text).toContain("patch now 1, patch this week 2");
    expect(text).toContain("1 host(s) weren't reporting");

    for (const shown of [JSON.stringify(out), text]) {
      expect(shown).not.toContain(SECRET);
      expect(shown).not.toContain("31337");
    }
  });

  test("says where a report's coverage gaps are, next to the numbers", async () => {
    const { out, text } = await call(fakes([recent()], []));

    expect(out.notes).toEqual([
      expect.stringContaining("In 1 of the reports on this page some hosts weren't reporting"),
    ]);
    expect(text).toContain(out.notes[0]);
    expect((await call(fakes([], []))).out.notes).toEqual([]);
  });

  test("doesn't read the numbers of an unknown report format", async () => {
    const { out, text } = await call(
      fakes([recent({ schemaVersion: 2, summary: {} as never })], []),
    );

    expect(out.reports[0]).toMatchObject({
      readable: false,
      headline: null,
      hosts_not_reporting: null,
    });
    expect(text).toContain("a format this version can't read");
    expect(text).toContain("There are no report schedules.");
  });

  test("a disabled schedule has no next run, and a changed one may not have it yet", async () => {
    const { out, text } = await call(
      fakes(
        [],
        [
          schedule({ enabled: false, lastRunAt: null }),
          schedule({ id: "s2", nextRunAt: null, cadence: "monthly", weekday: null, dayOfMonth: 1 }),
        ],
      ),
    );

    expect(out.schedules.map((s) => s.next_run_at)).toEqual([null, null]);
    expect(text).toContain("No reports are stored");
    expect(text).toContain("disabled, hasn't run yet");
    expect(text).toContain("Monthly, day 1 09:00 Europe/London, next run being worked out");
  });
});

describe("get_report", () => {
  function fakes(reports: ReportDetail[], latest: string[] = reports.map((r) => r.id)) {
    const read: string[] = [];

    return {
      read,
      latest,
      deps: {
        getRecentReports: async (ws: string, limit?: number) => {
          expect([ws, limit]).toEqual([WORKSPACE, 1]);

          return latest.slice(0, 1).map((id) => recent({ id }));
        },
        getReport: async (ws: string, id: string) => {
          expect(ws).toBe(WORKSPACE);
          read.push(id);

          return reports.find((r) => r.id === id) ?? null;
        },
      },
    };
  }

  async function run(f: ReturnType<typeof fakes>, args: Record<string, unknown> = {}) {
    const tool = getReportToolOf(f.deps);
    const res = await tool.call(args, testCtx, testDeps().deps);

    return {
      error: res.isError ? resultText(res) : null,
      out: res.structuredContent as GetReportResult & { notes: string[] },
      text: resultText(res),
    };
  }

  test("returns every section of the latest report, without delivery data", async () => {
    const f = fakes([detail()]);
    const { out, text } = await run(f);

    expect(f.read).toEqual([ID]);
    expect(out).toMatchObject({
      id: ID,
      latest: true,
      generated_at: SNAPSHOT.generated_at,
      schedule: { name: { text: "Monday patch list" }, cadence: "weekly" },
      period: SNAPSHOT.period,
      estate: SNAPSHOT.estate,
      headline: SNAPSHOT.headline,
      no_fix: { findings: 14, kev_findings: 0, top_severity: "high" },
      totals: {
        host_actions: 3,
        image_actions: 1,
        reboots_required: 1,
        stale_agents: 1,
        hosts_without_docker: 1,
        images_not_scored: 1,
        hosts: 4,
        hosts_added: 1,
        hosts_archived: 0,
      },
      next_cursor: null,
      dashboard_url: `${DASH}/reports/${ID}`,
    });
    expect(out.host_actions?.[0]).toMatchObject({
      package: "openssl",
      tier: "patch_now",
      kev: true,
      top_severity: "critical",
      cves: SNAPSHOT.host_actions[0].cves.map((id) => ({
        id,
        dashboard_url: `${DASH}/vulnerabilities/${id}`,
      })),
      hosts: SNAPSHOT.host_actions[0].hosts.map((h) => ({
        ...h,
        dashboard_url: `${DASH}/hosts/${h.id}`,
      })),
    });
    expect(out.image_actions?.[0]).toMatchObject({
      image: { platform: "linux/arm64/v8", refs: ["nginx:1.27", "nginx:latest"] },
      fixable_findings: 11,
      containers: [{ text: "proxy" }, { text: "static-site" }],
    });
    expect(out.reboots_required?.[0].host.name).toBe("web-2");
    expect(out.stale_agents?.[0]).toMatchObject({ name: { text: "backup-agent" } });
    expect(out.hosts_without_docker?.[0].host.name).toBe("backup-1");
    expect(out.images_not_scored?.[0].status).toBe("unavailable");
    // Saved false values include hosts that never reported their reboot state.
    expect(out.hosts?.map((h) => h.reboot_required)).toEqual([null, null, null, true]);
    expect(out.hosts?.map((h) => h.total_open_findings)).toEqual([1, 9, 18, 14]);
    expect(out.hosts_added?.[0].contribution).toContainEqual({ metric: "patch_now", value: 1 });
    expect(out.hosts_archived).toEqual([]);
    expect(out.changes?.metrics).toHaveLength(10);
    expect(out.changes?.metrics).toContainEqual({
      metric: "total_open_findings",
      previous: 30,
      current: 42,
      delta: 12,
      percent: 40,
    });

    expect(text).toStartWith('Latest report "Monday patch list", generated 2026-09-28T07:00:04Z');
    expect(text).toContain("as of then, not now");
    expect(text).toContain("The report couldn't see everything: 1 agent(s) weren't reporting");
    expect(text).toContain("open findings 30 -> 42 (+40%)");
    expect(text).toContain("(section hosts_archived): none");

    for (const shown of [JSON.stringify(out), text]) {
      expect(shown).not.toContain(SECRET);
      expect(shown).not.toContain("31337");
    }
  });

  test("always says which gaps a report doesn't record", async () => {
    const clean = detail();

    clean.snapshot = {
      ...SNAPSHOT,
      host_actions: [],
      coverage: { stale_agents: [], hosts_without_docker: [], images_not_scored: [] },
    };

    for (const args of [{}, { section: "host_actions" }, { section: "hosts" }]) {
      const { out } = await run(fakes([clean]), args);

      expect(out.gaps_not_recorded).toEqual([
        "package_lists",
        "os_advisories",
        "revoked_or_never_seen_agents",
        "partial_docker_lists",
        "images_not_assessed",
        "reboot_state",
      ]);
    }

    const { description } = getReportToolOf(fakes([clean]).deps);

    expect(description).toContain("No report records every gap (gaps_not_recorded)");
    expect(description).toContain("a package list that couldn't be read");
    expect(description).toContain("an OS release without vulnerability data");
    expect(description).toContain("a host that never reported isn't mentioned");
    expect(description).toContain("0 or an empty list doesn't prove that nothing was wrong");
  });

  test("section returns one list, and null for the others", async () => {
    const { out, text } = await run(fakes([detail()]), { id: ID, section: "hosts", limit: 3 });

    expect(out.latest).toBe(false);
    expect(out.hosts).toHaveLength(3);
    expect(out.next_cursor).not.toBeNull();
    expect(out.host_actions).toBeNull();
    expect(out.hosts_archived).toBeNull();
    expect(out.totals.host_actions).toBe(3);
    expect(text).toContain("(section hosts): 3 of 4 on this page");
    expect(text).not.toContain("(section host_actions)");
  });

  test("names inside an item are cut with a count, and complete with section", async () => {
    const cves = Array.from({ length: 30 }, (_, i) => `CVE-2026-${1000 + i}`);
    const snapshot = {
      ...SNAPSHOT,
      host_actions: [{ ...SNAPSHOT.host_actions[0], cves, cve_count: 30 }],
    };
    const f = fakes([detail({ snapshot })]);
    const all = await run(f);
    const one = await run(f, { section: "host_actions" });

    expect(all.out.host_actions?.[0]).toMatchObject({ cve_count: 30, more_cves: 20 });
    expect(all.out.host_actions?.[0].cves).toHaveLength(10);
    expect(all.text).toContain("CVE-2026-1009 and 20 more");
    expect(one.out.host_actions?.[0].more_cves).toBe(0);
    expect(one.out.host_actions?.[0].cves.map((c) => c.id)).toEqual(cves);
  });

  test("later pages stay with the report the first one was about", async () => {
    const f = fakes([detail(), detail({ id: OTHER_ID })]);
    const first = await run(f, { section: "hosts", limit: 3 });

    f.latest.unshift(OTHER_ID);

    const next = await run(f, { section: "hosts", limit: 3, cursor: first.out.next_cursor });

    expect(next.out.id).toBe(ID);
    expect(next.out.hosts?.map((h) => h.host.name)).toEqual(["web-2"]);
    expect((await run(f)).out.id).toBe(OTHER_ID);
  });

  test("a first report has nothing to compare with", async () => {
    const { out, text } = await run(fakes([detail({ snapshot: { ...SNAPSHOT, changes: null } })]));

    expect(out.changes).toBeNull();
    expect(out.hosts_added).toBeNull();
    expect(out.totals.hosts_added).toBeNull();
    expect(text).toContain("There was no previous report to compare this one with.");
    expect(text).not.toContain("(section hosts_added)");
  });

  test("says when the previous report isn't comparable", async () => {
    const changes = { ...SNAPSHOT.changes!, comparable: false, metrics: {} };
    const { out, text } = await run(fakes([detail({ snapshot: { ...SNAPSHOT, changes } })]));

    expect(out.changes).toMatchObject({ comparable: false, metrics: [] });
    expect(text).toContain("no number can be compared");
    expect(text).toContain("used other rules");
  });

  test("says when there are no reports, and when the id isn't one", async () => {
    expect((await run(fakes([]))).error).toContain("No report has been generated");
    expect((await run(fakes([]), { id: OTHER_ID })).error).toContain(
      `No report with the id "${OTHER_ID}" in this workspace`,
    );
    expect((await run(fakes([]), { id: "latest" })).error).toContain("Invalid arguments");
  });

  test.each([2, undefined])("refuses schema version %p", async (schema_version) => {
    const snapshot = { schema_version } as unknown as ReportSnapshot;
    const { error } = await run(fakes([detail({ snapshot })]));

    expect(error).toContain("a format this version of limpet.sh can't read");
  });
});
