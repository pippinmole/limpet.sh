/// <reference types="bun" />

import { describe, expect, test } from "bun:test";

import type {
  ImagePackageMatchRow,
  PackageInstallRow,
  PackageSearch,
} from "@/lib/queries-package-search";

import type { GapReason } from "../data-status";
import {
  BASE,
  fakeDataStatus,
  IMAGE,
  resultText,
  testCtx,
  testDeps,
  WORKSPACE,
} from "../test-utils";
import { findPackageTool } from "./find-package";

function install(hostname: string, over: Partial<PackageInstallRow> = {}): PackageInstallRow {
  return {
    hostId: `id-${hostname}`,
    hostname,
    label: null,
    ecosystem: "deb",
    distro: "ubuntu",
    release: "noble",
    name: "libssl3",
    version: "3.0.13-0ubuntu3.1",
    arch: "amd64",
    sourceName: "openssl",
    sourceVersion: "3.0.13-0ubuntu3.1",
    since: "2026-09-01T00:00:00.000Z",
    openFindings: 0,
    kevFindings: 0,
    fixableFindings: 0,
    topSeverity: null,
    assessed: true,
    ...over,
  };
}

function imagePkg(over: Partial<ImagePackageMatchRow> = {}): ImagePackageMatchRow {
  return {
    key: IMAGE.key,
    refs: IMAGE.refs,
    ecosystem: "deb",
    distro: "debian",
    release: "bookworm",
    name: "libssl3",
    version: "3.0.11-1~deb12u2",
    arch: "amd64",
    sourceName: "openssl",
    sourceVersion: "3.0.11-1~deb12u2",
    paths: ["/var/lib/dpkg/status"],
    hosts: 2,
    vulns: 0,
    kevVulns: 0,
    fixableVulns: 0,
    topSeverity: null,
    assessed: true,
    ...over,
  };
}

function fakes(
  rows: PackageInstallRow[] = [],
  images: ImagePackageMatchRow[] = [],
  { gap, unsearched = 0 }: { gap?: GapReason; unsearched?: number } = {},
) {
  const status = fakeDataStatus(gap);
  const calls: PackageSearch[] = [];
  const imageCalls: PackageSearch[] = [];

  return {
    calls,
    imageCalls,
    asked: status.asked,
    deps: {
      getDataStatus: status.getDataStatus,
      countImagesWithoutPackages: async () => unsearched,
      findPackageInImages: async (ws: string, q: PackageSearch) => {
        expect(ws).toBe(WORKSPACE);
        imageCalls.push(q);

        return {
          rows: images.slice(0, q.limit),
          total: images.length,
          images: new Set(images.map((r) => r.key.imageId)).size,
          vulnerableImages: new Set(images.filter((r) => r.vulns).map((r) => r.key.imageId)).size,
          unassessedImages: new Set(
            images.filter((r) => !r.vulns && !r.assessed).map((r) => r.key.imageId),
          ).size,
        };
      },
      findPackageOnHosts: async (ws: string, q: PackageSearch) => {
        expect(ws).toBe(WORKSPACE);
        calls.push(q);

        return {
          rows: rows.slice(0, q.limit),
          total: rows.length,
          hosts: new Set(rows.map((r) => r.hostId)).size,
          vulnerableHosts: new Set(rows.filter((r) => r.openFindings).map((r) => r.hostId)).size,
          unassessedHosts: new Set(
            rows.filter((r) => !r.openFindings && !r.assessed).map((r) => r.hostId),
          ).size,
        };
      },
    },
  };
}

type Out = {
  matches: Record<string, unknown>[];
  hosts: number;
  total: number;
  next_cursor: string | null;
  dashboard_url: string;
};

async function call(args: unknown, f = fakes()) {
  const { deps, logged } = testDeps();
  const res = await findPackageTool(f.deps).call(args, testCtx, deps);

  return {
    res,
    out: res.structuredContent as Out | undefined,
    logged,
    calls: f.calls,
    imageCalls: f.imageCalls,
    asked: f.asked,
  };
}

describe("find_package", () => {
  test("arguments reach the query; installs map with links", async () => {
    const rows = [
      install("web-01", {
        openFindings: 3,
        kevFindings: 1,
        fixableFindings: 2,
        topSeverity: "high",
      }),
      install("web-02", { version: "3.0.13-0ubuntu3.4", sourceVersion: "3.0.13-0ubuntu3.4" }),
    ];
    const { out, calls, res } = await call({ name: " openssl ", version: "3.0.13" }, fakes(rows));

    expect(calls).toEqual([{ name: "openssl", version: "3.0.13", limit: 15, offset: 0 }]);
    expect(out).toMatchObject({ hosts: 2, vulnerable_hosts: 1, total: 2, next_cursor: null });
    expect(out!.dashboard_url).toBe(`${BASE}/dashboard/acme/packages/openssl`);
    expect(out!.matches[0]).toEqual({
      kind: "host",
      host: {
        id: "id-web-01",
        hostname: "web-01",
        label: null,
        dashboard_url: `${BASE}/dashboard/acme/hosts/id-web-01`,
      },
      package: "libssl3",
      version: "3.0.13-0ubuntu3.1",
      arch: "amd64",
      source_package: "openssl",
      source_version: "3.0.13-0ubuntu3.1",
      ecosystem: "deb",
      distro: "ubuntu",
      release: "noble",
      installed_since: "2026-09-01T00:00:00.000Z",
      vulnerable: true,
      open_findings: 3,
      kev_findings: 1,
      fixable_findings: 2,
      top_severity: "high",
      dashboard_url: `${BASE}/dashboard/acme/hosts/id-web-01/packages?q=libssl3`,
    });
    expect(out!.matches[1]).toMatchObject({ vulnerable: false, open_findings: 0 });
    const text = resultText(res);

    expect(text).toContain(
      "- host web-01: libssl3 3.0.13-0ubuntu3.1 amd64 (source openssl 3.0.13-0ubuntu3.1); vulnerable: 3 open finding(s), worst high, 1 KEV.",
    );
    expect(text).toContain("no open findings");
  });

  test("next_cursor when the limit cuts the list", async () => {
    const rows = Array.from({ length: 4 }, (_, i) => install(`h${i}`));
    const { out, logged, res } = await call({ name: "libssl3", limit: 3 }, fakes(rows));

    expect(out).toMatchObject({ total: 4, next_cursor: expect.any(String) });
    expect(out!.matches).toHaveLength(3);
    expect(logged[0].resultItems).toBe(3);
    expect(resultText(res)).toContain("More not shown: call again");
  });

  test("not installed anywhere", async () => {
    const { out, res } = await call({ name: "nginx" });

    expect(out).toMatchObject({ matches: [], total: 0, next_cursor: null });
    expect(resultText(res)).toContain("nginx is not installed on any host or in any image on them");
  });

  test("image packages: the image, origin, paths and whether vulnerable there", async () => {
    const images = [
      imagePkg({ vulns: 3, kevVulns: 1, fixableVulns: 2, topSeverity: "critical" }),
      imagePkg({
        ecosystem: "npm",
        distro: "",
        release: "",
        name: "openssl",
        version: "1.0.0",
        arch: "",
        sourceName: null,
        sourceVersion: null,
        paths: ["/app/node_modules/openssl/package.json", "/b", "/c", "/d"],
      }),
    ];
    const { out, res, calls, imageCalls } = await call({ name: "openssl" }, fakes([], images));

    expect(calls).toEqual([{ name: "openssl", version: null, limit: 15, offset: 0 }]);
    expect(imageCalls).toEqual(calls);
    expect(out).toMatchObject({
      hosts: 0,
      images: 1,
      vulnerable_images: 1,
      total: 2,
      next_cursor: null,
    });
    expect(out!.matches[0]).toEqual({
      kind: "image",
      image: {
        id: IMAGE.key.imageId,
        platform: "linux/amd64",
        refs: IMAGE.refs,
        more_refs: 0,
        dashboard_url: `${BASE}/dashboard/acme/images/-/${encodeURIComponent(IMAGE.key.imageId)}?platform=linux%2Famd64`,
      },
      package: "libssl3",
      version: "3.0.11-1~deb12u2",
      arch: "amd64",
      source_package: "openssl",
      source_version: "3.0.11-1~deb12u2",
      ecosystem: "deb",
      origin: "os",
      paths: ["/var/lib/dpkg/status"],
      more_paths: 0,
      hosts: 2,
      vulnerable: true,
      vulnerabilities: 3,
      kev_vulnerabilities: 1,
      fixable_vulnerabilities: 2,
      top_severity: "critical",
      dashboard_url: `${BASE}/dashboard/acme/images/-/${encodeURIComponent(IMAGE.key.imageId)}?platform=linux%2Famd64&q=libssl3`,
    });
    expect(out!.matches[1]).toMatchObject({
      origin: "application",
      more_paths: 1,
      vulnerable: false,
    });
    const text = resultText(res);

    expect(text).toContain(
      "- image nginx:1.27 (linux/amd64): libssl3 3.0.11-1~deb12u2 (source openssl 3.0.11-1~deb12u2) [os, deb] at /var/lib/dpkg/status; vulnerable: 3 vulnerabilities, worst critical, 1 KEV; on 2 host(s).",
    );
    expect(text).toContain("no known vulnerabilities");
  });

  test("hosts first, then images; limit applies to each kind", async () => {
    const rows = Array.from({ length: 3 }, (_, i) => install(`h${i}`));
    const images = Array.from({ length: 3 }, () => imagePkg());
    const { out } = await call({ name: "libssl3", limit: 2 }, fakes(rows, images));

    expect(out!.matches.map((m) => m.kind)).toEqual(["host", "host", "image", "image"]);
    expect(out).toMatchObject({ total: 6, next_cursor: expect.any(String) });
  });

  test.each([
    ["host", 1, 0],
    ["image", 0, 1],
  ] as const)("kind %s queries only that kind", async (kind, hostCalls, imageCalls) => {
    const r = await call({ name: "libssl3", kind });

    expect(r.calls).toHaveLength(hostCalls);
    expect(r.imageCalls).toHaveLength(imageCalls);
  });

  test.each([
    [{}, "name"],
    [{ name: "" }, "name"],
    [{ name: "   " }, "name"],
    [{ name: "x".repeat(201) }, "name"],
    [{ name: "openssl", version: "" }, "version"],
    [{ name: "openssl", limit: 0 }, "limit"],
  ])("rejects %p", async (args, field) => {
    const { res, calls } = await call(args);

    expect(res.isError).toBe(true);
    expect(resultText(res)).toStartWith(`Invalid arguments: ${field}:`);
    expect(calls).toHaveLength(0);
  });

  test('a host that wasn\'t read: named, never "not installed"', async () => {
    const { out, res } = await call({ name: "nginx" }, fakes([], [], { gap: "stale" }));
    const text = resultText(res);

    expect(out).toMatchObject({
      total: 0,
      data_status: [
        { source: "packages:host", gaps: [{ reason: "stale", host: { hostname: "unread-01" } }] },
        { source: "images:docker" },
      ],
    });
    expect(text).toStartWith("Missing or out-of-date data");
    expect(text).toContain("host unread-01: stale");
    expect(text).toContain("which doesn't mean it isn't installed");
    expect(text).not.toContain("is not installed");
  });

  test('images without a known package list: never "not installed"', async () => {
    const { out, res } = await call({ name: "nginx" }, fakes([], [], { unsearched: 3 }));

    expect(out).toMatchObject({ images_without_packages: 3 });
    expect(resultText(res)).toContain("3 image(s) weren't searched");
    expect(resultText(res)).not.toContain("is not installed");
  });

  test("with matches, the gaps come first", async () => {
    const { res } = await call(
      { name: "openssl" },
      fakes([install("web-01")], [], { gap: "failed" }),
    );
    const text = resultText(res);

    expect(text.indexOf("unread-01: failed")).toBeLessThan(text.indexOf("openssl is on"));
  });

  test("kind narrows what the answer depends on", async () => {
    const host = await call({ name: "nginx", kind: "host" }, fakes([], [], { unsearched: 3 }));

    expect(host.asked).toEqual([[["packages:host"], null]]);
    expect(host.out).toMatchObject({ kind: "host", images_without_packages: 0 });
    expect(resultText(host.res)).toContain("nginx is not installed on any host (");
    const image = await call({ name: "nginx", kind: "image" });

    expect(image.asked).toEqual([[["images:docker"], null]]);
    expect(resultText(image.res)).toContain("nginx is not installed in any image on the hosts (");
  });

  test("no findings on a package that isn't assessed: null, never a no", async () => {
    const { out, res } = await call(
      { name: "openssl" },
      fakes([install("old-01", { assessed: false })], [imagePkg({ assessed: false })]),
    );

    expect(out).toMatchObject({
      hosts: 1,
      vulnerable_hosts: 0,
      unassessed_hosts: 1,
      images: 1,
      vulnerable_images: 0,
      unassessed_images: 1,
    });
    expect(out!.matches[0]).toMatchObject({
      vulnerable: null,
      open_findings: null,
      kev_findings: null,
      fixable_findings: null,
    });
    expect(out!.matches[1]).toMatchObject({
      vulnerable: null,
      vulnerabilities: null,
      kev_vulnerabilities: null,
      fixable_vulnerabilities: null,
    });
    const text = resultText(res);

    expect(text).toContain(
      "openssl is on 1 host(s), vulnerable on 0 and not assessed on 1, and in 1 image(s), vulnerable in 0 and not assessed in 1:",
    );
    expect(text.match(/; not assessed, so its vulnerabilities aren't known/g)).toHaveLength(2);
    expect(text).not.toContain("no open findings");
    expect(text).not.toContain("no known vulnerabilities");
  });

  test("findings from before still count when it isn't assessed", async () => {
    const { out } = await call(
      { name: "openssl" },
      fakes([install("old-01", { assessed: false, openFindings: 2 })]),
    );

    expect(out!.matches[0]).toMatchObject({ vulnerable: true, open_findings: 2 });
  });
});
