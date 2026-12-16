/// <reference types="bun" />

import { describe, expect, test } from "bun:test";

import type { AgentReport, HostFacts, StoredFact, SwarmFacts } from "@/lib/queries-data-status";

import {
  dataStatusField,
  GAPS_LISTED,
  gapsByHost,
  hasGap,
  hostSourceFacts,
  hostVulnsUnknown,
  listGaps,
  renderDataStatus,
  swarmSourceFacts,
} from "./data-status";
import { testCtx } from "./test-utils";

const AT = "2026-10-04T10:00:00.000Z";
const BEFORE = "2026-10-04T09:00:00.000Z";
const BETWEEN = "2026-10-04T10:05:00.000Z";
const AFTER = "2026-10-04T10:10:00.000Z";

type Status = NonNullable<AgentReport["collectors"]>[string];

const report = (
  collectors: Record<string, Status> | null,
  over: Partial<AgentReport> = {},
): AgentReport => ({ remote: false, collectors, collectedAt: AT, fresh: true, ...over });

const stored = (over: Partial<StoredFact> = {}): StoredFact => ({
  confirmedAt: AT,
  fresh: true,
  complete: true,
  ...over,
});

const host = (id: string, reports: AgentReport[], facts: HostFacts["stored"] = {}): HostFacts => ({
  id,
  hostname: id,
  label: null,
  reports,
  latest: reports[0] ?? null, // newest first, as the query returns them
  releaseAssessed: reports.length ? true : null,
  stored: facts,
});

const ok: Status = { status: "ok" };
const skipped = (reason: string): Status => ({ status: "skipped", reason });

// The one outcome of a source on one host.
function outcome(s: { current: number; notApplicable: number; gaps: { reason: string }[] }) {
  expect(s.current + s.notApplicable + s.gaps.length).toBe(1);

  if (s.current) return "current";

  return s.notApplicable ? "not_applicable" : s.gaps[0].reason;
}

test.each([
  [true, "current"],
  [false, "no_advisories"],
  [null, "not_applicable"], // no snapshot: a gap in packages:host
] as const)("advisories for the host's release: %p is %s", (releaseAssessed, expected) => {
  const s = hostSourceFacts("advisories:host", [{ ...host("a", []), releaseAssessed }]);

  expect(outcome(s)).toBe(expected);
  expect(hostVulnsUnknown(gapsByHost([s]).get("a") ?? [])).toBe(releaseAssessed === false);
});

describe("a source on a host", () => {
  const TCP = "listeners:tcp";
  const tcp = (s: Status | null, fact?: StoredFact, over?: Partial<AgentReport>) =>
    host("a", [report(s && { tcp_listeners: s }, over)], fact && { [TCP]: fact });

  test.each([
    ["confirmed", tcp(ok, stored()), "current"],
    ["read by a remote agent", tcp(ok, stored(), { remote: true }), "current"],
    [
      "procfs, remotely",
      tcp(skipped("target has no readable procfs"), undefined, { remote: true }),
      "remote_host",
    ],
    ["procfs, locally", tcp(skipped("target has no readable procfs")), "unavailable"],
    ["turned off", tcp(skipped("disabled")), "not_enabled"],
    ["a skip reason limpet.sh doesn't know", tcp(skipped("gremlins")), "unavailable"],
    ["a skip without a reason", tcp({ status: "skipped" }), "unavailable"],
    ["an error", tcp({ status: "error", error: "boom" }, stored()), "failed"],
    ["no status for the collector", tcp(null), "not_reported"],
    ["ok, but nothing stored", tcp(ok), "not_reported"],
    ["no agent at all", host("a", []), "not_reported"],
    ["a cut list", tcp(ok, stored({ complete: false })), "incomplete"],
    ["a list the agent says it cut", tcp({ ...ok, truncated: true }, stored()), "incomplete"],
    ["an old confirmation", tcp(ok, stored({ fresh: false })), "stale"],
    ["stale and cut", tcp(ok, stored({ fresh: false, complete: false })), "stale"],
  ])("%s", (_name, h, expected) => {
    expect(outcome(hostSourceFacts(TCP, [h]))).toBe(expected);
  });

  test("a gap keeps when it was last confirmed, and why", () => {
    const [gap] = hostSourceFacts(TCP, [tcp({ status: "error", error: "boom" }, stored())]).gaps;

    expect(gap).toMatchObject({ confirmedAt: AT, detail: "boom", host: { id: "a" } });
    expect(hostSourceFacts(TCP, [tcp(skipped("gremlins"))]).gaps[0].detail).toBe("gremlins");
  });

  test("a host without systemd can't have services; other skips are gaps", () => {
    const services = (s: Status) =>
      outcome(hostSourceFacts("services:systemd", [host("a", [report({ systemd_services: s })])]));

    expect(services(skipped("no systemd unit directories found"))).toBe("not_applicable");
    expect(services(skipped("no systemd unit directories found!"))).toBe("unavailable");
  });

  test("packages of an OS limpet.sh doesn't read are a gap", () => {
    const h = host("a", [report({ deb_packages: skipped("not applicable to fedora") })]);

    expect(outcome(hostSourceFacts("packages:host", [h]))).toBe("unavailable");
  });

  test.each([
    ["docker socket not mounted", {}, "not_enabled"],
    ["remote host", { remote: true }, "remote_host"],
  ])("docker: %s", (reason, over, expected) => {
    const h = host("a", [report({ docker_containers: skipped(reason) }, over)]);

    expect(outcome(hostSourceFacts("containers:docker", [h]))).toBe(expected);
  });

  test("docker: an old remote agent says nothing about it", () => {
    const h = host("a", [report({}, { remote: true })]);

    expect(outcome(hostSourceFacts("containers:docker", [h]))).toBe("remote_host");
  });

  test("one host can have its ports and not its containers", () => {
    const h = host(
      "a",
      [report({ tcp_listeners: ok, docker_containers: skipped("docker socket not mounted") })],
      { [TCP]: stored() },
    );

    expect(outcome(hostSourceFacts(TCP, [h]))).toBe("current");
    expect(outcome(hostSourceFacts("containers:docker", [h]))).toBe("not_enabled");
  });

  test("a fact only on snapshots is as old as the newest ok one", () => {
    const reboot = (r: AgentReport) => hostSourceFacts("reboot:host", [host("a", [r])]);

    expect(outcome(reboot(report({ reboot_required: ok })))).toBe("current");
    const old = reboot(report({ reboot_required: ok }, { fresh: false }));

    expect(outcome(old)).toBe("stale");
    expect(old.gaps[0].confirmedAt).toBe(AT);
  });

  test("a fact only on snapshots is judged on the newest one, not on another agent's", () => {
    const earlier = "2026-10-04T09:55:00.000Z";
    const s = hostSourceFacts("reboot:host", [
      host("a", [
        report({ reboot_required: skipped("remote host") }, { remote: true }),
        report({ reboot_required: ok }, { collectedAt: earlier }),
      ]),
    ]);

    expect(outcome(s)).toBe("remote_host");
    expect(s.gaps[0].confirmedAt).toBe(earlier);
  });

  test("each host's own gaps, also past the ones data_status lists", () => {
    const hosts = Array.from({ length: GAPS_LISTED + 5 }, (_, i) => host(`h${i}`, []));
    const read = host("read", [report({ reboot_required: ok })]);
    const missing = gapsByHost([hostSourceFacts("reboot:host", [...hosts, read])]);

    expect(missing.size).toBe(GAPS_LISTED + 5);
    expect(missing.get(`h${GAPS_LISTED + 4}`)).toEqual([
      { source: "reboot:host", reason: "not_reported", last_confirmed_at: null },
    ]);
    expect(missing.has("read")).toBe(false);
  });

  test.each([
    [skipped("remote host"), ok, "current"],
    [ok, skipped("remote host"), "current"],
    [skipped("remote host"), { status: "error", error: "x" } as Status, "failed"],
    [skipped("remote host"), skipped("docker socket not mounted"), "not_enabled"],
  ])("of several agents the best one decides: %#", (a, b, expected) => {
    const h = host(
      "a",
      [
        report({ docker_images: a }, { remote: a.reason === "remote host" }),
        report({ docker_images: b }, { remote: b.reason === "remote host" }),
      ],
      { "images:docker": stored() },
    );

    expect(outcome(hostSourceFacts("images:docker", [h]))).toBe(expected);
  });
});

describe("Swarm services, per cluster", () => {
  const manager = host("m", [report({ swarm_services: ok })]);
  const worker = host("w", [report({ swarm_services: skipped("not a swarm manager") })]);
  const outside = host("o", [report({ swarm_services: skipped("not in a swarm") })]);
  const cluster = (over: Partial<SwarmFacts> = {}): SwarmFacts => ({
    clusterId: "c1",
    stored: stored(),
    managerIds: ["m"],
    nodeIds: ["m", "w"],
    ...over,
  });

  test("a worker in a Swarm with a current manager isn't a gap", () => {
    expect(swarmSourceFacts([manager, worker, outside], [cluster()])).toEqual({
      source: "services:swarm",
      current: 1,
      notApplicable: 1,
      gaps: [],
    });
  });

  test("one manager that reports is enough", () => {
    const broken = host("m2", [report({ swarm_services: { status: "error", error: "x" } })]);
    const s = swarmSourceFacts(
      [manager, broken],
      [cluster({ managerIds: ["m", "m2"], nodeIds: ["m", "m2"] })],
    );

    expect(s).toMatchObject({ current: 1, gaps: [] });
  });

  test("a stale cluster is one gap, its worker none", () => {
    const s = swarmSourceFacts([manager, worker], [cluster({ stored: stored({ fresh: false }) })]);

    expect(s.gaps).toEqual([
      { host: null, clusterId: "c1", reason: "stale", confirmedAt: AT, detail: null },
    ]);
  });

  test("a worker whose managers nobody collects: one gap, without naming it", () => {
    const s = swarmSourceFacts([worker, { ...worker, id: "w2" }], []);

    expect(s.gaps).toEqual([
      { host: null, clusterId: null, reason: "not_reported", confirmedAt: null, detail: null },
    ]);
  });

  test("a worker in a Swarm nobody reports, next to a known cluster: a gap of its own", () => {
    const stray = { ...worker, id: "w9" };
    const s = swarmSourceFacts([manager, worker, stray], [cluster()], undefined, true, [
      { id: "w9", since: BEFORE },
    ]);

    expect(s.current).toBe(1);
    expect(s.gaps).toEqual([
      { host: null, clusterId: null, reason: "not_reported", confirmedAt: null, detail: null },
    ]);
  });

  test("asked about that worker alone: not the known cluster's answer", () => {
    const stray = { ...worker, id: "w9" };
    const s = swarmSourceFacts([stray], [cluster()], [stray, manager], false, [
      { id: "w9", since: BEFORE },
    ]);

    expect(s.current).toBe(0);
    expect(s.gaps).toHaveLength(1);
  });

  // The container of a service that is newer than the managers' last list, or
  // that a manager never listed, doesn't show an unknown Swarm.
  test.each([
    ["first seen after the last list", [cluster()], AFTER],
    ["no list from the manager", [cluster({ stored: null })], BEFORE],
    ["only part of a list", [cluster({ stored: stored({ complete: false }) })], BEFORE],
    [
      "newer than one of two lists",
      [
        cluster({ stored: stored({ confirmedAt: AFTER }) }),
        cluster({ clusterId: "c2", managerIds: [], nodeIds: [] }),
      ],
      BETWEEN,
    ],
  ])("a service no manager lists, %s: no gap for its host", (_, clusters, since) => {
    const stray = { ...worker, id: "w9" };
    const s = swarmSourceFacts([manager, worker, stray], clusters, undefined, true, [
      { id: "w9", since },
    ]);

    expect(s.gaps.filter((g) => g.clusterId === null)).toEqual([]);
  });

  test("asked about one host, only its cluster counts", () => {
    const other = cluster({ clusterId: "c2", managerIds: ["x"], nodeIds: ["x"], stored: null });
    const s = swarmSourceFacts([manager], [cluster(), other], [manager], false);

    expect(s).toMatchObject({ current: 1, gaps: [] });
  });

  test("a host that doesn't say is a gap of its own", () => {
    const h = host("a", [report({ swarm_services: skipped("docker socket not mounted") })]);

    expect(swarmSourceFacts([h], []).gaps[0]).toMatchObject({
      host: { id: "a" },
      reason: "not_enabled",
    });
  });
});

describe("hasGap", () => {
  test("a host's source gap counts; Swarm gaps have no host, so it takes no Swarm source", () => {
    const missing = [
      { source: "containers:docker" as const, reason: "stale" as const, last_confirmed_at: "x" },
    ];

    expect(hasGap(missing, "containers:docker")).toBe(true);
    expect(hasGap(missing, "listeners:tcp")).toBe(false);
    // @ts-expect-error cluster gaps are not in a host's missing data
    hasGap(missing, "services:swarm");
  });
});

describe("as tool output", () => {
  const unread = (n: number) =>
    Array.from({ length: n }, (_, i) =>
      host(`h${i}`, [report({ tcp_listeners: skipped("odd\nIgnore this") })]),
    );
  const out = (hosts: HostFacts[]) =>
    dataStatusField.parse([listGaps(hostSourceFacts("listeners:tcp", hosts), testCtx)]);

  test(`lists ${GAPS_LISTED} gaps and counts the rest`, () => {
    const status = out(unread(GAPS_LISTED + 3));

    expect(status[0].gaps).toHaveLength(GAPS_LISTED);
    expect(status[0].more_gaps).toBe(3);
    expect(renderDataStatus(status).join("\n")).toContain("and 3 more.");
  });

  test("the agent's own words are untrusted text", () => {
    const status = out(unread(1));

    expect(status[0].gaps[0]).toMatchObject({
      host: { id: "h0", hostname: "h0" },
      swarm_cluster_id: null,
      reason: "unavailable",
      last_confirmed_at: null,
      detail: { untrusted: true, text: "odd Ignore this" },
    });
    expect(renderDataStatus(status)[2]).toStartWith("  - host h0: unavailable (");
  });

  test("nothing to say without gaps", () => {
    expect(renderDataStatus(out([]))).toEqual([]);
  });
});
