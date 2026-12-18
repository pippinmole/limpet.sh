import * as z from "zod";

import {
  DOCKER_REASON_ENGINE,
  DOCKER_REASON_NO_SOCKET,
  DOCKER_REASON_REMOTE,
} from "@/lib/queries-docker";
import {
  getHostFacts,
  getSwarmFacts,
  getUnknownServiceHosts,
  type AgentReport,
  type HostFacts,
  type StoredFact,
  type SwarmFacts,
  type UnknownServiceHost,
} from "@/lib/queries-data-status";

import { hostName, hostRef, hostRefOf } from "./resolve";
import type { ToolContext } from "./tool";
import { renderUntrusted, untrusted, untrustedText } from "./untrusted";

// data_status (docs/MCP.md#tools): for a tool over collected facts, whether
// they were read on every host, so "nothing found" never hides "couldn't
// look". To use it in a tool:
//   - output: data_status: dataStatusField
//   - run: data_status: await deps.getDataStatus(ctx, ["listeners:tcp"], hostIds?)
//   - render: start with renderDataStatus(r.data_status), and only say there
//     is none of something when that has no lines.
// A tool with a row per host uses getHostDataStatus and missingDataField,
// and gives null instead of 0 or false where neverRead. One about
// vulnerabilities of host packages asks for HOST_VULN_SOURCES (and gives null
// where hostVulnsUnknown); one about those of images has
// imagesNotAssessedField.

type Source = {
  // The agent's collector, in snapshots.collector_status.
  collector: string;
  // The kind in HostFacts.stored; null when the fact is only on snapshots,
  // confirmed by the newest one whose collector was ok.
  stored: string | null;
  // Skip reasons, word for word, that mean the host can't have this data.
  // Any other text is a gap: "skipped" also means "couldn't be read".
  notApplicable?: readonly string[];
  // Only an agent on the host can read it; an old remote agent leaves the
  // collector out instead of saying so.
  localOnly?: boolean;
};

const fact = (collector: string, stored: string | null, more: Partial<Source> = {}): Source => ({
  collector,
  stored,
  ...more,
});

// What an answer can depend on. A tool over a new kind of fact adds a line.
const HOST_SOURCES = {
  "packages:host": fact("deb_packages", "packages:deb"),
  "listeners:tcp": fact("tcp_listeners", "listeners:tcp"),
  "listeners:udp": fact("udp_listeners", "listeners:udp"),
  "services:systemd": fact("systemd_services", "services:systemd", {
    notApplicable: ["no systemd unit directories found"],
  }),
  "users:local": fact("local_users", "users:local"),
  "containers:docker": fact("docker_containers", "containers:docker", { localOnly: true }),
  "images:docker": fact("docker_images", "images:docker", { localOnly: true }),
  "reboot:host": fact("reboot_required", null),
  "restart:host": fact("deleted_libs", null),
  "updates:host": fact("unattended_upgrades", null),
  "engine:docker": fact("docker_engine", null, { localOnly: true }),
  "networks:docker": fact("docker_networks", null, { localOnly: true }),
  "public_ip:host": fact("public_ip", null),
} satisfies Record<string, Source>;

// Judged per cluster: one manager that reports is enough.
const SWARM = "services:swarm";
const SWARM_SOURCE = fact("swarm_services", null, {
  notApplicable: ["not in a swarm"],
  localOnly: true,
});
const SWARM_WORKER = "not a swarm manager";

// Not collected: whether limpet.sh has advisories for the host's OS release.
// Without them its packages match nothing, however well they were read.
const ADVISORIES = "advisories:host";

export type HostSource = keyof typeof HOST_SOURCES | typeof ADVISORIES;
export type DataSource = HostSource | typeof SWARM;

const DATA_SOURCES = [
  ...(Object.keys(HOST_SOURCES) as (keyof typeof HOST_SOURCES)[]),
  ADVISORIES,
  SWARM,
] as const;

// What the vulnerabilities of a host's own packages depend on.
export const HOST_VULN_SOURCES = [
  "packages:host",
  ADVISORIES,
] as const satisfies readonly DataSource[];

// What image findings and "which images run where" depend on.
export const IMAGE_USE_SOURCES = [
  "images:docker",
  "containers:docker",
] as const satisfies readonly DataSource[];

// What the listening ports and which of them Docker publishes depend on:
// listening sockets, published ports of containers, and Swarm's ingress ports.
export const LISTENING_PORT_SOURCES = [
  "listeners:tcp",
  "listeners:udp",
  "containers:docker",
  SWARM,
] as const satisfies readonly DataSource[];

// What the containers of a host and their inspect details depend on.
export const CONTAINER_SOURCES = ["containers:docker"] as const satisfies readonly DataSource[];

// What the systemd services of a host depend on.
export const SERVICE_SOURCES = ["services:systemd"] as const satisfies readonly DataSource[];

// What the local accounts of a host depend on.
export const USER_SOURCES = ["users:local"] as const satisfies readonly DataSource[];

// What the alerts depend on: the listening ports, packages, vulnerabilities and
// reboot flags the rules test, and whether the host reported them. With a rule
// that covers images, list_alerts adds IMAGE_USE_SOURCES. A collector that
// failed is a gap only in the source it collects; alerts on the collector
// itself (collector_failed) aren't covered here.
export const ALERT_SOURCES = [
  "listeners:tcp",
  "listeners:udp",
  "packages:host",
  ADVISORIES,
  "reboot:host",
] as const satisfies readonly DataSource[];

export const GAP_REASONS = [
  "remote_host",
  "not_enabled",
  "unavailable",
  "failed",
  "not_reported",
  "incomplete",
  "stale",
  "no_advisories",
] as const;

export type GapReason = (typeof GAP_REASONS)[number];

const REASON_TEXT: Record<GapReason, string> = {
  remote_host: "only an agent installed on the host can read it",
  not_enabled: "collecting it isn't turned on",
  unavailable: "the agent couldn't read it",
  failed: "collecting it failed in the latest snapshot",
  not_reported: "no agent has reported it",
  incomplete: "the list hit a size limit, so only part of it is known",
  stale: "out of date: the last known data is still used",
  no_advisories: "limpet.sh has no vulnerability data for the host's OS release",
};

export const GAPS_LISTED = 20;

const DETAIL_SOURCE = "collector status reported by the host's agent";

const gap = z.object({
  host: hostRef.nullable().describe("Null when the gap is a Swarm cluster"),
  swarm_cluster_id: z
    .string()
    .nullable()
    .describe("Null for a host, and for a Swarm no manager has reported"),
  reason: z
    .enum(GAP_REASONS)
    .describe(GAP_REASONS.map((r) => `${r}: ${REASON_TEXT[r]}`).join("; ")),
  last_confirmed_at: z
    .string()
    .nullable()
    .describe("When the data was last confirmed; null when it never was, or that isn't known"),
  detail: untrustedText.nullable(),
});

const sourceStatus = z.object({
  source: z.enum(DATA_SOURCES).describe("The kind of data"),
  current: z
    .number()
    .describe("Hosts (Swarm clusters for services:swarm) with complete, up-to-date data"),
  not_applicable: z
    .number()
    .describe(
      "Hosts that can't have this data, such as one outside a Swarm, or for advisories:host one " +
        "whose OS isn't known yet (a gap in packages:host). Not a gap",
    ),
  gaps: z
    .array(gap)
    .describe(`Where the data is missing, partial or out of date (at most ${GAPS_LISTED})`),
  more_gaps: z.number().describe("Gaps not listed"),
});

export const dataStatusField = z
  .array(sourceStatus)
  .describe(
    "Whether the data behind this answer was read, one entry per kind of data. With gaps, " +
      "something not in the answer can still exist there: name the gaps, don't say there is none",
  );

export type DataStatus = z.output<typeof dataStatusField>;

export type Judgment = {
  verdict: "current" | "not_applicable" | GapReason;
  detail: string | null;
};

// With several agents on a host the best one decides, in this order.
const BEST_FIRST: Judgment["verdict"][] = [
  "current",
  "incomplete",
  "stale",
  "not_applicable",
  "failed",
  "unavailable",
  "not_enabled",
  "not_reported",
  "remote_host",
];

const best = (all: Judgment[]): Judgment =>
  all.toSorted((a, b) => BEST_FIRST.indexOf(a.verdict) - BEST_FIRST.indexOf(b.verdict))[0];

function judgeStored(stored: StoredFact): Judgment["verdict"] {
  if (!stored.fresh) return "stale";

  return stored.complete ? "current" : "incomplete";
}

function judgeSkip(source: Source, report: AgentReport, reason: string | null): Judgment {
  if (reason !== null && source.notApplicable?.includes(reason))
    return { verdict: "not_applicable", detail: null };

  if (
    reason === DOCKER_REASON_REMOTE ||
    reason === "only meaningful for the local host" ||
    (reason === "target has no readable procfs" && report.remote)
  )
    return { verdict: "remote_host", detail: null };

  if (reason === DOCKER_REASON_NO_SOCKET || reason === "disabled")
    return { verdict: "not_enabled", detail: null };

  const engine = reason === DOCKER_REASON_ENGINE ? report.collectors?.docker_engine : undefined;

  return { verdict: "unavailable", detail: engine?.error ?? reason };
}

function judgeReport(source: Source, report: AgentReport, stored: StoredFact | null): Judgment {
  const s = report.collectors?.[source.collector];

  if (!s) {
    if (stored) return { verdict: judgeStored(stored), detail: null };

    return {
      verdict: source.localOnly && report.remote ? "remote_host" : "not_reported",
      detail: null,
    };
  }

  if (s.status === "skipped") return judgeSkip(source, report, s.reason ?? null);

  if (s.status !== "ok") return { verdict: "failed", detail: s.error ?? null };

  if (!stored) return { verdict: report.fresh ? "not_reported" : "stale", detail: null };

  const verdict = judgeStored(stored);

  return { verdict: verdict === "current" && s.truncated ? "incomplete" : verdict, detail: null };
}

const NO_REPORT: AgentReport = { remote: false, collectors: null, collectedAt: null, fresh: false };

// What the agents' newest reports and the stored rows say about one source.
export function judge(source: Source, reports: AgentReport[], stored: StoredFact | null): Judgment {
  return best((reports.length ? reports : [NO_REPORT]).map((r) => judgeReport(source, r, stored)));
}

// The gap as data, before it is listed.
type Gap = {
  host: HostFacts | null;
  clusterId: string | null;
  reason: GapReason;
  confirmedAt: string | null;
  detail: string | null;
};

type SourceFacts = { source: DataSource; current: number; notApplicable: number; gaps: Gap[] };

// A fact that is only on snapshots: the newest report that has it.
function storedOnSnapshot(source: Source, reports: AgentReport[]): StoredFact | null {
  const r = reports
    .filter((x) => x.collectors?.[source.collector]?.status === "ok")
    .toSorted((a, b) => Date.parse(b.collectedAt ?? "") - Date.parse(a.collectedAt ?? ""))[0];

  return r?.collectedAt ? { confirmedAt: r.collectedAt, fresh: r.fresh, complete: true } : null;
}

function add(
  to: SourceFacts,
  { verdict, detail }: Judgment,
  where: Pick<Gap, "host" | "clusterId" | "confirmedAt">,
) {
  if (verdict === "current") to.current++;
  else if (verdict === "not_applicable") to.notApplicable++;
  else to.gaps.push({ ...where, reason: verdict, detail });
}

export function hostSourceFacts(name: HostSource, hosts: HostFacts[]): SourceFacts {
  const out: SourceFacts = { source: name, current: 0, notApplicable: 0, gaps: [] };

  if (name === ADVISORIES) {
    for (const host of hosts) {
      const { releaseAssessed } = host;
      const verdict = releaseAssessed ? "current" : "no_advisories";

      add(
        out,
        { verdict: releaseAssessed === null ? "not_applicable" : verdict, detail: null },
        { host, clusterId: null, confirmedAt: null },
      );
    }

    return out;
  }

  const source: Source = HOST_SOURCES[name];

  for (const host of hosts) {
    if (source.stored) {
      const stored = host.stored[source.stored] ?? null;

      add(out, judge(source, host.reports, stored), {
        host,
        clusterId: null,
        confirmedAt: stored?.confirmedAt ?? null,
      });
      continue;
    }

    // The tools read these from the host's newest snapshot, so another
    // agent's answer doesn't make them current: it only dates them.
    const latest = host.latest ? [host.latest] : [];

    add(out, judge(source, latest, storedOnSnapshot(source, latest)), {
      host,
      clusterId: null,
      confirmedAt: storedOnSnapshot(source, [...latest, ...host.reports])?.confirmedAt ?? null,
    });
  }

  return out;
}

// The hosts in a Swarm that no manager here reports. A service that is newer
// than its cluster's last list looks the same, so a container only counts
// when every known cluster has listed its services in full since it was
// first seen; the worker doesn't say which of them it is in.
function inUnknownSwarm(clusters: SwarmFacts[], hosts: UnknownServiceHost[]): Set<string> {
  const listed = clusters.map((c) => (c.stored?.complete ? Date.parse(c.stored.confirmedAt) : 0));

  return new Set(
    hosts.filter((h) => listed.every((at) => Date.parse(h.since) <= at)).map((h) => h.id),
  );
}

// Services come from managers only, so a cluster with one that reports is
// current, and a worker is never a gap: it has nothing to add. `hosts` are
// the ones asked about, `all` also has every cluster's managers, and
// `unknownServices` the hosts running a service that no cluster here has.
export function swarmSourceFacts(
  hosts: HostFacts[],
  clusters: SwarmFacts[],
  all: HostFacts[] = hosts,
  everyHost = true,
  unknownServices: UnknownServiceHost[] = [],
): SourceFacts {
  const out: SourceFacts = { source: SWARM, current: 0, notApplicable: 0, gaps: [] };
  const byId = new Map(all.map((h) => [h.id, h]));
  const inCluster = new Set(clusters.flatMap((c) => c.nodeIds));
  const isWorker = (h: HostFacts) =>
    h.reports.some((r) => r.collectors?.[SWARM_SOURCE.collector]?.reason === SWARM_WORKER);
  // Workers don't report which cluster they are in. One running a service
  // of no known cluster is in another one; without any, it can be in each.
  const unknownSwarm = inUnknownSwarm(clusters, unknownServices);
  const strays = hosts.filter((h) => !inCluster.has(h.id) && isWorker(h));
  const elsewhere = strays.some((h) => unknownSwarm.has(h.id));
  const strayWorker = strays.some((h) => !unknownSwarm.has(h.id));
  const asked = clusters.filter(
    (c) => everyHost || strayWorker || hosts.some((h) => c.nodeIds.includes(h.id)),
  );

  for (const c of asked) {
    const reports = c.managerIds.flatMap((id) => byId.get(id)?.reports ?? []);

    add(out, judge(SWARM_SOURCE, reports, c.stored), {
      host: null,
      clusterId: c.clusterId,
      confirmedAt: c.stored?.confirmedAt ?? null,
    });
  }

  for (const host of hosts) {
    if (inCluster.has(host.id) || isWorker(host)) continue;

    add(out, judge(SWARM_SOURCE, host.reports, null), { host, clusterId: null, confirmedAt: null });
  }

  if (elsewhere || (strayWorker && clusters.length === 0))
    out.gaps.push({
      host: null,
      clusterId: null,
      reason: "not_reported",
      confirmedAt: null,
      detail: null,
    });

  return out;
}

const iso = (t: string | null) => (t === null ? null : new Date(t).toISOString());

export function listGaps(s: SourceFacts, ctx: ToolContext): z.input<typeof sourceStatus> {
  return {
    source: s.source,
    current: s.current,
    not_applicable: s.notApplicable,
    gaps: s.gaps.slice(0, GAPS_LISTED).map((g) => ({
      host: g.host && hostRefOf(g.host, ctx),
      swarm_cluster_id: g.clusterId,
      reason: g.reason,
      last_confirmed_at: iso(g.confirmedAt),
      detail: untrusted(g.detail, DETAIL_SOURCE),
    })),
    more_gaps: Math.max(0, s.gaps.length - GAPS_LISTED),
  };
}

async function getSourceFacts(
  ctx: ToolContext,
  sources: readonly DataSource[],
  hostIds: string[] | null,
): Promise<SourceFacts[]> {
  const ws = ctx.viewer.workspaceId;
  const [clusters, unknownServices] = sources.includes(SWARM)
    ? await Promise.all([getSwarmFacts(ws), getUnknownServiceHosts(ws)])
    : [[], []];
  const all = await getHostFacts(
    ws,
    hostIds && [...new Set([...hostIds, ...clusters.flatMap((c) => c.managerIds)])],
  );
  const hosts = hostIds ? all.filter((h) => hostIds.includes(h.id)) : all;

  return sources.map((s) =>
    s === SWARM
      ? swarmSourceFacts(hosts, clusters, all, hostIds === null, unknownServices)
      : hostSourceFacts(s, hosts),
  );
}

// The status of each source over the workspace's hosts, archived ones left
// out; or over exactly hostIds, for a tool asked about one host.
export async function getDataStatus(
  ctx: ToolContext,
  sources: readonly DataSource[],
  hostIds: string[] | null = null,
): Promise<z.input<typeof dataStatusField>> {
  return (await getSourceFacts(ctx, sources, hostIds)).map((s) => listGaps(s, ctx));
}

export type GetDataStatus = typeof getDataStatus;

// For a tool with a row per host: data_status lists a limited number of
// gaps, so each row says itself what is missing there.
const missingData = z.object({
  source: z.enum(DATA_SOURCES),
  reason: z.enum(GAP_REASONS).describe("As in data_status"),
  last_confirmed_at: z
    .string()
    .nullable()
    .describe("When the data was last confirmed; null when it never was, or that isn't known"),
});

export const missingDataField = z
  .array(missingData)
  .describe("The data about this host that is missing, partial or out of date; empty when none is");

export type MissingData = z.output<typeof missingDataField>;

// The gaps of each host that has any, by host id.
export function gapsByHost(facts: SourceFacts[]): Map<string, MissingData> {
  const out = new Map<string, MissingData>();

  for (const s of facts)
    for (const g of s.gaps) {
      if (!g.host) continue;

      const missing = out.get(g.host.id) ?? [];

      missing.push({ source: s.source, reason: g.reason, last_confirmed_at: iso(g.confirmedAt) });
      out.set(g.host.id, missing);
    }

  return out;
}

// data_status together with every host's own gaps.
export async function getHostDataStatus(
  ctx: ToolContext,
  sources: readonly DataSource[],
  hostIds: string[] | null = null,
) {
  const facts = await getSourceFacts(ctx, sources, hostIds);

  return { status: facts.map((s) => listGaps(s, ctx)), missing: gapsByHost(facts) };
}

export type GetHostDataStatus = typeof getHostDataStatus;

// For the tool about Swarm clusters: what their services and task containers
// depend on, with the gaps of each cluster (services) and each host
// (containers). `clusters` are all of getSwarmFacts. With clusterId, only
// that cluster's services count, and the containers of every host that isn't
// known to be in another one: it can run the cluster's tasks unseen.
export async function getSwarmDataStatus(
  ctx: ToolContext,
  clusters: SwarmFacts[],
  clusterId: string | null = null,
) {
  const ws = ctx.viewer.workspaceId;
  const [hosts, unknownServices] = await Promise.all([
    getHostFacts(ws, null),
    getUnknownServiceHosts(ws),
  ]);
  const asked = clusters.filter((c) => clusterId === null || c.clusterId === clusterId);
  const inAsked = new Set(asked.flatMap((c) => c.nodeIds));
  const inAny = new Set(clusters.flatMap((c) => c.nodeIds));
  const services =
    clusterId === null
      ? swarmSourceFacts(hosts, clusters, hosts, true, unknownServices)
      : swarmSourceFacts([], asked, hosts);
  const containers = hostSourceFacts(
    "containers:docker",
    hosts.filter((h) => inAsked.has(h.id) || !inAny.has(h.id)),
  );
  const byCluster = new Map<string, MissingData>();

  for (const g of services.gaps)
    if (g.clusterId !== null)
      byCluster.set(g.clusterId, [
        { source: SWARM, reason: g.reason, last_confirmed_at: iso(g.confirmedAt) },
      ]);

  return {
    status: [services, containers].map((s) => listGaps(s, ctx)),
    byCluster,
    byHost: gapsByHost([containers]),
  };
}

export type GetSwarmDataStatus = typeof getSwarmDataStatus;

// True when the source has any gap on the host: never read, but also cut at
// the size limit, out of date, failed or not collected any more. A "no", 0 or
// false from that source says nothing then; give null or "unknown". Use this
// for a per-host answer, and neverRead only when the last known data still
// counts. Not for services:swarm: a cluster's gaps have no host, so they are
// not in a host's missing data; check data_status for those.
export const hasGap = (missing: MissingData, ...sources: HostSource[]) =>
  missing.some((m) => (sources as DataSource[]).includes(m.source));

// True when the status names any gap. For a note that a result can be
// incomplete.
export const statusHasGaps = (status: DataStatus) =>
  status.some((s) => s.gaps.length > 0 || s.more_gaps > 0);

// True when the data was never read, so a count of 0 or a "no" says nothing.
export const neverRead = (missing: MissingData, source: DataSource) =>
  missing.some((m) => m.source === source && m.last_confirmed_at === null);

// True when no known vulnerability of the host's packages doesn't mean it has
// none. For a tool that asked for HOST_VULN_SOURCES.
export const hostVulnsUnknown = (missing: MissingData) =>
  HOST_VULN_SOURCES.some((s) => neverRead(missing, s));

export const renderMissingData = (missing: MissingData) =>
  missing
    .map(
      (m) => `${m.source} ${m.reason}, last confirmed ${m.last_confirmed_at ?? "never or unknown"}`,
    )
    .join("; ");

// Images have no findings until they were inspected, have a package list
// and were matched, and an agent that lists images reads none of that. So
// next to data_status, vulnerability tools count the images that aren't
// assessed (countUnassessedImages).
export const imagesNotAssessedField = z
  .number()
  .describe(
    "Images used by containers in scope whose vulnerabilities aren't (all) known: not inspected, without a package list, " +
      "not matched yet, or on an OS release without vulnerability data. list_images gives the " +
      "reason. They can have vulnerabilities that aren't in this answer",
  );

export const renderImagesNotAssessed = (n: number): string[] =>
  n
    ? [
        `${n} ${n === 1 ? "image isn't" : "images aren't"} assessed, so ` +
          `${n === 1 ? "its" : "their"} vulnerabilities aren't known and aren't in this answer.`,
      ]
    : [];

// The lines a text rendering starts with; none without gaps.
export function renderDataStatus(status: DataStatus): string[] {
  if (status.every((s) => !s.gaps.length)) return [];

  const lines = ["Missing or out-of-date data, so this answer can be incomplete:"];

  for (const s of status) {
    if (!s.gaps.length) continue;

    lines.push(`- ${s.source}: current on ${s.current}, gaps on ${s.gaps.length + s.more_gaps}:`);

    for (const g of s.gaps) {
      const where = g.host
        ? `host ${hostName(g.host)}`
        : g.swarm_cluster_id
          ? `Swarm cluster ${g.swarm_cluster_id}`
          : "a Swarm whose managers don't report";

      lines.push(
        `  - ${where}: ${g.reason} (${REASON_TEXT[g.reason]}); ` +
          `last confirmed ${g.last_confirmed_at ?? "never or unknown"}.`,
        ...renderUntrusted("detail", g.detail, "    "),
      );
    }

    if (s.more_gaps) lines.push(`  - and ${s.more_gaps} more.`);
  }

  return lines;
}
