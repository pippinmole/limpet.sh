/// <reference types="bun" />

import { describe, expect, test } from "bun:test";

import type { HostListRow } from "@/lib/queries";
import type { EstateHealth, HostHealth } from "@/lib/queries-overview";

import { BASE, fakeDataStatus, resultText, testCtx, testDeps, WORKSPACE } from "../test-utils";
import { hostsTool } from "./hosts";

function health(
  id: string,
  state: HostHealth["state"],
  over: Partial<HostHealth> = {},
): HostHealth {
  return {
    id,
    name: id,
    state,
    reported: true,
    stale: state === "stale",
    reboot: state === "reboot",
    kev: state === "kev" ? 1 : 0,
    critical: 0,
    ...over,
  };
}

function hostRow(id: string, over: Partial<HostListRow> = {}): HostListRow {
  return {
    id,
    hostname: id,
    label: null,
    osFamily: "debian",
    osId: "ubuntu",
    osVersion: "24.04",
    osCodename: "noble",
    kernel: "6.8.0-45-generic",
    duplicateOf: null,
    archivedAt: null,
    mergedInto: null,
    createdAt: "2026-09-01T00:00:00.000Z",
    lastSeenAt: "2026-10-04T10:00:00.000Z",
    agents: [
      {
        id: "a",
        name: "agent-1",
        mode: "local",
        status: "online",
        errorCode: null,
        keyPending: false,
        collected: true,
      },
    ],
    openFindings: 3,
    topSeverity: "high",
    openVulns: 3,
    kevVulns: 0,
    topVulnSeverity: "high",
    rebootRequired: false,
    firingAlerts: 0,
    ...over,
  };
}

// Estate health in name order (as getEstateHealth returns it).
const estate: EstateHealth = {
  hosts: [
    health("api-01", "ok"),
    health("db-01", "reboot"),
    health("web-01", "kev", { critical: 2 }),
    health("web-02", "ok"),
  ],
  signals: {
    containers: 0,
    images: 0,
    criticalImages: 0,
    failedDeliveries: 0,
    firingAlerts: 0,
    neverConnected: [],
  },
};

const rows = [
  hostRow("api-01"),
  hostRow("db-01", { label: "Primary DB" }),
  hostRow("web-01", { openVulns: 7, topVulnSeverity: "critical" }),
  hostRow("web-02", { openVulns: 0, topVulnSeverity: null }),
  // Archived: in getHosts, not in the estate.
  hostRow("old-01", { archivedAt: "2026-09-01T00:00:00.000Z" }),
];

type Out = {
  notes: string[];
  hosts: { id: string; [k: string]: unknown }[];
  total: number;
  next_cursor: string | null;
};

async function call(args: unknown, status = fakeDataStatus()) {
  const { deps, logged } = testDeps();
  const tool = hostsTool({
    getHostDataStatus: status.getHostDataStatus,
    getEstateHealth: async (ws) => {
      expect(ws).toBe(WORKSPACE);

      return estate;
    },
    getHosts: async (ws) => {
      expect(ws).toBe(WORKSPACE);

      return rows;
    },
  });
  const res = await tool.call(args, testCtx, deps);

  return { res, out: res.structuredContent as Out | undefined, logged };
}

describe("list_hosts", () => {
  test("worst state first, then by name; archived hosts left out", async () => {
    const { out, logged } = await call(undefined);

    expect(out!.hosts.map((h) => [h.id, h.state])).toEqual([
      ["web-01", "kev"],
      ["db-01", "reboot"],
      ["api-01", "ok"],
      ["web-02", "ok"],
    ]);
    expect(out).toMatchObject({ total: 4, next_cursor: null });
    expect(logged[0].arguments).toEqual({ limit: 15 });
  });

  test("a host's facts and links", async () => {
    const { out, res } = await call({ query: "WEB-01" });

    expect(out!.hosts).toEqual([
      {
        id: "web-01",
        hostname: "web-01",
        label: null,
        state: "kev",
        os: "Ubuntu 24.04 (noble)",
        kernel: "6.8.0-45-generic",
        reboot_pending: false,
        stale: false,
        open_vulnerabilities: 7,
        kev_findings: 1,
        critical_findings: 2,
        top_severity: "critical",
        missing_data: [],
        last_seen_at: "2026-10-04T10:00:00.000Z",
        agents: [{ name: "agent-1", mode: "local", status: "online" }],
        dashboard_url: `${BASE}/dashboard/acme/hosts/web-01`,
      },
    ]);
    expect(resultText(res)).toContain(
      "- web-01 [kev] Ubuntu 24.04 (noble): 7 open, 1 KEV, 2 critical",
    );
  });

  test("query matches the label too; state filters", async () => {
    expect((await call({ query: "primary" })).out!.hosts.map((h) => h.id)).toEqual(["db-01"]);
    expect((await call({ state: "ok" })).out!.hosts.map((h) => h.id)).toEqual(["api-01", "web-02"]);
    expect((await call({ query: "old" })).out).toMatchObject({ hosts: [], total: 0 });
  });

  test("next_cursor when the limit cuts the list", async () => {
    const { out, res, logged } = await call({ limit: 2 });

    expect(out).toMatchObject({ total: 4, next_cursor: expect.any(String) });
    expect(out!.hosts).toHaveLength(2);
    expect(logged[0].resultItems).toBe(2);
    expect(resultText(res)).toContain("More not shown: call again");
  });

  test.each([
    [{ limit: 0 }, "limit"],
    [{ limit: 101 }, "limit"],
    [{ state: "broken" }, "state"],
    [{ query: "" }, "query"],
    [{ query: 5 }, "query"],
  ])("rejects %p", async (args, field) => {
    const { res } = await call(args);

    expect(res.isError).toBe(true);
    expect(resultText(res)).toStartWith(`Invalid arguments: ${field}:`);
  });

  test("an unread host: unknown, with null instead of 0 and no", async () => {
    const { out, res } = await call(undefined, fakeDataStatus("remote_host", "web-02"));
    const row = out!.hosts.find((h) => h.id === "web-02");

    expect(row).toMatchObject({
      state: "unknown",
      reboot_pending: null,
      open_vulnerabilities: null,
      kev_findings: null,
      critical_findings: null,
      missing_data: [
        { source: "packages:host", reason: "remote_host", last_confirmed_at: null },
        { source: "advisories:host", reason: "remote_host", last_confirmed_at: null },
        { source: "reboot:host", reason: "remote_host", last_confirmed_at: null },
      ],
    });
    expect(resultText(res)).toContain("- web-02 [unknown] Ubuntu 24.04 (noble): open vuln");
    expect(resultText(res)).not.toContain("web-02 [ok]");
  });

  test("findings that are known stay known, next to what is missing", async () => {
    const { out } = await call({ query: "web-01" }, fakeDataStatus("stale", "web-01"));

    expect(out!.hosts[0]).toMatchObject({
      state: "kev",
      open_vulnerabilities: 7,
      missing_data: [{ reason: "stale" }, { reason: "stale" }, { reason: "stale" }],
    });
  });

  test("the state filter follows what is known", async () => {
    const status = () => fakeDataStatus("remote_host", "web-02");

    expect((await call({ state: "unknown" }, status())).out!.hosts.map((h) => h.id)).toEqual([
      "web-02",
    ]);
    expect((await call({ state: "ok" }, status())).out!.hosts.map((h) => h.id)).not.toContain(
      "web-02",
    );
  });

  test("data_status covers the hosts the query names, whatever their state", async () => {
    const status = fakeDataStatus("stale");
    const { res } = await call({ state: "stale", query: "no-such-host" }, status);

    expect(status.asked).toEqual([[["packages:host", "advisories:host", "reboot:host"], []]]);
    expect(resultText(res)).toStartWith("Missing or out-of-date data");
    expect(resultText(res)).toContain("No hosts match in the data limpet.sh has");
  });

  test("no match gets a note only while some hosts' data is missing", async () => {
    const none = { query: "no-such-host" };

    expect((await call(none, fakeDataStatus("stale"))).out!.notes).toEqual([
      expect.stringContaining("No match doesn't mean there's no such host"),
    ]);
    expect((await call(none)).out!.notes).toEqual([]);
    expect((await call({}, fakeDataStatus("stale"))).out!.notes).toEqual([]);
  });
});
