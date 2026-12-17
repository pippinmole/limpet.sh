import { createHash } from "node:crypto";

import type { ContainerMount, ContainerPort } from "./queries-docker";

// What changed on hosts over time (the MCP tool list_changes). The inventory
// tables keep validity ranges: something that changed closes its range and
// opens the next one at exactly the same time, when the agent collected the
// list that showed it. queries-changes.ts pairs these up in SQL for packages and
// images; containers are grouped by service and their starts and stops
// folded here, which needs the state of the whole group at each step.

export const CHANGE_KINDS = ["packages", "containers", "images"] as const;
export type ChangeKind = (typeof CHANGE_KINDS)[number];

export const CHANGE_FIELDS = [
  "version",
  "architecture",
  "image",
  "image_id",
  "state",
  "containers",
  "published_ports",
  "networks",
  "network_mode",
  "restart_policy",
  "privileged",
  "mounts",
] as const;
export type ChangeField = (typeof CHANGE_FIELDS)[number];

// Several values when a package has several versions or a service several
// containers; none on the side where the thing wasn't there.
export type Difference = { field: ChangeField; before: string[]; after: string[] };

export type ContainerGroup = {
  composeProject: string | null;
  composeService: string | null;
  swarmService: string | null;
};

// How many containers of a service ran: before and after the change, and the
// fewest and most at any push from before it until after it. 2 -> 3 -> 2 is
// 2 before and after, and 3 at most.
export type Running = { before: number; after: number; lowest: number; highest: number };

export type Change = {
  // Exact UTC times (utcKey), so as text they sort as times.
  at: string;
  firstAt: string;
  // Unique among the changes at one time.
  key: string;
  times: number;
  kind: ChangeKind;
  change: "added" | "removed" | "changed" | "first_inventory";
  hostId: string;
  hostname: string;
  label: string | null;
  name: string | null;
  // Only a first inventory: how many it listed.
  count: number | null;
  ecosystem: string | null;
  architectures: string[] | null;
  group: ContainerGroup | null;
  // Only containers, and not for a first inventory.
  running: Running | null;
  differences: Difference[];
};

export type ContainerConfig = {
  image: string | null;
  imageId: string | null;
  // From inspect; null when never inspected.
  ports: ContainerPort[] | null;
  networks: string[] | null;
  networkMode: string | null;
  restartPolicy: string | null;
  privileged: boolean | null;
  mounts: ContainerMount[] | null;
};

// One range of host_containers: the container was exactly like this from
// `from` until `to`.
export type ContainerRange = ContainerGroup & {
  hostId: string;
  hostname: string;
  label: string | null;
  id: string;
  name: string;
  state: string | null;
  startedAt: string | null;
  from: string;
  to: string | null;
  // Part of the host's first list of containers.
  baseline: boolean;
  config: ContainerConfig;
};

// What ties the containers of one service together: ids are new each time a
// container is recreated.
export function groupOf(c: ContainerGroup & { name: string }): { key: string; name: string } {
  if (c.swarmService) return { key: `swarm\x1f${c.swarmService}`, name: c.swarmService };

  if (c.composeService)
    return {
      key: `compose\x1f${c.composeProject ?? ""}\x1f${c.composeService}`,
      name: c.composeService,
    };

  return { key: `name\x1f${c.name}`, name: c.name };
}

const sorted = (values: Iterable<string>) => [...new Set(values)].toSorted();

// Docker picks a port from here for one published without a host port, and
// another at every start.
const EPHEMERAL_FROM = 32768;

const portText = (p: ContainerPort, host: string | number | null | undefined) =>
  host == null
    ? `${p.container_port}/${p.proto} (not mapped)`
    : `${p.host_ip ?? "?"}:${host}->${p.container_port}/${p.proto}`;

const mountText = (m: ContainerMount) =>
  `${m.type} ${m.source ? `${m.source} -> ` : ""}${m.destination} (${m.rw ? "read-write" : "read-only"})`;

const isUp = (c: ContainerRange) =>
  c.state === "running" || c.state === "paused" || c.state === "restarting";

// A value for people, and one to compare: they differ where Docker changes a
// value at every start.
type Value = { text: string[]; same: string };
type Known = Partial<Record<ChangeField, Value>>;

const CONFIG: {
  field: ChangeField;
  // null when the container doesn't say.
  read: (c: ContainerRange) => string[] | null;
  compare?: (c: ContainerRange) => string[];
}[] = [
  {
    field: "image",
    // Docker lists an id instead of the reference once the tag has moved.
    read: ({ config: { image } }) => (image && !image.startsWith("sha256:") ? [image] : null),
  },
  { field: "image_id", read: ({ config: { imageId } }) => (imageId ? [imageId] : null) },
  {
    field: "published_ports",
    // Only a running container has any.
    read: (c) =>
      c.state === "running" && c.config.ports
        ? c.config.ports.map((p) => portText(p, p.host_port))
        : null,
    compare: (c) =>
      (c.config.ports ?? []).map((p) =>
        portText(p, p.host_port != null && p.host_port >= EPHEMERAL_FROM ? "any" : p.host_port),
      ),
  },
  { field: "networks", read: (c) => (isUp(c) ? c.config.networks : null) },
  {
    field: "network_mode",
    read: ({ config: { networkMode } }) => (networkMode ? [networkMode] : null),
    // The id of another container, which is new when that one is recreated.
    compare: ({ config: { networkMode } }) => [
      networkMode?.startsWith("container:") ? "container" : (networkMode ?? ""),
    ],
  },
  {
    field: "restart_policy",
    read: ({ config: { restartPolicy } }) => (restartPolicy ? [restartPolicy] : null),
  },
  {
    field: "privileged",
    read: ({ config: { privileged } }) => (privileged === null ? null : [String(privileged)]),
  },
  { field: "mounts", read: ({ config: { mounts } }) => mounts && mounts.map(mountText) },
];

// How the service is set up, from the containers that speak for it. A field
// one of them doesn't report is left out: not known isn't a change.
function configOf(containers: ContainerRange[]): Known {
  const out: Known = {};

  if (!containers.length) return out;

  for (const { field, read, compare } of CONFIG) {
    const all = containers.map(read);

    if (all.some((v) => v === null)) continue;

    const text = sorted(all.flatMap((v) => v ?? []));

    out[field] = {
      text,
      same: compare ? sorted(containers.flatMap(compare)).join("\n") : text.join("\n"),
    };
  }

  return out;
}

// The containers that say how a service is set up now: the ones that are up.
// Docker and Swarm keep stopped ones around, with the image they once had, so
// with none up it is the new ones, or the last one started when the service
// is seen for the first time.
function speakers(active: ContainerRange[], before: Set<string>, first: boolean) {
  const up = active.filter(isUp);

  if (up.length) return up;

  if (!first) return active.filter((c) => !before.has(c.id));

  return active
    .toSorted((a, b) =>
      `${a.startedAt ?? ""} ${a.from} ${a.id}` < `${b.startedAt ?? ""} ${b.from} ${b.id}` ? 1 : -1,
    )
    .slice(0, 1);
}

// The group at one moment. `containers` counts stopped ones too.
type Snapshot = { containers: number; up: number; ids: string; states: string[]; known: Known };

const ABSENT: Snapshot = { containers: 0, up: 0, ids: "", states: [], known: {} };

const snapshot = (active: ContainerRange[], known: Known): Snapshot =>
  active.length
    ? {
        containers: active.length,
        up: active.filter(isUp).length,
        ids: active
          .map((c) => `${c.id} ${c.state}`)
          .toSorted()
          .join("\n"),
        states: sorted(active.map((c) => c.state ?? "unknown")),
        known,
      }
    : ABSENT;

const equal = (a: string[], b: string[]) => a.join("\n") === b.join("\n");

function changedFields(a: Known, b: Known): Difference[] {
  return CONFIG.flatMap(({ field }) => {
    const [before, after] = [a[field], b[field]];

    return before && after && !equal(before.text, after.text)
      ? [{ field, before: before.text, after: after.text }]
      : [];
  });
}

const reconfigured = (a: Known, b: Known) =>
  CONFIG.some(({ field }) => a[field] && b[field] && a[field].same !== b[field].same);

function differences(a: Snapshot, b: Snapshot): Difference[] {
  const state: Difference = { field: "state", before: a.states, after: b.states };
  const containers: Difference = {
    field: "containers",
    before: a.containers ? [String(a.containers)] : [],
    after: b.containers ? [String(b.containers)] : [],
  };

  // Added or removed: what it was, not all of its settings.
  if (!a.containers || !b.containers) {
    const side = (s: Snapshot, field: ChangeField) =>
      s.containers ? (s.known[field]?.text ?? []) : [];
    const image = (["image", "image_id"] as const)
      .map((field) => ({ field, before: side(a, field), after: side(b, field) }))
      .filter((d) => d.before.length || d.after.length);

    return [...image, state, ...(a.containers + b.containers > 1 ? [containers] : [])];
  }

  return [
    ...changedFields(a.known, b.known),
    state,
    ...(a.containers === b.containers ? [] : [containers]),
  ];
}

// Steps that follow each other, with how many containers ran at each moment.
type Run = { start: Snapshot; firstAt: string; at: string; times: number; up: number[] };
type Found = Pick<Change, "at" | "firstAt" | "times" | "change" | "running" | "differences">;

const runningOf = (up: number[]): Running => ({
  before: up[0],
  after: up.at(-1)!,
  lowest: up.reduce((a, b) => Math.min(a, b)),
  highest: up.reduce((a, b) => Math.max(a, b)),
});

// The changes of one service on one host, oldest first. `rows` are its
// ranges that touch the window. Recreated between two pushes it is one change,
// also with a new image. If a push saw it missing, it was gone as far as
// limpet.sh knows: with the same settings it is part of a run, with others it
// is removed at that push and added at the one that has it again.
//
// Scaling is part of a run too: one push can't tell it from a restart, since
// Swarm keeps stopped tasks next to their replacements and a replica that
// crashes takes the same counts down and up. `running` keeps it visible.
function changesOfGroup(rows: ContainerRange[], from: string, to: string): Found[] {
  const found: Found[] = [];
  const closing = Map.groupBy(
    rows.filter((r) => r.to !== null && r.to <= to),
    (r) => r.to!,
  );
  const opening = Map.groupBy(
    rows.filter((r) => r.from >= from),
    (r) => r.from,
  );
  const active = new Set(rows.filter((r) => r.from < from));
  // What was last known of each setting, kept while the service is stopped or
  // gone, so it is compared with that once it is back.
  let known = configOf(speakers([...active], new Set(), true));
  let seen = active.size > 0;
  let now = snapshot([...active], known);
  // Starts, stops, replacements and scaling with the same settings, so far.
  let run = null as Run | null;

  const endRun = () => {
    if (!run) return;

    found.push({
      at: run.at,
      firstAt: run.firstAt,
      times: run.times,
      change: now.containers ? "changed" : "removed",
      running: runningOf(run.up),
      differences: differences(run.start, now),
    });
    run = null;
  };

  for (const at of sorted([...closing.keys(), ...opening.keys()])) {
    const ids = new Set([...active].map((c) => c.id));
    const opened = opening.get(at) ?? [];

    for (const r of closing.get(at) ?? []) active.delete(r);

    for (const r of opened) active.add(r);

    const current = configOf(speakers([...active], ids, !seen));
    const merged = { ...known, ...current };
    const next = snapshot([...active], merged);

    if (opened.some((r) => r.baseline)) {
      // Reported once for the host.
    } else if (!seen || reconfigured(known, current)) {
      endRun();
      found.push({
        at,
        firstAt: at,
        times: 1,
        change: now.containers ? "changed" : "added",
        running: runningOf([now.up, next.up]),
        differences: differences(now, next),
      });
    } else if (next.ids !== now.ids || changedFields(known, current).length) {
      run ??= { start: now, firstAt: at, at, times: 0, up: [now.up] };
      run.at = at;
      run.times++;
      run.up.push(next.up);
    }

    known = merged;
    now = next;
    seen = true;
  }

  endRun();

  return found;
}

export const changeKey = (...parts: string[]) =>
  createHash("md5").update(parts.join("\x1f")).digest("hex");

// Every change of the containers in `rows`, the ranges that touch the window
// [from, to], in no particular order.
export function containerChanges(rows: ContainerRange[], from: string, to: string): Change[] {
  const changes: Change[] = [];
  const baselines = Map.groupBy(
    rows.filter((r) => r.baseline),
    (r) => r.hostId,
  );

  for (const [hostId, list] of baselines)
    changes.push({
      at: list[0].from,
      firstAt: list[0].from,
      key: changeKey("containers", hostId, "first"),
      times: 1,
      kind: "containers",
      change: "first_inventory",
      hostId,
      hostname: list[0].hostname,
      label: list[0].label,
      name: null,
      count: list.length,
      ecosystem: null,
      architectures: null,
      group: null,
      running: null,
      differences: [],
    });

  for (const group of Map.groupBy(rows, (r) => `${r.hostId}\x1f${groupOf(r).key}`).values()) {
    const [r] = group;
    const { key, name } = groupOf(r);

    for (const found of changesOfGroup(group, from, to))
      changes.push({
        ...found,
        key: changeKey("containers", r.hostId, "group", key),
        kind: "containers",
        hostId: r.hostId,
        hostname: r.hostname,
        label: r.label,
        name,
        count: null,
        ecosystem: null,
        architectures: null,
        group: {
          composeProject: r.composeProject,
          composeService: r.composeService,
          swarmService: r.swarmService,
        },
      });
  }

  return changes;
}

type Position = { at: string; key: string };

// Newest first, then by key.
export const newestFirst = (a: Position, b: Position) =>
  a.at === b.at ? (a.key < b.key ? 1 : a.key > b.key ? -1 : 0) : a.at < b.at ? 1 : -1;
