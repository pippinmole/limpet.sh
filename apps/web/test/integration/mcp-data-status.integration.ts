// data_status against a real database: what the agents' snapshots and the
// stored fact rows say about each host, and what the tools make of it.
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, expect, test } from "bun:test";

import type { DataSource } from "@/lib/mcp/data-status";
import type { ToolContext } from "@/lib/mcp/tool";

import { cleanup, createWorkspace, testPool } from "./harness";

// After the harness has pointed the app's pool at the test database.
const { getDataStatus } = await import("@/lib/mcp/data-status");
const { MCP_TOOLS } = await import("@/lib/mcp/registry");
const { countUnassessedImages } = await import("@/lib/queries-image-list");
const { resolveHost } = await import("@/lib/mcp/resolve");
const { resultText, testDeps, testViewer } = await import("@/lib/mcp/test-utils");

type Collectors = Record<string, { status: string; reason?: string; error?: string }>;

const ok = { status: "ok" };
const skipped = (reason: string) => ({ status: "skipped", reason });
const NO_SOCKET = skipped("docker socket not mounted");

const tag = randomUUID().slice(0, 8);
const cluster = "cluster-" + tag;
const inspected = "sha256:" + randomUUID().replaceAll("-", "");
const uninspected = "sha256:" + randomUUID().replaceAll("-", "");

let ctx: ToolContext;
let workspaceId: string;

const ids: Record<string, string> = {};

const one = async (sql: string, ...args: unknown[]): Promise<string> =>
  (await testPool.query<{ id: string }>(sql, args)).rows[0].id;

async function host(hostname: string, ws = workspaceId): Promise<string> {
  const id = await one(
    `INSERT INTO hosts (workspace_id, hostname, last_seen_at) VALUES ($1, $2, now()) RETURNING id`,
    ws,
    hostname,
  );

  ids[hostname] = id;

  return id;
}

// An agent on the host, with one snapshot taken minutesAgo. Returns the
// snapshot.
async function agent(
  hostId: string,
  collectors: Collectors | null,
  { mode = "local", minutesAgo = 1, interval = 900, revoked = false, codename = "noble" } = {},
): Promise<string> {
  const id = await one(
    `INSERT INTO agents (workspace_id, name, push_interval_seconds, last_seen_at, revoked_at)
     SELECT workspace_id, 'a', $2, now(), CASE WHEN $3 THEN now() END FROM hosts WHERE id = $1
     RETURNING id`,
    hostId,
    interval,
    revoked,
  );

  await testPool.query(
    `INSERT INTO agent_hosts (agent_id, host_id, mode, target_ref, address, port, username)
     VALUES ($1, $2, $3, $3, CASE WHEN $3 <> 'local' THEN '192.0.2.1' END,
             CASE WHEN $3 <> 'local' THEN 22 END, CASE WHEN $3 <> 'local' THEN 'limpet' END)`,
    [id, hostId, mode],
  );

  return one(
    `INSERT INTO snapshots (host_id, agent_id, schema_version, collected_at, os_id, os_version_id,
                            os_codename, collector_status)
     VALUES ($1, $2, 1, now() - make_interval(mins => $3), 'ubuntu', '24.04', $5, $4) RETURNING id`,
    hostId,
    id,
    minutesAgo,
    collectors && JSON.stringify(collectors),
    codename,
  );
}

async function packages(hostId: string, snapshot: string | null, minutesAgo = 1) {
  await testPool.query(
    `INSERT INTO host_inventory_state (host_id, ecosystem, confirmed_at, confirmed_snapshot_id, changed_at)
     VALUES ($1, 'deb', now() - make_interval(mins => $3), $2, now())`,
    [hostId, snapshot, minutesAgo],
  );
}

async function fact(hostId: string, kind: string, snapshot: string, hash: string | null = "h") {
  await testPool.query(
    `INSERT INTO host_fact_state (host_id, kind, set_hash, confirmed_at, confirmed_snapshot_id, changed_at)
     VALUES ($1, $2, $3, now(), $4, now())`,
    [hostId, kind, hash, snapshot],
  );
}

beforeAll(async () => {
  const ws = await createWorkspace();

  workspaceId = ws.id;
  ctx = {
    viewer: { ...testViewer, workspaceId, slug: ws.slug },
    dashboardUrl: (p) => `https://limpet.example.com/dashboard/${ws.slug}${p}`,
  };

  // Everything read, by a local agent next to a remote one.
  const good = await host("good");
  const snap = await agent(good, {
    deb_packages: ok,
    tcp_listeners: ok,
    docker_images: ok,
    docker_containers: ok,
    reboot_required: ok,
    swarm_services: ok,
  });

  await agent(good, { docker_images: skipped("remote host") }, { mode: "ssh", minutesAgo: 2 });
  await packages(good, snap);
  await fact(good, "listeners:tcp", snap);
  await fact(good, "images:docker", snap);
  await fact(good, "containers:docker", snap);

  // Confirmed 20 minutes ago: fine at a push every 15 minutes, stale at one
  // every 5.
  const slow = await host("slow");

  await packages(slow, await agent(slow, { deb_packages: ok }, { minutesAgo: 20 }), 20);
  const stale = await host("stale");

  await packages(
    stale,
    await agent(stale, { deb_packages: ok }, { minutesAgo: 20, interval: 300 }),
    20,
  );

  // The list was cut at the size cap; Docker not set up.
  const cut = await host("cut");

  await fact(
    cut,
    "listeners:tcp",
    await agent(cut, {
      tcp_listeners: ok,
      docker_images: NO_SOCKET,
      swarm_services: skipped("not a swarm manager"),
    }),
    null,
  );

  // The revoked agent's newer words don't count while another is active.
  const replaced = await host("replaced");

  await agent(
    replaced,
    { deb_packages: { status: "error", error: "dpkg broke" } },
    { minutesAgo: 5 },
  );
  await agent(replaced, { deb_packages: skipped("not applicable to x") }, { revoked: true });

  await host("bare");

  // Known only when asked for by name.
  await host("gone");
  await testPool.query(`UPDATE hosts SET archived_at = now() WHERE id = $1`, [ids.gone]);
  const twin = await one(
    `INSERT INTO hosts (workspace_id, hostname, archived_at) VALUES ($1, 'good', now()) RETURNING id`,
    workspaceId,
  );

  ids.archivedTwin = twin;
  await host("merged");
  await testPool.query(`UPDATE hosts SET archived_at = now(), merged_into = $2 WHERE id = $1`, [
    ids.merged,
    good,
  ]);

  await host("elsewhere", (await createWorkspace()).id);

  await testPool.query(
    `INSERT INTO swarm_clusters (workspace_id, cluster_id, set_hash, confirmed_at,
                                 confirmed_snapshot_id, changed_at, first_seen_at, last_manager_host_id)
     VALUES ($1, $2, 'h', now(), $3, now(), now(), $4)`,
    [workspaceId, cluster, snap, good],
  );
  await testPool.query(
    `INSERT INTO host_docker (host_id, swarm_state, swarm_cluster_id, swarm_role)
     VALUES ($1, 'active', $2, 'manager')`,
    [good, cluster],
  );

  await testPool.query(
    `INSERT INTO container_images (image_id, os, arch, variant) VALUES ($1, 'linux', 'amd64', '')`,
    [inspected],
  );
  await testPool.query(
    `INSERT INTO host_images (host_id, image_id, os, arch, variant, repo_tags, row_key, row_hash,
                              detail_hash, live_hash, first_seen_at)
     VALUES ($1, $2, 'linux', 'amd64', '', ARRAY['acme/seen:1'], 'a', 'a', 'a', 'a', now()),
            ($1, $3, NULL, NULL, NULL, ARRAY['acme/unseen:1'], 'b', 'b', 'b', 'b', now())`,
    [good, inspected, uninspected],
  );
});

afterAll(async () => {
  await cleanup();
  await testPool.query(`DELETE FROM software_versions WHERE name = $1`, ["pkg-" + tag]);
  await testPool.query(`DELETE FROM container_images WHERE image_id = $1`, [inspected]);
  await testPool.end();
});

// "host: reason" per gap, with the counts.
async function status(source: DataSource, hostIds?: string[]) {
  const [s] = await getDataStatus(ctx, [source], hostIds);

  return {
    current: s.current,
    not_applicable: s.not_applicable,
    gaps: s.gaps.map((g) => `${g.host?.hostname ?? g.swarm_cluster_id}: ${g.reason}`),
  };
}

test("packages: freshness follows each agent's push interval", async () => {
  expect(await status("packages:host")).toEqual({
    current: 2,
    not_applicable: 0,
    gaps: ["bare: not_reported", "cut: not_reported", "replaced: failed", "stale: stale"],
  });
});

test("a stale gap has when it was last confirmed; a failure its error", async () => {
  const [s] = await getDataStatus(ctx, ["packages:host"], [ids.stale, ids.replaced]);
  const [failed, stale] = s.gaps;

  expect(failed).toMatchObject({ last_confirmed_at: null, detail: { text: "dpkg broke" } });
  const age = Date.now() - Date.parse(stale.last_confirmed_at!);

  expect(Math.round(age / 60_000)).toBe(20);
});

test("each kind of data has its own gaps", async () => {
  expect(await status("listeners:tcp")).toMatchObject({
    current: 1,
    gaps: expect.arrayContaining(["cut: incomplete"]),
  });
  expect(await status("images:docker")).toMatchObject({
    current: 1,
    gaps: expect.arrayContaining(["cut: not_enabled"]),
  });
  expect(await status("reboot:host", [ids.good])).toEqual({
    current: 1,
    not_applicable: 0,
    gaps: [],
  });
});

test("a Swarm with a current manager has no gap, nor its worker", async () => {
  expect(await status("services:swarm", [ids.good, ids.cut])).toEqual({
    current: 1,
    not_applicable: 0,
    gaps: [],
  });
});

async function container(
  hostId: string,
  imageId: string,
  swarmService: string | null = null,
  minutesAgo = 0,
) {
  const id = randomUUID();

  await testPool.query(
    `INSERT INTO host_containers (host_id, container_id, name, image_id, state, swarm_service_id,
                                  row_key, row_hash, detail_hash, live_hash, first_seen_at)
     VALUES ($1, $2, 'c', $3, 'running', $4, $2, 'a', 'a', 'a',
             now() - make_interval(mins => $5))`,
    [hostId, id, imageId, swarmService, minutesAgo],
  );

  return () => testPool.query(`DELETE FROM host_containers WHERE container_id = $1`, [id]);
}

test("a worker in a Swarm nobody reports is a gap, next to a known Swarm", async () => {
  const remove = await container(ids.cut, inspected, "service-" + tag, 60);

  try {
    const gap = { gaps: ["null: not_reported"], not_applicable: 0 };

    expect(await status("services:swarm", [ids.good, ids.cut])).toEqual({ current: 1, ...gap });
    expect(await status("services:swarm", [ids.cut])).toEqual({ current: 0, ...gap });
  } finally {
    await remove();
  }
});

test("a service deployed since the manager's last list isn't an unknown Swarm", async () => {
  await testPool.query(
    `UPDATE swarm_clusters SET confirmed_at = now() - interval '5 minutes' WHERE cluster_id = $1`,
    [cluster],
  );
  const remove = await container(ids.cut, inspected, "service-" + tag);

  try {
    expect(await status("services:swarm", [ids.good, ids.cut])).toEqual({
      current: 1,
      not_applicable: 0,
      gaps: [],
    });
  } finally {
    await remove();
    await testPool.query(`UPDATE swarm_clusters SET confirmed_at = now() WHERE cluster_id = $1`, [
      cluster,
    ]);
  }
});

test("a pending reboot is judged on the newest snapshot, the one the tools read", async () => {
  const { rows } = await testPool.query<{ id: string }>(
    `INSERT INTO snapshots (host_id, agent_id, schema_version, collected_at, os_id, os_version_id,
                            os_codename, collector_status)
     SELECT host_id, agent_id, 1, now(), 'ubuntu', '24.04', 'noble', $2 FROM agent_hosts WHERE host_id = $1 AND mode = 'ssh'
     RETURNING id`,
    [ids.good, JSON.stringify({ reboot_required: skipped("remote host") })],
  );

  try {
    expect(await status("reboot:host", [ids.good])).toEqual({
      current: 0,
      not_applicable: 0,
      gaps: ["good: remote_host"],
    });
    // Stored facts aren't tied to one snapshot: the local agent's counts.
    expect(await status("packages:host", [ids.good])).toMatchObject({ current: 1, gaps: [] });

    const { out } = await call("list_hosts", { query: "good" });

    expect(out.hosts).toMatchObject([
      { reboot_pending: null, missing_data: [{ source: "reboot:host", reason: "remote_host" }] },
    ]);
  } finally {
    await testPool.query(`DELETE FROM snapshots WHERE id = $1`, [rows[0].id]);
  }
});

test("a Swarm whose manager never listed its services is a gap", async () => {
  await testPool.query(
    `UPDATE swarm_clusters SET confirmed_at = '-infinity', set_hash = NULL WHERE cluster_id = $1`,
    [cluster],
  );

  try {
    expect(await status("services:swarm", [ids.good])).toMatchObject({
      current: 0,
      gaps: [`${cluster}: not_reported`],
    });
    const [s] = await getDataStatus(ctx, ["services:swarm"]);

    expect(s.gaps[0].last_confirmed_at).toBeNull();
  } finally {
    await testPool.query(
      `UPDATE swarm_clusters SET confirmed_at = now(), set_hash = 'h' WHERE cluster_id = $1`,
      [cluster],
    );
  }
});

test("archived hosts count only when asked for; other workspaces' never", async () => {
  expect(await status("packages:host", [ids.gone, ids.elsewhere])).toEqual({
    current: 0,
    not_applicable: 0,
    gaps: ["gone: not_reported"],
  });
});

test("a host is found by name: an active one first, a merged one never", async () => {
  expect((await resolveHost(workspaceId, "good")).id).toBe(ids.good);
  expect((await resolveHost(workspaceId, ids.archivedTwin)).id).toBe(ids.archivedTwin);
  expect((await resolveHost(workspaceId, "gone")).id).toBe(ids.gone);
  await expect(resolveHost(workspaceId, "merged")).rejects.toThrow("No host");
  await expect(resolveHost(workspaceId, ids.merged)).rejects.toThrow("No host");
  await expect(resolveHost(workspaceId, ids.elsewhere)).rejects.toThrow("No host");
});

async function call(name: string, args: Record<string, unknown>) {
  const tool = MCP_TOOLS.find((t) => t.name === name)!;
  const res = await tool.call(args, ctx, testDeps().deps);

  expect(res.isError, resultText(res)).not.toBe(true);

  return { out: res.structuredContent as Record<string, unknown>, text: resultText(res) };
}

test("find_package names the hosts that weren't read", async () => {
  const { out, text } = await call("find_package", { name: "nothing-" + tag });

  expect(out).toMatchObject({ total: 0, images_without_packages: 2 });
  expect(text).toContain("host bare: not_reported");
  expect(text).not.toContain("is not installed");
});

test("list_images lists the images nobody inspected, with an unknown platform", async () => {
  const { out } = await call("list_images", {});

  expect(out).toMatchObject({ total: 2 });
  expect(out.images).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        image: expect.objectContaining({ platform: null }),
        scan_state: "not_inspected",
      }),
    ]),
  );
  expect((await call("list_images", { query: "unseen" })).out).toMatchObject({
    total: 1,
    images: [{ image: { platform: null }, scan_state: "not_inspected" }],
  });
  expect((await call("list_images", { query: "acme/seen" })).out).toMatchObject({
    total: 1,
    images: [{ image: { platform: "linux/amd64" }, scan_state: expect.any(String) }],
  });
});

test.each(["get_host", "get_host_remediation"])("%s answers for an archived host", async (name) => {
  const { out } = await call(name, { host: "gone" });

  expect(out).toMatchObject({ host: { id: ids.gone } });
});

test("list_hosts has null, not 0 or false, for an unread host", async () => {
  const { out } = await call("list_hosts", { query: "bare" });

  expect(out.hosts).toMatchObject([
    {
      reboot_pending: null,
      open_vulnerabilities: null,
      missing_data: [
        { source: "packages:host", reason: "not_reported" },
        { source: "reboot:host", reason: "not_reported" },
      ],
    },
  ]);
});

test("a host on a release without advisories is never clean", async () => {
  const old = await host("old");
  const name = "pkg-old-" + tag;
  const software = await one(
    `INSERT INTO software_versions (ecosystem, distro, release, name, version, arch)
     VALUES ('deb', 'ubuntu', 'focal', $1, '1.0', 'amd64') RETURNING id`,
    name,
  );

  try {
    const snap = await agent(old, { deb_packages: ok, reboot_required: ok }, { codename: "focal" });

    await packages(old, snap);
    await testPool.query(
      `INSERT INTO host_software (host_id, software_id, first_seen_at) VALUES ($1, $2, now())`,
      [old, software],
    );

    expect(await status("packages:host", [old])).toMatchObject({ current: 1, gaps: [] });
    expect(await status("advisories:host", [old, ids.good, ids.bare])).toEqual({
      current: 1,
      not_applicable: 1,
      gaps: ["old: no_advisories"],
    });
    expect((await call("list_hosts", { query: "old" })).out.hosts).toMatchObject([
      {
        state: "unknown",
        open_vulnerabilities: null,
        kev_findings: null,
        missing_data: [{ source: "advisories:host", reason: "no_advisories" }],
      },
    ]);
    expect((await call("get_host", { host: "old" })).out).toMatchObject({
      host_findings: { open: null },
    });

    for (const args of [{ package: name }, { vulnerability: "CVE-2024-3094" }])
      expect((await call("get_finding_status", { host: "old", ...args })).out).toMatchObject({
        status: "not_assessed",
      });

    // Read, and not there.
    expect(
      (await call("get_finding_status", { host: "old", package: "nothing-" + tag })).out,
    ).toMatchObject({ status: "no_findings" });
  } finally {
    await testPool.query(`DELETE FROM hosts WHERE id = $1`, [old]);
    await testPool.query(`DELETE FROM software_versions WHERE id = $1`, [software]);
  }
});

test("get_workspace_summary and list_hosts agree on every host's state", async () => {
  const { out, text } = await call("get_workspace_summary", {});
  const listed = (await call("list_hosts", {})).out.hosts as { id: string; state: string }[];
  const summary = out.hosts as {
    total: number;
    by_state: Record<string, number>;
    needing_attention: { id: string; state: string; kev_findings: number | null }[];
  };

  for (const [state, n] of Object.entries(summary.by_state))
    expect([state, n]).toEqual([state, listed.filter((h) => h.state === state).length]);

  expect(summary.by_state.unknown).toBeGreaterThan(0);
  expect(summary.needing_attention).toContainEqual(
    expect.objectContaining({ id: ids.bare, kev_findings: null }),
  );
  expect(text).toContain(`unknown ${summary.by_state.unknown}, ok ${summary.by_state.ok}`);
});

test("the same tag on another host is an image that wasn't inspected: both tools say so", async () => {
  const sbom = await one(
    `INSERT INTO image_sbom_state (image_id, os, arch, variant, status, source, generated_at,
                                   distro, release, updated_at)
     VALUES ($1, 'linux', 'amd64', '', 'ok', 'attestation', now(), 'debian', 'bookworm',
             now() - interval '1 minute')
     RETURNING id`,
    inspected,
  );
  const software = await one(
    `INSERT INTO software_versions (ecosystem, distro, release, name, version, arch)
     VALUES ('maven', '', '', $1, '1.0', '') RETURNING id`,
    "pkg-" + tag,
  );

  await testPool.query(`INSERT INTO image_software (sbom_id, software_id) VALUES ($1, $2)`, [
    sbom,
    software,
  ]);
  await testPool.query(
    `INSERT INTO image_sbom_scores (sbom_id, package_count, not_assessed_count, vuln_count,
                                    matcher_version)
     VALUES ($1, 1, 1, 0, 1)`,
    [sbom],
  );
  await testPool.query(
    `INSERT INTO host_images (host_id, image_id, repo_tags, row_key, row_hash, detail_hash,
                              live_hash, first_seen_at)
     VALUES ($1, $2, ARRAY['acme/seen:1'], 'b', 'b', 'b', 'b', now())`,
    [ids.cut, uninspected],
  );

  try {
    const image = "acme/seen:1";
    const on = { image_not_inspected_on: { hosts: [{ id: ids.cut }], more_hosts: 0 } };
    const vulns = await call("get_image_vulnerabilities", { image });

    expect(vulns.out).toMatchObject(on);
    expect(vulns.text).toStartWith("The same reference is a different, not inspected image on cut");

    // A Maven package, on a release that has advisories.
    const found = await call("get_finding_status", { image, package: "pkg-" + tag });

    expect(found.out).toMatchObject({ ...on, status: "not_assessed" });
    expect((await call("get_finding_status", { image, package: "no-" + tag })).out).toMatchObject({
      status: "no_findings",
    });
    expect(
      (await call("get_finding_status", { image, vulnerability: "CVE-2024-3094" })).out,
    ).toMatchObject({ status: "not_assessed", latest_scan: { packages_not_assessed: 1 } });
    // By id there is only one image.
    expect((await call("get_image_vulnerabilities", { image: inspected })).out).toMatchObject({
      image_not_inspected_on: null,
    });
  } finally {
    await testPool.query(`DELETE FROM host_images WHERE host_id = $1`, [ids.cut]);
    await testPool.query(`DELETE FROM image_sbom_state WHERE image_id = $1`, [inspected]);
    await testPool.query(`DELETE FROM software_versions WHERE id = $1`, [software]);
  }
});

test.each(["get_image_vulnerabilities", "get_finding_status"])(
  "%s: an image that wasn't inspected, or that no read host has",
  async (name) => {
    const tool = MCP_TOOLS.find((t) => t.name === name)!;

    const ask = async (image: string) => {
      const args =
        name === "get_finding_status" ? { image, vulnerability: "CVE-2024-3094" } : { image };
      const res = await tool.call(args, ctx, testDeps().deps);

      expect(res.isError).toBe(true);

      return resultText(res);
    };

    expect(await ask("acme/unseen:1")).toContain("is on good, but hasn't been inspected there");
    const missing = await ask("acme/nowhere:1");

    expect(missing).toContain("No image");
    expect(missing).toContain("bare");
    expect(missing).not.toContain("elsewhere");
  },
);

test("images without known vulnerabilities are counted until they're assessed", async () => {
  const removes = [
    await container(ids.good, inspected),
    await container(ids.good, inspected),
    await container(ids.good, uninspected),
  ];
  const name = "pkg-" + tag;
  const counts = async () => [
    await countUnassessedImages(workspaceId, null),
    await countUnassessedImages(workspaceId, ids.good),
    await countUnassessedImages(workspaceId, ids.cut),
  ];
  const found = async () =>
    (await call("find_package", { name })).out.matches as Record<string, unknown>[];

  try {
    // One without a list, one not inspected.
    expect(await counts()).toEqual([2, 2, 0]);

    for (const [tool, args] of [
      ["list_top_vulnerabilities", {}],
      ["list_top_vulnerabilities", { host: "good" }],
      ["get_host", { host: "good" }],
      ["list_attention_items", {}],
      ["get_workspace_summary", {}],
    ] as const) {
      const { out, text } = await call(tool, args);

      expect(out).toMatchObject({ images_not_assessed: 2 });
      expect(text).toMatch(/2 images aren't assessed|2 not assessed/);
    }

    const sbom = await one(
      `INSERT INTO image_sbom_state (image_id, os, arch, variant, status, source, generated_at,
                                     distro, release, updated_at)
       VALUES ($1, 'linux', 'amd64', '', 'ok', 'attestation', now(), 'debian', 'bookworm',
               now() - interval '1 minute')
       RETURNING id`,
      inspected,
    );
    const software = await one(
      `INSERT INTO software_versions (ecosystem, distro, release, name, version, arch)
       VALUES ('deb', 'debian', 'bookworm', $1, '1.0', 'amd64') RETURNING id`,
      name,
    );

    await testPool.query(`INSERT INTO image_software (sbom_id, software_id) VALUES ($1, $2)`, [
      sbom,
      software,
    ]);

    // Listed, not scored.
    expect(await counts()).toEqual([2, 2, 0]);
    expect(await found()).toMatchObject([{ vulnerable: null, vulnerabilities: null }]);

    await testPool.query(
      `INSERT INTO image_sbom_scores (sbom_id, package_count, not_assessed_count, vuln_count,
                                      matcher_version)
       VALUES ($1, 1, 0, 0, 1)`,
      [sbom],
    );
    expect(await counts()).toEqual([1, 1, 0]);
    expect(await found()).toMatchObject([{ vulnerable: false, vulnerabilities: 0 }]);

    // Scored, on a release without advisories.
    await testPool.query(`UPDATE image_sbom_state SET release = 'bullseye' WHERE id = $1`, [sbom]);
    await testPool.query(`UPDATE software_versions SET release = 'bullseye' WHERE id = $1`, [
      software,
    ]);
    expect(await counts()).toEqual([2, 2, 0]);
    expect(await found()).toMatchObject([{ vulnerable: null, vulnerabilities: null }]);
    expect(
      (await call("get_finding_status", { image: "acme/seen:1", package: name })).out,
    ).toMatchObject({ status: "not_assessed" });
  } finally {
    await testPool.query(`DELETE FROM image_sbom_state WHERE image_id = $1`, [inspected]);

    for (const remove of removes) await remove();
  }
});

test.each([
  "list_hosts",
  "list_top_vulnerabilities",
  "get_workspace_summary",
  "list_attention_items",
  "list_resolved",
])("%s says which hosts have gaps", async (name) => {
  const { out, text } = await call(name, {});

  expect(JSON.stringify(out.data_status)).toContain(ids.bare);
  expect(JSON.stringify(out.data_status)).not.toContain(ids.gone);
  expect(text).toStartWith("Missing or out-of-date data");
});
