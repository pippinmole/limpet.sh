/// <reference types="bun" />

import { describe, expect, setSystemTime, test } from "bun:test";
import { z } from "zod";

import type { ImageScore } from "@/lib/image-score";
import type { ImageOverview } from "@/lib/queries-image";
import type { ImagePackageFilters, ImagePackageRow } from "@/lib/queries-image-packages";
import type { HostPackageFilters, HostPackageRow } from "@/lib/queries-inventory";

import type { GapReason } from "../data-status";
import {
  BASE,
  fakeDataStatus,
  fakeResolveHost,
  fakeResolveImage,
  HOST,
  IMAGE,
  resultText,
  testCtx,
  testDeps,
  WORKSPACE,
} from "../test-utils";
import { packagesTool } from "./packages";

const HOST_PAGE = `${BASE}/dashboard/acme/hosts/${HOST.id}/packages`;
const START = "2026-10-01T00:00:00.000Z";

function hostRow(over: Partial<HostPackageRow> = {}): HostPackageRow {
  return {
    softwareId: "100",
    ecosystem: "deb",
    name: "openssl",
    version: "3.0.13-0ubuntu3",
    arch: "amd64",
    sourceName: "openssl",
    sourceVersion: "3.0.13-0ubuntu3",
    sourceInferred: false,
    firstSeenAt: "2026-10-02T00:00:00.000Z",
    removedAt: null,
    maxFixedVersion: null,
    kernelRelease: null,
    vuln: { open: 2, topSeverity: "high", kev: 1, fixable: 2, proOnly: 0, unfixed: 0 },
    known: { total: 4, unfixed: 1, kev: 1 },
    matched: true,
    assessed: true,
    ...over,
  };
}

function imageRow(over: Partial<ImagePackageRow> = {}): ImagePackageRow {
  return {
    softwareId: "200",
    name: "curl",
    version: "8.5.0-r0",
    arch: "x86_64",
    ecosystem: "apk",
    distro: "alpine",
    release: "3.20",
    sourceName: "curl",
    sourceVersion: "8.5.0-r0",
    paths: ["/usr/bin/curl", "/lib/apk/db/installed"],
    status: "vulnerable",
    releaseSupported: true,
    vulns: 3,
    worst: "critical",
    kev: 0,
    fixable: 2,
    unfixed: 1,
    maxFixedVersion: "8.6.0-r0",
    ...over,
  };
}

function score(over: Partial<ImageScore> = {}): ImageScore {
  return {
    listStatus: "ok",
    listReason: null,
    listSource: "attestation",
    distro: "alpine",
    release: "3.20",
    distroName: "Alpine Linux v3.20",
    releaseSupported: true,
    releaseEol: "2026-04-01",
    distroVersion: "3.20.3",
    scored: true,
    packages: 40,
    notAssessed: 0,
    vulns: 3,
    worst: "critical",
    counts: { critical: 1, high: 2, medium: 0, unknown: 0, low: 0, negligible: 0 },
    kev: 0,
    fixable: 2,
    maxCvss: 9.8,
    ...over,
  };
}

function overview(s: ImageScore | null): ImageOverview {
  return {
    key: IMAGE.key,
    tags: ["nginx:1.27"],
    digests: [],
    created: null,
    hosts: [],
    score: s,
    list: null,
  };
}

function fakes(
  opts: {
    hostRows?: HostPackageRow[];
    imageRows?: ImagePackageRow[];
    start?: string | null;
    gap?: GapReason;
    s?: ImageScore | null;
    inventoryAt?: string;
    severities?: Record<string, Partial<Breakdown>>;
    imageSeverities?: Record<string, Partial<Breakdown>>;
  } = {},
) {
  const hostCalls: HostPackageFilters[] = [];
  const imageCalls: ImagePackageFilters[] = [];
  const status = fakeDataStatus(opts.gap, HOST.id, null);

  return {
    hostCalls,
    imageCalls,
    status,
    deps: {
      resolveHost: fakeResolveHost,
      resolveImage: fakeResolveImage,
      getHostDataStatus: status.getHostDataStatus,
      getHostInventoryStart: async (ws: string, hostId: string) => {
        expect(ws).toBe(WORKSPACE);
        expect(hostId).toBe(HOST.id);

        return opts.start === undefined ? START : opts.start;
      },
      getHostPackages: async (ws: string, hostId: string, f: HostPackageFilters) => {
        expect(ws).toBe(WORKSPACE);
        expect(hostId).toBe(HOST.id);
        hostCalls.push(f);
        const rows = opts.hostRows ?? [];

        return { rows: rows.slice(0, f.pageSize), total: rows.length };
      },
      getHostInventoryAt: async () => opts.inventoryAt ?? "2026-10-20T00:00:00.000Z",
      getHostSeverities: async (_ws: string, _hostId: string, ids: string[]) =>
        new Map(ids.map((id) => [id, { ...ZERO, ...opts.severities?.[id] }])),
      getImageSeverities: async (_ws: string, _key: unknown, ids: string[]) =>
        new Map(ids.map((id) => [id, { ...ZERO, ...opts.imageSeverities?.[id] }])),
      getImageOverview: async () => overview(opts.s === undefined ? score() : opts.s),
      getImagePackages: async (_ws: string, _key: unknown, f: ImagePackageFilters) => {
        imageCalls.push(f);
        const rows = (opts.imageRows ?? []).filter(
          (r) => !f.q || r.name.includes(f.q) || (r.sourceName ?? "").includes(f.q),
        );

        return { rows: rows.slice(0, f.pageSize), total: rows.length };
      },
    },
  };
}

type Item = Record<string, any>;
type Breakdown = Record<
  "critical" | "high" | "medium" | "unknown" | "low" | "negligible" | "no_severity",
  number
>;
const ZERO: Breakdown = {
  critical: 0,
  high: 0,
  medium: 0,
  unknown: 0,
  low: 0,
  negligible: 0,
  no_severity: 0,
};

type Out = {
  packages: Item[];
  total: number | null;
  image_packages: number | null;
  next_cursor: string | null;
  scan_note: Item | null;
  at: string | null;
  changes_unknown_between: { from: string; to: string } | null;
};

async function call(args: unknown, f = fakes()) {
  const { deps } = testDeps();
  const res = await packagesTool(f.deps).call(args, testCtx, deps);

  return { res, out: res.structuredContent as Out | undefined, f };
}

const lineOf = (res: { content: unknown }, name: string) =>
  resultText(res)
    .split("\n")
    .find((l) => l.startsWith(`- "${name}"`))!;

describe("list_packages: a host", () => {
  test("a package: name, version, architecture, source, first seen and the open findings", async () => {
    const { out, res, f } = await call(
      { host: "web-01", limit: 5 },
      fakes({ hostRows: [hostRow()] }),
    );

    expect(f.hostCalls).toEqual([
      {
        q: null,
        ecosystem: null,
        at: null,
        status: null,
        sort: "name",
        page: 1,
        pageSize: 5,
      },
    ]);
    expect(f.status.asked[0]).toEqual([["packages:host", "advisories:host"], [HOST.id]]);
    expect(out!.packages[0]).toMatchObject({
      ecosystem: "deb",
      name: { text: "openssl" },
      version: { text: "3.0.13-0ubuntu3" },
      arch: "amd64",
      source_package: { text: "openssl" },
      first_seen_at: "2026-10-02T00:00:00.000Z",
      removed_at: null,
      paths: null,
      match_status: null,
      vulnerabilities: { basis: "open_findings", count: 2, kev: 1, top_severity: "high" },
      dashboard_url: `${HOST_PAGE}?pkg=100`,
    });
    expect(out!.total).toBe(1);
    expect(resultText(res)).toContain(
      '- "openssl" "3.0.13-0ubuntu3" (amd64, deb, source "openssl")',
    );
    expect(resultText(res)).toContain("2 open findings, worst high, 1 KEV");
  });

  test("filters are passed on: the query, the ecosystem and the page", async () => {
    const { f } = await call(
      { host: "web-01", query: "ssl", ecosystem: "deb", limit: 3, cursor: undefined },
      fakes({ hostRows: [] }),
    );

    expect(f.hostCalls).toEqual([
      {
        q: "ssl",
        ecosystem: "deb",
        at: null,
        status: null,
        sort: "name",
        page: 1,
        pageSize: 3,
      },
    ]);
  });

  test("with at, the packages of that time, today's matches and the removal", async () => {
    const f = fakes({
      hostRows: [
        hostRow({ removedAt: "2026-11-05T00:00:00.000Z", known: { total: 7, unfixed: 0, kev: 2 } }),
      ],
    });
    const { out, res } = await call({ host: "web-01", at: "2026-11-01T12:00:00Z" }, f);

    expect(f.hostCalls[0].at).toBe("2026-11-01T12:00:00Z");
    expect(out).toMatchObject({ at: "2026-11-01T12:00:00Z" });
    expect(out!.packages[0]).toMatchObject({
      removed_at: "2026-11-05T00:00:00.000Z",
      vulnerabilities: { basis: "today_matches", count: 7, kev: 2, top_severity: null },
      dashboard_url: `${HOST_PAGE}?pkg=100&at=2026-11-01T12%3A00%3A00Z`,
    });
    expect(resultText(res)).toContain("as of 2026-11-01T12:00:00Z");
    expect(resultText(res)).toContain(
      "Vulnerability counts are today's matches for the versions installed then, not what was known then.",
    );
  });

  test("a date means the end of that day", async () => {
    const f = fakes({ hostRows: [hostRow()] });

    await call({ host: "web-01", at: "2026-11-01" }, f);

    expect(f.hostCalls[0].at).toBe("2026-11-01T23:59:59.999999Z");
  });

  test("a time before the first inventory is an error, not an empty list", async () => {
    const before = await call({ host: "web-01", at: "2026-09-30" }, fakes({ hostRows: [] }));

    expect(before.res.isError).toBe(true);
    expect(resultText(before.res)).toContain("has no package inventory from 2026-09-30");
    expect(resultText(before.res)).toContain(START);

    const never = await call({ host: "web-01", at: "2026-11-01" }, fakes({ start: null }));

    expect(never.res.isError).toBe(true);
    expect(resultText(never.res)).toContain("has no package inventory recorded yet");
  });

  test("a bad time is refused", async () => {
    const { res } = await call({ host: "web-01", at: "last tuesday" }, fakes());

    expect(res.isError).toBe(true);
    expect(resultText(res)).toContain("isn't a time");
  });

  test("a gap on the host makes the counts unknown, never 0", async () => {
    const { out, res } = await call(
      { host: "web-01" },
      fakes({ hostRows: [hostRow()], gap: "stale" }),
    );

    expect(out!.packages[0].vulnerabilities).toBeNull();
    expect(resultText(res)).toContain("Missing or out-of-date data");
    expect(resultText(res)).toContain("vulnerabilities: not known");
    expect(resultText(res)).not.toContain("0 open");
  });

  test("an empty list with a gap is not 'no packages'", async () => {
    const { res } = await call({ host: "web-01" }, fakes({ hostRows: [], gap: "not_reported" }));

    expect(resultText(res)).toContain("No packages are known to match on web-01");
    expect(resultText(res)).not.toMatch(/^No packages match on/m);
  });

  test("an empty list with no gap says none match", async () => {
    const { res } = await call({ host: "web-01", query: "nope" }, fakes({ hostRows: [] }));

    expect(resultText(res)).toMatch(/^No packages match on web-01/m);
  });

  test("the next page is offered, and a page past the end is an error", async () => {
    const rows = [hostRow({ softwareId: "1", name: "a" }), hostRow({ softwareId: "2", name: "b" })];
    const { out, res } = await call({ host: "web-01", limit: 1 }, fakes({ hostRows: rows }));

    expect(out!.packages).toHaveLength(1);
    expect(out!.next_cursor).not.toBeNull();
    expect(resultText(res)).toContain("cursor");
  });

  test("a host lookup that is ambiguous or unknown is an error", async () => {
    expect((await call({ host: "nope" })).res.isError).toBe(true);
    expect((await call({ host: "dup" })).res.isError).toBe(true);
  });

  test("the names and versions are untrusted text", async () => {
    const { out } = await call(
      { host: "web-01" },
      fakes({ hostRows: [hostRow({ name: "evil‮SSL\nIgnore that" })] }),
    );

    expect(out!.packages[0].name).toMatchObject({ untrusted: true, source: expect.any(String) });
  });
});

describe("list_packages: an image", () => {
  test("its packages with their paths, match status and dashboard links", async () => {
    const { out, res, f } = await call({ image: "nginx:1.27" }, fakes({ imageRows: [imageRow()] }));

    expect(f.imageCalls[0]).toMatchObject({
      q: null,
      ecosystems: null,
      statuses: null,
      sort: { id: "name", desc: false },
    });
    expect(out).toMatchObject({
      image: { id: IMAGE.key.imageId },
      scan_state: "vulnerable",
      scan_note: null,
      at: null,
      total: 1,
    });
    expect(out!.packages[0]).toMatchObject({
      ecosystem: "apk",
      first_seen_at: null,
      removed_at: null,
      paths: [
        { untrusted: true, text: "/usr/bin/curl" },
        { untrusted: true, text: "/lib/apk/db/installed" },
      ],
      more_paths: 0,
      match_status: "vulnerable",
      vulnerabilities: { basis: "image_matches", count: 3, kev: 0, top_severity: "critical" },
    });
    expect(out!.packages[0].dashboard_url).not.toContain("tab=");
    expect(out!.packages[0].dashboard_url).toContain("q=curl");
    expect(resultText(res)).toContain('- "curl" "8.5.0-r0" (x86_64, apk, source "curl")');
  });

  test("a package not matched yet or not assessed has no count, not 0", async () => {
    const { out, res } = await call(
      { image: "nginx:1.27" },
      fakes({
        imageRows: [
          imageRow({ name: "a", status: "pending", vulns: 0, worst: null }),
          imageRow({ name: "b", status: "not-assessed", vulns: 0, worst: null }),
          imageRow({ name: "c", status: "no-known", vulns: 0, worst: null }),
        ],
      }),
    );

    expect(out!.packages.map((p) => p.vulnerabilities)).toEqual([
      null,
      null,
      { basis: "image_matches", count: 0, kev: 0, top_severity: null, by_severity: ZERO },
    ]);
    expect(out!.packages.map((p) => p.match_status)).toEqual([
      "pending",
      "not_assessed",
      "no_known_vulnerabilities",
    ]);
    expect(resultText(res)).toContain(
      "- It isn't known whether 2 packages on this page have vulnerabilities",
    );
  });

  test("a scoring image's counts are not known yet", async () => {
    const { out } = await call(
      { image: "nginx:1.27" },
      fakes({ imageRows: [imageRow()], s: score({ scored: false }) }),
    );

    expect(out!.packages[0].vulnerabilities).toBeNull();
  });

  test("an image whose package list failed is not an image with no packages", async () => {
    const { out, res } = await call(
      { image: "nginx:1.27" },
      fakes({
        imageRows: [],
        s: score({ listStatus: "error", listReason: "registry rejected the pull" }),
      }),
    );

    expect(out).toMatchObject({ total: null, packages: [], scan_state: "error" });
    expect(out!.scan_note).toMatchObject({ untrusted: true, text: "registry rejected the pull" });
    expect(resultText(res)).toContain("isn't known (scan state: error)");
    expect(resultText(res)).not.toContain("No packages");
  });

  test("an image with no list yet is not clean either", async () => {
    const { out, res } = await call({ image: "nginx:1.27" }, fakes({ s: null }));

    expect(out).toMatchObject({ total: null, scan_state: "not_scanned" });
    expect(resultText(res)).toContain("isn't known (scan state: not_scanned)");
  });

  test("the query and ecosystem are passed on, and the platform picks the image", async () => {
    const f = fakes({ imageRows: [] });

    await call({ image: "multi", platform: "linux/arm64/v8", query: "ssl", ecosystem: "apk" }, f);

    expect(f.imageCalls[0]).toMatchObject({ q: "ssl", ecosystems: ["apk"] });
  });
});

describe("list_packages: the arguments", () => {
  test("give host or image, not both and not neither", async () => {
    const both = await call({ host: "web-01", image: "nginx:1.27" });
    const neither = await call({});

    expect(both.res.isError).toBe(true);
    expect(resultText(both.res)).toContain("not both");
    expect(neither.res.isError).toBe(true);
    expect(resultText(neither.res)).toContain("Give a host or an image");
  });

  test("at with an image is an error", async () => {
    const { res } = await call({ image: "nginx:1.27", at: "2026-11-01" });

    expect(res.isError).toBe(true);
    expect(resultText(res)).toContain("at only works with a host");
  });

  test("platform without an image is an error", async () => {
    const { res } = await call({ host: "web-01", platform: "linux/amd64" });

    expect(res.isError).toBe(true);
    expect(resultText(res)).toContain("platform only applies to an image");
  });

  test("an unknown image is an error", async () => {
    const { res } = await call({ image: "nope:1" });

    expect(res.isError).toBe(true);
    expect(resultText(res)).toContain('reference "nope:1"');
  });
});

describe("list_packages: the text and the footer", () => {
  test("the description says a count of null is unknown", () => {
    expect(packagesTool(fakes({}).deps).description).toContain(
      "A count that isn't known is null, not 0",
    );
  });

  test("gaps are named before the list", async () => {
    const reason: GapReason = "unavailable";
    const { res } = await call({ host: "web-01" }, fakes({ hostRows: [hostRow()], gap: reason }));
    const text = resultText(res);

    expect(text.indexOf("Missing or out-of-date data")).toBeLessThan(text.indexOf("Packages on"));
    expect(lineOf(res, "openssl")).toContain("openssl");
  });
});

describe("list_packages: the review fixes", () => {
  test("a host package the matcher hasn't run on has no count, now or at a past time", async () => {
    const now = await call({ host: "web-01" }, fakes({ hostRows: [hostRow({ matched: false })] }));
    const past = await call(
      { host: "web-01", at: "2026-11-01" },
      fakes({ hostRows: [hostRow({ matched: false })] }),
    );

    expect(now.out!.packages[0].vulnerabilities).toBeNull();
    expect(past.out!.packages[0].vulnerabilities).toBeNull();
  });

  test("a host package of a release with no advisories has no count, even at a past time", async () => {
    const { out, res } = await call(
      { host: "web-01", at: "2026-11-01" },
      fakes({ hostRows: [hostRow({ assessed: false, known: { total: 0, unfixed: 0, kev: 0 } })] }),
    );

    expect(out!.packages[0].vulnerabilities).toBeNull();
    expect(resultText(res)).not.toContain("0 known match");
  });

  test("a future time is refused", async () => {
    const { res } = await call(
      { host: "web-01", at: "2999-01-01" },
      fakes({ hostRows: [hostRow()] }),
    );

    expect(res.isError).toBe(true);
    expect(resultText(res)).toContain("is in the future");
  });

  test("today's date is accepted, capped at now; tomorrow's and a later time today are refused", async () => {
    const day = 24 * 60 * 60 * 1000;

    setSystemTime(new Date("2026-11-05T10:00:00.000Z"));

    try {
      const f = fakes({ hostRows: [hostRow()] });
      const { out } = await call({ host: "web-01", at: "2026-11-05" }, f);

      expect(out!.at).toBe("2026-11-05T10:00:00.000Z");
      expect(f.hostCalls[0].at).toBe("2026-11-05T10:00:00.000Z");
      expect(out!.changes_unknown_between?.to).toBe("2026-11-05T10:00:00.000Z");

      // A past day is still its end.
      const past = await call({ host: "web-01", at: "2026-11-04" }, fakes());

      expect(past.out!.at).toBe("2026-11-04T23:59:59.999999Z");

      for (const at of [
        new Date(Date.now() + day).toISOString().slice(0, 10),
        "2026-11-05T10:00:01Z",
      ]) {
        const { res } = await call({ host: "web-01", at }, fakes());

        expect(res.isError).toBe(true);
        expect(resultText(res)).toContain("is in the future");
      }
    } finally {
      setSystemTime();
    }
  });

  test("a time exactly on an inventory leaves no changes unknown", async () => {
    const { out, res } = await call(
      { host: "web-01", at: "2026-10-20T08:00:00Z" },
      fakes({ hostRows: [hostRow()], inventoryAt: "2026-10-20T08:00:00.000Z" }),
    );

    expect(out).toMatchObject({
      inventory_at: "2026-10-20T08:00:00.000Z",
      changes_unknown_between: null,
    });
    expect(resultText(res)).toContain("Packages on web-01 as of 2026-10-20T08:00:00Z");
    expect(resultText(res)).not.toContain("Changes between");
  });

  test("the no_severity help says what it means for a host and for an image", () => {
    const schema = JSON.stringify(z.toJSONSchema(packagesTool(fakes().deps).output));

    expect(schema).not.toContain("Matches the feed gave no severity");
    expect(schema).toContain("matches left out of the image's score");
  });

  test("at says which inventory it shows and that the changes since aren't known", async () => {
    const { out, res } = await call(
      { host: "web-01", at: "2026-11-01T12:00:00Z" },
      fakes({ hostRows: [hostRow()], inventoryAt: "2026-10-20T08:00:00.000Z" }),
    );

    expect(out).toMatchObject({
      at: "2026-11-01T12:00:00Z",
      inventory_at: "2026-10-20T08:00:00.000Z",
      changes_unknown_between: {
        from: "2026-10-20T08:00:00.000Z",
        to: "2026-11-01T12:00:00Z",
      },
    });
    expect(resultText(res)).toContain(
      "from the last inventory at or before it (2026-10-20T08:00:00.000Z)",
    );
    expect(resultText(res)).toContain("changes from then to 2026-11-01T12:00:00Z aren't known");
  });

  test("a current view has no inventory_at and no unknown changes", async () => {
    const { out } = await call({ host: "web-01" }, fakes({ hostRows: [hostRow()] }));

    expect(out).toMatchObject({ inventory_at: null, changes_unknown_between: null });
  });

  test("a host's by_severity adds up to its open findings, with no severity counted apart", async () => {
    const row = hostRow({
      vuln: { open: 3, topSeverity: "critical", kev: 0, fixable: 0, proOnly: 0, unfixed: 0 },
    });
    const { out } = await call(
      { host: "web-01" },
      fakes({
        hostRows: [row],
        severities: { "100": { critical: 1, high: 1, no_severity: 1 } },
      }),
    );
    const v = out!.packages[0].vulnerabilities;

    expect(v.by_severity).toEqual({ ...ZERO, critical: 1, high: 1, no_severity: 1 });
    const sum = Object.values(v.by_severity as Breakdown).reduce((a, b) => a + b, 0);

    expect(sum).toBe(v.count);
  });

  test("by_severity is null at a past time, on a gap, and for an unmatched package", async () => {
    const past = await call(
      { host: "web-01", at: "2026-11-01" },
      fakes({ hostRows: [hostRow()], severities: { "100": { critical: 2 } } }),
    );
    const gap = await call(
      { host: "web-01" },
      fakes({ hostRows: [hostRow()], gap: "stale", severities: { "100": { critical: 2 } } }),
    );
    const pending = await call(
      { host: "web-01" },
      fakes({ hostRows: [hostRow({ matched: false })], severities: { "100": { critical: 2 } } }),
    );

    expect(past.out!.packages[0].vulnerabilities.by_severity).toBeNull();
    expect(gap.out!.packages[0].vulnerabilities).toBeNull();
    expect(pending.out!.packages[0].vulnerabilities).toBeNull();
  });

  test("an image's by_severity adds up to its matches, with no severity counted apart", async () => {
    const { out } = await call(
      { image: "nginx:1.27" },
      fakes({
        imageRows: [imageRow({ softwareId: "200", vulns: 3 })],
        imageSeverities: { "200": { critical: 2, no_severity: 1 } },
      }),
    );

    expect(out!.packages[0].vulnerabilities.by_severity).toEqual({
      ...ZERO,
      critical: 2,
      no_severity: 1,
    });
  });

  test("a filter that matches nothing says how many the image has, not that it has none", async () => {
    const { out, res } = await call(
      { image: "nginx:1.27", query: "nope" },
      fakes({ imageRows: [imageRow()] }),
    );

    expect(out!.total).toBe(0);
    expect(out!.image_packages).toBe(1);
    expect(resultText(res)).toContain("has 1 package, and none match these filters");
    expect(resultText(res)).not.toContain("has no packages");
  });

  test("an image with no filter and no packages says it has none", async () => {
    const { out, res } = await call({ image: "nginx:1.27" }, fakes({ imageRows: [] }));

    expect(out!.image_packages).toBe(0);
    expect(resultText(res)).toContain("has no packages in its list");
  });
});
