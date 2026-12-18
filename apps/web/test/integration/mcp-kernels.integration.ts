// "Only a reboot is missing" against a real database: which installed kernel
// get_vulnerability and list_top_vulnerabilities name, per vulnerability and
// host, and when they name none.
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, expect, test } from "bun:test";

import type { ToolContext } from "@/lib/mcp/tool";

import { cleanup, createWorkspace, testPool } from "./harness";

// After the harness has pointed the app's pool at the test database.
const { MCP_TOOLS } = await import("@/lib/mcp/registry");
const { resultText, testDeps, testViewer } = await import("@/lib/mcp/test-utils");
const { getFixedInstalledKernels, getUnmatchedKernels } = await import("@/lib/queries-vulns");

const tag = randomUUID().slice(0, 8);
const n = parseInt(tag.slice(0, 5), 16);
// In every kernel up to 48, and in every kernel up to 45.
const BOTH = `CVE-2026-${n}1`;
const OLD_ONLY = `CVE-2026-${n}2`;
// Unique per run, because software_versions is shared by every workspace.
const rel = (build: number) => `6.8.0-${build}-${tag}`;

let ws: string;
let other: string;
let ctx: ToolContext;
const hosts: Record<string, string> = {};
const software: Record<string, string> = {};

const one = async (sql: string, ...args: unknown[]): Promise<string> =>
  (await testPool.query<{ id: string }>(sql, args)).rows[0].id;

// One package of a kernel release. Kernels without `cves` are matched and
// clean. Only the matcher sets match_source and kernel_release.
async function kernel(
  key: string,
  build: number,
  opts: { cves?: string[]; matched?: boolean; modules?: boolean; name?: string } = {},
) {
  const { cves = [], matched = true, modules = false } = opts;

  software[key] = await one(
    `INSERT INTO software_versions (ecosystem, distro, release, name, version, arch, source_name,
                                    matcher_version, match_source, kernel_release)
     VALUES ('deb', 'ubuntu', 'noble', $1, $2, 'amd64', 'linux', $3, $4, $5) RETURNING id`,
    opts.name ?? `linux-${modules ? "modules" : "image"}-${rel(build)}-${key}`,
    `6.8.0-${build}.1`,
    matched ? 1 : null,
    matched ? "linux" : null,
    matched ? rel(build) : null,
  );

  for (const cve of cves) {
    await testPool.query(
      `INSERT INTO software_vulnerabilities (software_id, vuln_key, advisory_ids, matcher_version)
       VALUES ($1, $2, ARRAY[$2], 1)`,
      [software[key], cve],
    );
  }
}

// A host with these kernels, and open findings on the one at build 45.
async function host(
  name: string,
  kernels: string[],
  opts: { running?: number | null; ws?: string; archived?: boolean; status?: string } = {},
) {
  const { running = 45, archived = false, status = "open" } = opts;
  const id = await one(
    `INSERT INTO hosts (workspace_id, hostname, last_seen_at, archived_at)
     VALUES ($1, $2, now(), CASE WHEN $3 THEN now() END) RETURNING id`,
    opts.ws ?? ws,
    name,
    archived,
  );

  hosts[name] = id;
  await testPool.query(
    `INSERT INTO snapshots (host_id, schema_version, collected_at, os_id, os_version_id, os_codename,
                            kernel_release)
     VALUES ($1, 1, now(), 'ubuntu', '24.04', 'noble', $2)`,
    [id, running === null ? null : rel(running)],
  );

  for (const k of kernels) {
    await testPool.query(
      `INSERT INTO host_software (host_id, software_id, first_seen_at) VALUES ($1, $2, now())`,
      [id, software[k]],
    );
  }

  for (const cve of [BOTH, OLD_ONLY]) {
    await testPool.query(
      `INSERT INTO findings (host_id, kind, dedup_key, vuln_key, source_package, packages,
                             installed_version, severity, severity_rank, severity_key, status,
                             kernel_release, running_kernel_unknown)
       VALUES ($1, 'vulnerable_package', $2, $2, 'linux', ARRAY['linux-image'], '6.8.0-45.1',
               'critical', 5, 500, $3, $4, $5)`,
      [id, cve, status, rel(45), running === null],
    );
  }
}

beforeAll(async () => {
  const a = await createWorkspace("mcp-kernels");
  const b = await createWorkspace("mcp-kernels-other");

  ws = a.id;
  other = b.id;
  ctx = {
    viewer: { ...testViewer, workspaceId: a.id, slug: a.slug },
    dashboardUrl: (p = "") => `https://l.test/dashboard/${a.slug}${p}`,
  };

  await kernel("k40", 40);
  await kernel("k45", 45, { cves: [BOTH, OLD_ONLY] });
  await kernel("k48", 48, { cves: [BOTH] });
  await kernel("k51", 51);
  await kernel("k51mod", 51, { matched: false, modules: true, name: `linux-modules-${rel(51)}` });
  await kernel("k55raw", 55, { matched: false });
  await kernel("k40raw", 40, { matched: false });
  await kernel("k55dbg", 55, { matched: false, name: `linux-image-${rel(55)}-dbg` });
  await kernel("pve", 1, { matched: false, name: `proxmox-kernel-6.14.8-1-${tag}-pve-signed` });
  await kernel("k60", 60, { cves: [BOTH] });
  await kernel("k55mod", 55, { modules: true });

  await host("one-newer", ["k45", "k48"]);
  await host("two-newer", ["k45", "k48", "k51"]);
  await host("only-older", ["k40", "k45"]);
  await host("partial-release", ["k45", "k51", "k51mod"]);
  await host("not-matched", ["k45", "k55raw"]);
  // A reboot boots 55 or 60, not the fixed 51.
  await host("newest-not-matched", ["k45", "k51", "k55raw"]);
  await host("newest-is-proxmox", ["k45", "k51", "pve"]);
  // These don't boot instead of 51, so they don't hide it.
  await host("others-not-matched", ["k45", "k51", "k40raw", "k55dbg"]);
  await host("newest-affected", ["k45", "k51", "k60"]);
  await host("modules-only", ["k45", "k55mod"]);
  await host("running-unknown", ["k45", "k51"], { running: null });
  // Rebooted already: its findings still name the old kernel.
  await host("rebooted", ["k45", "k48", "k51"], { running: 48 });
  await host("resolved", ["k45", "k51"], { status: "resolved" });
  await host("archived", ["k45", "k51"], { archived: true });
  await host("foreign", ["k45", "k51"], { ws: other });
}, 30_000);

afterAll(async () => {
  await cleanup();
  await testPool.query("DELETE FROM software_versions WHERE id = ANY($1::bigint[])", [
    Object.values(software),
  ]);
});

const named = (m: Map<string, Map<string, string | null>>, cve: string) =>
  Object.fromEntries(
    [...(m.get(cve) ?? [])].map(([id, release]) => [
      Object.keys(hosts).find((h) => hosts[h] === id),
      release,
    ]),
  );

test("names the kernel a reboot brings if it's without the vulnerability, per host", async () => {
  const m = await getFixedInstalledKernels(ws, [BOTH, OLD_ONLY], null);

  // Null: a reboot brings a kernel that the matcher hasn't been over.
  const unknown = {
    "not-matched": null,
    "partial-release": null,
    "newest-not-matched": null,
    "newest-is-proxmox": null,
  };

  expect(named(m, BOTH)).toEqual({
    ...unknown,
    "two-newer": rel(51),
    "others-not-matched": rel(51),
  });
  expect(named(m, OLD_ONLY)).toEqual({
    ...unknown,
    "one-newer": rel(48),
    "two-newer": rel(51),
    "others-not-matched": rel(51),
    "newest-affected": rel(60),
  });
});

test("one host, and never another organization's", async () => {
  const of = async (w: string, name: string) =>
    named(await getFixedInstalledKernels(w, [BOTH], hosts[name]), BOTH);

  expect(await of(ws, "two-newer")).toEqual({ "two-newer": rel(51) });
  expect(await of(ws, "one-newer")).toEqual({});
  // Archived hosts count only when they are named.
  expect(await of(ws, "archived")).toEqual({ archived: rel(51) });
  expect(await of(ws, "foreign")).toEqual({});
  expect(await of(other, "foreign")).toEqual({ foreign: rel(51) });
  expect((await getFixedInstalledKernels(ws, [BOTH], "not-a-uuid")).size).toBe(0);
});

type Detail = {
  notes: string[];
  affected_hosts: {
    items: {
      hostname: string;
      fixed_kernel_installed: string | null;
      newer_kernel_not_assessed: boolean;
      running_kernel_known: boolean;
    }[];
  };
};
type Top = {
  items: { id: string; fix: { reboot_only_hosts: number; reboot_unknown_hosts: number } }[];
};

async function call<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const res = await MCP_TOOLS.find((t) => t.name === name)!.call(args, ctx, testDeps().deps);

  if (res.isError) throw new Error(resultText(res));

  return res.structuredContent as T;
}

test("get_vulnerability says where only a reboot is missing", async () => {
  const out = await call<Detail>("get_vulnerability", { id: OLD_ONLY });
  const fixed = out.affected_hosts.items.filter((h) => h.fixed_kernel_installed);

  expect(Object.fromEntries(fixed.map((h) => [h.hostname, h.fixed_kernel_installed]))).toEqual({
    "one-newer": rel(48),
    "two-newer": rel(51),
    "others-not-matched": rel(51),
    "newest-affected": rel(60),
  });
  expect(
    out.affected_hosts.items
      .filter((h) => h.newer_kernel_not_assessed)
      .map((h) => h.hostname)
      .toSorted(),
  ).toEqual(["newest-is-proxmox", "newest-not-matched", "not-matched", "partial-release"]);
  expect(out.notes.join("\n")).toContain(
    "4 hosts have a newer kernel installed that isn't assessed",
  );
  expect(
    out.affected_hosts.items.filter((h) => !h.running_kernel_known).map((h) => h.hostname),
  ).toEqual(["running-unknown"]);
  expect(out.notes.join("\n")).toContain("4 hosts have a newer kernel without it installed");
  expect(out.notes.join("\n")).toContain("1 host has an unknown running kernel");
  // Names that hosts send stay out of the notes.
  expect(out.notes.join("\n")).not.toContain(tag);
});

test("list_top_vulnerabilities counts those hosts, for all hosts and for one", async () => {
  const of = async (args: Record<string, unknown>) =>
    Object.fromEntries(
      (await call<Top>("list_top_vulnerabilities", args)).items.map((v) => [
        v.id,
        [v.fix.reboot_only_hosts, v.fix.reboot_unknown_hosts],
      ]),
    );

  expect(await of({})).toEqual({ [BOTH]: [2, 4], [OLD_ONLY]: [4, 4] });
  expect(await of({ host: "one-newer" })).toEqual({
    [BOTH]: [0, 0],
    [OLD_ONLY]: [1, 0],
  });
  expect(await of({ host: "newest-not-matched" })).toEqual({ [BOTH]: [0, 1], [OLD_ONLY]: [0, 1] });
});

test("get_host names the newest installed kernel, also when it isn't matched", async () => {
  type Host = {
    kernel: {
      newer_installed: string | null;
      installed: { release: string; vulnerabilities: number | null }[];
    };
  };
  const { kernel: raw } = await call<Host>("get_host", { host: "newest-not-matched" });

  expect(raw.newer_installed).toStartWith(rel(55));
  expect(raw.installed.find((k) => k.release === raw.newer_installed)?.vulnerabilities).toBeNull();

  const { kernel: rest } = await call<Host>("get_host", { host: "others-not-matched" });

  expect(rest.newer_installed).toBe(rel(51));
  expect(await getUnmatchedKernels(other, hosts["newest-not-matched"])).toEqual([]);
});
