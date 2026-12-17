/// <reference types="bun" />

import { describe, expect, test } from "bun:test";

import type { ImageScore } from "@/lib/image-score";
import type { ImageListQuery, ImageListRow } from "@/lib/queries-image-list";

import type { GapReason } from "../data-status";
import {
  BASE,
  fakeDataStatus,
  fakeResolveHost,
  HOST,
  resultText,
  testCtx,
  testDeps,
  WORKSPACE,
} from "../test-utils";
import { imagesTool } from "./images";

const ok = (over: Partial<ImageScore> = {}): ImageScore => ({
  listStatus: "ok",
  listReason: null,
  listSource: "attestation",
  distro: "debian",
  release: "bookworm",
  distroName: "Debian GNU/Linux 12 (bookworm)",
  releaseSupported: true,
  releaseEol: null,
  distroVersion: "12",
  scored: true,
  packages: 120,
  notAssessed: 0,
  vulns: 12,
  worst: "critical",
  counts: { critical: 1, high: 4, medium: 7, unknown: 0, low: 0, negligible: 0 },
  kev: 1,
  fixable: 9,
  maxCvss: 9.8,
  ...over,
});

function row(id: string, over: Partial<ImageListRow> = {}): ImageListRow {
  return {
    imageId: `sha256:${id}`,
    platform: { os: "linux", arch: "amd64", variant: "" },
    refs: [`${id}:1`],
    digests: [`${id}@sha256:d1`],
    hasRepoDigest: true,
    created: "2026-10-01T08:00:00.000Z",
    labels: { "org.opencontainers.image.version": "1.2" },
    score: ok(),
    openFindings: 0,
    hosts: [],
    ...over,
  };
}

function fakes(rows: ImageListRow[] = [], { gap }: { gap?: GapReason } = {}) {
  const calls: ImageListQuery[] = [];

  return {
    calls,
    deps: {
      getDataStatus: fakeDataStatus(gap).getDataStatus,
      resolveHost: fakeResolveHost,
      getImageList: async (ws: string, q: ImageListQuery) => {
        expect(ws).toBe(WORKSPACE);
        calls.push(q);

        return { rows: rows.slice(0, q.limit), total: rows.length };
      },
    },
  };
}

type Out = {
  notes: string[];
  images: Record<string, unknown>[];
  total: number;
  next_cursor: string | null;
};

async function call(args: unknown, f = fakes()) {
  const { deps } = testDeps();
  const res = await imagesTool(f.deps).call(args, testCtx, deps);

  return { res, out: res.structuredContent as Out | undefined, calls: f.calls };
}

describe("list_images", () => {
  test("a scored image: counts, base OS, hosts and links", async () => {
    const hosts = [
      { hostId: "h1", hostname: "web-01", label: null, containers: ["api", "worker"] },
      { hostId: "h2", hostname: "web-02", label: "eu", containers: [] },
    ];
    const { out, calls, res } = await call(
      { query: " nginx ", limit: 5 },
      fakes([row("nginx", { openFindings: 4, hosts })]),
    );

    expect(calls).toEqual([{ q: "nginx", hostId: null, limit: 5, offset: 0 }]);
    expect(out!.images[0]).toEqual({
      image: {
        id: "sha256:nginx",
        platform: "linux/amd64",
        refs: ["nginx:1"],
        more_refs: 0,
        dashboard_url: `${BASE}/dashboard/acme/images/-/sha256%3Anginx?platform=linux%2Famd64&tab=vulnerabilities`,
      },
      digests: ["nginx@sha256:d1"],
      created: "2026-10-01T08:00:00.000Z",
      labels: [
        {
          key: {
            untrusted: true,
            source: expect.any(String),
            text: "org.opencontainers.image.version",
            truncated: false,
          },
          value: { untrusted: true, source: expect.any(String), text: "1.2", truncated: false },
        },
      ],
      scan_state: "vulnerable",
      scan_note: null,
      base_os: {
        name: "Debian GNU/Linux 12 (bookworm)",
        distro: "debian",
        release: "bookworm",
        supported: true,
        eol: null,
      },
      vulnerabilities: 12,
      packages_not_matched: 0,
      top_severity: "critical",
      by_severity: { critical: 1, high: 4, medium: 7, unknown: 0, low: 0, negligible: 0 },
      kev: 1,
      fixable: 9,
      open_findings: 4,
      hosts: [
        {
          host: {
            id: "h1",
            hostname: "web-01",
            label: null,
            dashboard_url: `${BASE}/dashboard/acme/hosts/h1`,
          },
          running_containers: ["api", "worker"],
          more_containers: 0,
        },
        {
          host: {
            id: "h2",
            hostname: "web-02",
            label: "eu",
            dashboard_url: `${BASE}/dashboard/acme/hosts/h2`,
          },
          running_containers: [],
          more_containers: 0,
        },
      ],
      more_hosts: 0,
    });
    expect(resultText(res)).toContain(
      "- nginx:1 (linux/amd64) on Debian GNU/Linux 12 (bookworm): 12 vulnerabilities, worst critical, 1 KEV, 9 fixable; 4 open finding(s); on web-01, web-02 (eu), 2 running container(s).",
    );
  });

  test.each([
    [
      ok({ listStatus: "unavailable", listReason: "private or local image, needs the agent" }),
      "needs_agent",
    ],
    [ok({ listStatus: "unavailable", listReason: "no SBOM attestation" }), "unavailable"],
    [ok({ listStatus: "error", listReason: "registry timeout" }), "error"],
    [ok({ listStatus: "none" }), "not_scanned"],
    [ok({ scored: false }), "scoring"],
    [ok({ vulns: 0, worst: null }), "no_known_vulnerabilities"],
    [ok({ vulns: 0, worst: null, releaseSupported: false }), "release_not_assessed"],
    [null, "not_scanned"],
  ])("scan state %#: %p", async (s, state) => {
    const { out } = await call({}, fakes([row("a", { score: s })]));

    expect(out!.images[0].scan_state).toBe(state);
  });

  test("counts only once scored; why there is no list, as untrusted text", async () => {
    const { out, res } = await call(
      {},
      fakes([row("a", { score: ok({ listStatus: "error", listReason: "registry\ntimeout" }) })]),
    );

    expect(out!.images[0]).toMatchObject({
      vulnerabilities: null,
      by_severity: null,
      base_os: null,
      scan_note: { untrusted: true, text: "registry timeout" },
    });
    expect(resultText(res)).toContain("note (untrusted upstream data, ");
  });

  test("an unsupported release says so", async () => {
    const { out } = await call(
      {},
      fakes([
        row("a", { score: ok({ vulns: 0, releaseSupported: false, releaseEol: "2024-06-10" }) }),
      ]),
    );

    expect(out!.images[0].scan_note).toMatchObject({
      text: "Debian GNU/Linux 12 (bookworm): out of support since 2024-06-10",
    });
  });

  test("hosts and containers are capped", async () => {
    const hosts = Array.from({ length: 12 }, (_, i) => ({
      hostId: `h${i}`,
      hostname: `h${i}`,
      label: null,
      containers: Array.from({ length: 11 }, (_, j) => `c${j}`),
    }));
    const { out } = await call({}, fakes([row("a", { hosts })]));
    const it = out!.images[0] as { hosts: { more_containers: number }[]; more_hosts: number };

    expect(it.hosts).toHaveLength(10);
    expect(it.more_hosts).toBe(2);
    expect(it.hosts[0].more_containers).toBe(1);
  });

  test("a cut list, and none", async () => {
    const { out, res } = await call({ limit: 2 }, fakes([row("a"), row("b"), row("c")]));

    expect(out).toMatchObject({ total: 3, next_cursor: expect.any(String) });
    expect(resultText(res)).toContain("More not shown: call again");
    const none = await call({ query: "zzz" });

    expect(resultText(none.res)).toStartWith("No images match");
  });

  test("an image not inspected on its hosts is listed with an unknown platform", async () => {
    const f = fakes([
      row("a", {
        platform: null,
        refs: [],
        digests: ["a@sha256:d1"],
        created: null,
        labels: {},
        score: null,
        hasRepoDigest: true,
      }),
    ]);
    const { out, res } = await call({}, f);

    expect(out!.images[0]).toMatchObject({
      image: { id: "sha256:a", platform: null, refs: [] },
      scan_state: "not_inspected",
      base_os: null,
      vulnerabilities: null,
      created: null,
      labels: [],
    });
    expect(out!.images[0]).toMatchObject({ kev: null, fixable: null, open_findings: null });
    expect(resultText(res)).toContain("(platform not known)");
    expect(resultText(res)).toContain("open findings not known");
    expect(resultText(res)).toContain("created: not known");
    expect(resultText(res)).toContain("labels not known");
    expect(resultText(res)).not.toContain("0 open");
    expect(out).not.toHaveProperty("images_not_inspected");
  });

  test("an unscored image's KEV and fixable counts are unknown, not 0", async () => {
    const { out, res } = await call(
      {},
      fakes([row("u", { score: ok({ scored: false, listStatus: "ok" }), openFindings: 0 })]),
    );

    expect(out!.images[0]).toMatchObject({
      vulnerabilities: null,
      kev: null,
      fixable: null,
      open_findings: null,
    });
    expect(resultText(res)).not.toContain("0 KEV");
    expect(resultText(res)).toContain("open findings not known");
  });

  test("open findings are kept when there are some, and 0 only once scored", async () => {
    const { out } = await call(
      {},
      fakes([
        row("u", { score: ok({ scored: false, listStatus: "ok" }), openFindings: 3 }),
        row("s", { openFindings: 0 }),
      ]),
    );

    expect(out!.images.map((i) => i.open_findings)).toEqual([3, 0]);
  });

  test("digests, creation time and labels are in the text, labels as key and value", async () => {
    const { out, res } = await call({}, fakes([row("nginx")]));

    expect(out!.images[0]).toMatchObject({
      labels: [
        {
          key: { untrusted: true, text: "org.opencontainers.image.version" },
          value: { untrusted: true, text: "1.2" },
        },
      ],
    });
    const text = resultText(res);

    expect(text).toContain("digests: nginx@sha256:d1");
    expect(text).toContain("created: 2026-10-01T08:00:00.000Z");
    expect(text).toContain('labels: "org.opencontainers.image.version"="1.2"');
  });

  test("a host filter is passed to the query, archived or not", async () => {
    const f = fakes([row("a")]);

    await call({ host: "web-01" }, f);

    expect(f.calls[0].hostId).toBe(HOST.id);
  });

  test("hosts whose images weren't read come first", async () => {
    const { res } = await call({}, fakes([], { gap: "not_enabled" }));

    expect(resultText(res)).toStartWith("Missing or out-of-date data");
    expect(resultText(res)).toContain("host unread-01: not_enabled");
  });

  test("vulnerabilities that aren't known are null with a note, and unmatched packages are counted", async () => {
    const { out } = await call(
      {},
      fakes([
        row("a", { score: null }),
        row("b", { score: ok({ releaseSupported: false, vulns: 0 }) }),
        row("c", { score: ok({ notAssessed: 4 }) }),
        row("d", { score: ok({ vulns: 0 }) }),
      ]),
    );

    expect(out!.images.map((i) => i.vulnerabilities === null)).toEqual([true, true, false, false]);
    expect(out!.images[1]).toMatchObject({
      scan_state: "release_not_assessed",
      top_severity: null,
      by_severity: null,
      kev: null,
      fixable: null,
      open_findings: null,
    });
    expect(out!.images[2]).toMatchObject({ packages_not_matched: 4 });
    expect(out!.images[3]).toMatchObject({ kev: 1, open_findings: 0 });
    expect(out!.notes).toEqual([
      expect.stringMatching(/^The vulnerabilities of 2 images on this page aren't known/),
      expect.stringMatching(/^1 image on this page can have more vulnerabilities/),
    ]);
    expect((await call({}, fakes([row("d")]))).out!.notes).toEqual([]);
  });
});
