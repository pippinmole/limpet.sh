import { createHash } from "node:crypto";

import type { ContainerMount, ContainerPort } from "./queries-docker";
import type { SwarmServicePort } from "./queries-docker-fleet";

// What changed on hosts over time (the MCP tool list_changes). The inventory
// tables keep validity ranges: something that changed closes its range and
// opens the next one at exactly the same time, when the agent collected the
// list that showed it. queries-changes.ts pairs these up in SQL for packages and
// images. The other kinds are folded here, all in the same way (changesOf), which
// needs the state of a whole service at each step.

export const CHANGE_KINDS = [
  "packages",
  "containers",
  "images",
  "services",
  "ports",
  "users",
  "swarm_services",
] as const;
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
  "start_mode",
  "run_as",
  "dynamic_user",
  "binary_path",
  "activated_by",
  "description",
  "process",
  "uid",
  "gid",
  "home",
  "shell",
  "groups",
  "login_shell",
  "admin",
  "mode",
  "replicas",
  "stack",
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

// The ports of a program that gets another one each time, folded into one change
// (rotatingPorts): those that came and went, at most PORTS_LISTED listed.
export type RotatingPorts = {
  total: number;
  // Those open the longest first.
  listed: number[];
  notListed: number;
};

export const TRANSPORTS = ["tcp", "udp"] as const;
export type Transport = (typeof TRANSPORTS)[number];

// What a thing is on: a host, or a Swarm for its services. Exactly one of the
// two ids is set.
export type Owner = {
  hostId: string | null;
  hostname: string | null;
  label: string | null;
  clusterId: string | null;
};

export type Change = Owner & {
  // Exact UTC times (utcKey), so as text they sort as times.
  at: string;
  firstAt: string;
  // Unique among the changes at one time.
  key: string;
  times: number;
  kind: ChangeKind;
  change: "added" | "removed" | "changed" | "first_inventory";
  name: string | null;
  // Only ports: TCP and UDP are collected apart, so each has a first inventory.
  transport: Transport | null;
  // Only a first inventory: how many it listed.
  count: number | null;
  ecosystem: string | null;
  architectures: string[] | null;
  group: ContainerGroup | null;
  // Only containers, and not for a first inventory.
  running: Running | null;
  differences: Difference[];
  // What isn't known of something added or removed, of the settings where
  // that has to be said. Empty for the kinds that list theirs in SQL.
  unknown: ChangeField[];
  // Only for ports that were folded into one change; its name is then their
  // address.
  ports: RotatingPorts | null;
};

// One range of a row: it was exactly like this from `from` until `to`.
export type Span = Owner & {
  // The same for every range of one thing.
  id: string;
  name: string;
  transport: Transport | null;
  from: string;
  to: string | null;
  // Part of the first list of its kind (and transport) from its owner.
  baseline: boolean;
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

export type ContainerRange = Span &
  ContainerGroup & {
    state: string | null;
    startedAt: string | null;
    config: ContainerConfig;
  };

// The columns of the other kinds, as they are stored.
export type FactConfigs = {
  services: {
    state: string | null;
    startMode: string | null;
    runAs: string | null;
    dynamicUser: boolean;
    // A unit file or drop-in couldn't be read.
    unreadable: boolean;
    binaryPath: string | null;
    activatedBy: string | null;
    description: string | null;
  };
  ports: { process: string | null };
  users: {
    uid: number;
    gid: number;
    home: string | null;
    shell: string | null;
    groups: string[];
    loginShell: boolean;
    admin: boolean;
  };
  swarm_services: {
    image: string | null;
    mode: string | null;
    replicas: number | null;
    stack: string | null;
    ports: SwarmServicePort[];
  };
};
export type FactKind = keyof FactConfigs;
export type FactRange<K extends FactKind> = Span & { config: FactConfigs[K] };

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

// A program that doesn't ask for a number gets a port from here, another one
// each time. So does a container whose port is published without a host port.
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

type Setting<R> = {
  field: ChangeField;
  // null when it isn't known.
  read: (r: R) => string[] | null;
  compare?: (r: R) => string[];
  // Goes up and down by itself: another value is a step of a run, and it is
  // always shown.
  soft?: true;
  // Said to be unknown for something added or removed, where a missing one
  // would read as none.
  needed?: true;
};

// How the ranges of one kind are read.
type Shape<R extends Span> = {
  settings: Setting<R>[];
  // The ranges that say how a thing is set up at one moment. `before` are the
  // ids that were there until then, `first` when nothing was known yet.
  speakers: (active: R[], before: Set<string>, first: boolean) => R[];
  // Another one at the next moment is a step, whatever the settings say.
  mark: (r: R) => string;
  isUp: (r: R) => boolean;
  differences: (a: Snapshot<R>, b: Snapshot<R>) => Difference[];
};

const CONTAINER_SETTINGS: Setting<ContainerRange>[] = [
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
function configOf<R>(settings: Setting<R>[], ranges: R[]): Known {
  const out: Known = {};

  if (!ranges.length) return out;

  for (const { field, read, compare } of settings) {
    const all = ranges.map(read);

    if (all.some((v) => v === null)) continue;

    const text = sorted(all.flatMap((v) => v ?? []));

    out[field] = {
      text,
      same: compare ? sorted(ranges.flatMap(compare)).join("\n") : text.join("\n"),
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

// A thing at one moment, with what was last known of its settings.
type Snapshot<R> = { active: R[]; marks: string; known: Known };

const equal = (a: string[], b: string[]) => a.join("\n") === b.join("\n");

// `soft` settings are in it also when they are the same.
function changedFields<R>(settings: Setting<R>[], a: Known, b: Known, soft = false): Difference[] {
  return settings.flatMap((s) => {
    const [before, after] = [a[s.field], b[s.field]];

    return before && after && ((soft && s.soft) || !equal(before.text, after.text))
      ? [{ field: s.field, before: before.text, after: after.text }]
      : [];
  });
}

const reconfigured = <R>(settings: Setting<R>[], a: Known, b: Known) =>
  settings.some(
    ({ field, soft }) => !soft && a[field] && b[field] && a[field].same !== b[field].same,
  );

// Of something added or removed: what was there, on the one side it was.
const oneSided = <R>(a: Snapshot<R>, b: Snapshot<R>, fields: ChangeField[]): Difference[] => {
  const side = (s: Snapshot<R>, field: ChangeField) =>
    s.active.length ? (s.known[field]?.text ?? []) : [];

  return fields
    .map((field) => ({ field, before: side(a, field), after: side(b, field) }))
    .filter((d) => d.before.length || d.after.length);
};

function containerDifferences(
  a: Snapshot<ContainerRange>,
  b: Snapshot<ContainerRange>,
): Difference[] {
  const states = (s: typeof a) => sorted(s.active.map((c) => c.state ?? "unknown"));
  const count = (s: typeof a) => (s.active.length ? [String(s.active.length)] : []);
  const state: Difference = { field: "state", before: states(a), after: states(b) };
  // Stopped ones too.
  const containers: Difference = { field: "containers", before: count(a), after: count(b) };

  // Added or removed: what it was, not all of its settings.
  if (!a.active.length || !b.active.length)
    return [
      ...oneSided(a, b, ["image", "image_id"]),
      state,
      ...(a.active.length + b.active.length > 1 ? [containers] : []),
    ];

  return [
    ...changedFields(CONTAINER_SETTINGS, a.known, b.known),
    state,
    ...(a.active.length === b.active.length ? [] : [containers]),
  ];
}

const CONTAINERS: Shape<ContainerRange> = {
  settings: CONTAINER_SETTINGS,
  speakers,
  mark: (c) => `${c.id} ${c.state}`,
  isUp,
  differences: containerDifferences,
};

const one = (v: string | null) => (v ? [v] : null);
const START_MODES = ["auto", "manual", "disabled", "static", "masked"];

// A masked unit has no settings of its own, and can't run as anyone.
const hasUnit = (c: FactConfigs["services"]) => c.startMode !== "masked" && !c.unreadable;

// null is only for what isn't known; a setting that is known not to be set
// is an empty list.
const FACT_SETTINGS: { [K in FactKind]: Setting<FactRange<K>>[] } = {
  services: [
    {
      field: "state",
      read: ({ config: { state } }) =>
        state === "running" || state === "stopped" ? [state] : null,
      soft: true,
      needed: true,
    },
    {
      field: "start_mode",
      read: ({ config: { startMode } }) =>
        startMode && START_MODES.includes(startMode) ? [startMode] : null,
      needed: true,
    },
    {
      field: "run_as",
      read: ({ config: c }) => (c.dynamicUser || c.startMode === "masked" ? [] : one(c.runAs)),
      needed: true,
    },
    {
      field: "dynamic_user",
      read: ({ config: c }) =>
        c.dynamicUser || hasUnit(c) || c.startMode === "masked" ? [String(c.dynamicUser)] : null,
    },
    {
      field: "binary_path",
      read: ({ config: c }) => one(c.binaryPath) ?? (hasUnit(c) ? [] : null),
      needed: true,
    },
    {
      field: "activated_by",
      // The agent doesn't look for what starts a service that starts at boot.
      read: ({ config: c }) =>
        one(c.activatedBy) ?? (hasUnit(c) && c.startMode && c.startMode !== "auto" ? [] : null),
    },
    {
      field: "description",
      read: ({ config: c }) => one(c.description) ?? (hasUnit(c) ? [] : null),
    },
  ],
  ports: [{ field: "process", read: ({ config: { process } }) => one(process), needed: true }],
  users: [
    { field: "uid", read: ({ config: { uid } }) => [String(uid)] },
    { field: "gid", read: ({ config: { gid } }) => [String(gid)] },
    { field: "home", read: ({ config: { home } }) => one(home) ?? [] },
    { field: "shell", read: ({ config: { shell } }) => one(shell) ?? [] },
    { field: "groups", read: ({ config: { groups } }) => groups },
    { field: "login_shell", read: ({ config: { loginShell } }) => [String(loginShell)] },
    { field: "admin", read: ({ config: { admin } }) => [String(admin)] },
  ],
  swarm_services: [
    { field: "image", read: ({ config: { image } }) => one(image), needed: true },
    { field: "mode", read: ({ config: { mode } }) => one(mode), needed: true },
    // Only a replicated service has a number.
    {
      field: "replicas",
      read: ({ config: { replicas } }) => (replicas === null ? null : [String(replicas)]),
    },
    { field: "stack", read: ({ config: { stack } }) => one(stack) ?? [] },
    {
      field: "published_ports",
      read: ({ config: { ports } }) =>
        ports.map((p) => {
          const target = `${p.target}/${p.proto}`;
          const mode = p.publish_mode || "ingress";

          return p.published == null
            ? `${target} (${mode}, no fixed port)`
            : `${p.published}->${target} (${mode})`;
        }),
    },
  ],
};

// A service, port or user is one row. A Swarm service goes by its name, so it
// can be two for a moment: the newest one says how it is set up.
const factShape = <K extends FactKind>(kind: K): Shape<FactRange<K>> => ({
  settings: FACT_SETTINGS[kind],
  speakers: (active) =>
    active.toSorted((a, b) => (`${a.from} ${a.id}` < `${b.from} ${b.id}` ? -1 : 1)).slice(-1),
  mark: (r) => r.id,
  isUp: () => false,
  differences: (a, b) =>
    a.active.length && b.active.length
      ? changedFields(FACT_SETTINGS[kind], a.known, b.known, true)
      : oneSided(
          a,
          b,
          FACT_SETTINGS[kind].map((s) => s.field),
        ),
});

// Steps that follow each other, with how many containers ran at each moment.
type Run<R> = { start: Snapshot<R>; firstAt: string; at: string; times: number; up: number[] };
type Found = Pick<Change, "at" | "firstAt" | "times" | "change" | "differences" | "unknown"> & {
  running: Running;
};

const runningOf = (up: number[]): Running => ({
  before: up[0],
  after: up.at(-1)!,
  lowest: up.reduce((a, b) => Math.min(a, b)),
  highest: up.reduce((a, b) => Math.max(a, b)),
});

// The changes of one thing (a service with its containers, a port, a user) on
// one host or Swarm, oldest first. `rows` are its ranges that touch the window.
// Recreated between two pushes it is one change,
// also with a new image. If a push saw it missing, it was gone as far as
// limpet.sh knows: with the same settings it is part of a run, with others it
// is removed at that push and added at the one that has it again.
//
// Scaling is part of a run too: one push can't tell it from a restart, since
// Swarm keeps stopped tasks next to their replacements and a replica that
// crashes takes the same counts down and up. `running` keeps it visible.
function changesOfGroup<R extends Span>(
  rows: R[],
  from: string,
  to: string,
  { settings, speakers, mark, isUp, differences }: Shape<R>,
): Found[] {
  const upIn = (active: R[]) => active.filter(isUp).length;
  const snapshot = (active: R[], known: Known): Snapshot<R> => ({
    active,
    marks: active.map(mark).toSorted().join("\n"),
    known,
  });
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
  let known = configOf(settings, speakers([...active], new Set(), true));
  let seen = active.size > 0;
  let now = snapshot([...active], known);
  // Starts, stops, replacements and scaling with the same settings, so far.
  let run = null as Run<R> | null;
  const item = (change: Found["change"], a: Snapshot<R>, b: Snapshot<R>) => ({
    change,
    differences: differences(a, b),
    unknown:
      change === "changed"
        ? []
        : settings
            .filter((s) => s.needed && !(b.active.length ? b : a).known[s.field])
            .map((s) => s.field),
  });

  const endRun = () => {
    if (!run) return;

    found.push({
      at: run.at,
      firstAt: run.firstAt,
      times: run.times,
      running: runningOf(run.up),
      ...item(now.active.length ? "changed" : "removed", run.start, now),
    });
    run = null;
  };

  for (const at of sorted([...closing.keys(), ...opening.keys()])) {
    const ids = new Set([...active].map((c) => c.id));
    const opened = opening.get(at) ?? [];

    for (const r of closing.get(at) ?? []) active.delete(r);

    for (const r of opened) active.add(r);

    const current = configOf(settings, speakers([...active], ids, !seen));
    const different = !seen || reconfigured(settings, known, current);
    // What is added is another thing than the one that had its name before:
    // nothing of that one says how it is set up.
    const merged = different && !now.active.length ? current : { ...known, ...current };
    const next = snapshot([...active], merged);

    if (opened.some((r) => r.baseline)) {
      // Reported once for the host or Swarm.
    } else if (different) {
      endRun();
      found.push({
        at,
        firstAt: at,
        times: 1,
        running: runningOf([upIn(now.active), upIn(next.active)]),
        ...item(now.active.length ? "changed" : "added", now, next),
      });
    } else if (next.marks !== now.marks || changedFields(settings, known, current).length) {
      run ??= { start: now, firstAt: at, at, times: 0, up: [upIn(now.active)] };
      run.at = at;
      run.times++;
      run.up.push(upIn(next.active));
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

// Every change in `rows`, the ranges of one kind that touch the window [from,
// to], in no particular order. Ranges with no start or end in the window make
// no difference, but for those of a service with several containers.
function changesOf<R extends Span>(
  kind: ChangeKind,
  rows: R[],
  from: string,
  to: string,
  shape: Shape<R>,
  // What ranges of one thing have in common, and what to say about it.
  groupOf: (r: R) => { key: string; name: string },
  details: (r: R, found: Found) => Pick<Change, "group" | "running">,
  // Ranges whose changes are told in another way. They still count in a first list.
  apart: Set<R> = new Set(),
): Change[] {
  const changes: Change[] = [];
  const ownerOf = (r: R) => r.hostId ?? r.clusterId!;
  const base = (r: R) => ({
    kind,
    hostId: r.hostId,
    hostname: r.hostname,
    label: r.label,
    clusterId: r.clusterId,
    transport: r.transport,
    ecosystem: null,
    architectures: null,
  });
  const baselines = Map.groupBy(
    rows.filter((r) => r.baseline),
    (r) => changeKey(kind, ownerOf(r), "first", r.transport ?? ""),
  );

  for (const [key, list] of baselines)
    changes.push({
      ...base(list[0]),
      at: list[0].from,
      firstAt: list[0].from,
      key,
      times: 1,
      change: "first_inventory",
      name: null,
      count: list.length,
      group: null,
      running: null,
      differences: [],
      unknown: [],
      ports: null,
    });

  for (const [key, group] of Map.groupBy(
    rows.filter((r) => !apart.has(r)),
    (r) => changeKey(kind, ownerOf(r), "group", groupOf(r).key),
  )) {
    const [r] = group;

    for (const found of changesOfGroup(group, from, to, shape))
      changes.push({
        ...base(r),
        ...found,
        key,
        name: groupOf(r).name,
        count: null,
        ports: null,
        ...details(r, found),
      });
  }

  return changes;
}

export const containerChanges = (rows: ContainerRange[], from: string, to: string): Change[] =>
  changesOf("containers", rows, from, to, CONTAINERS, groupOf, (r, { running }) => ({
    running,
    group: {
      composeProject: r.composeProject,
      composeService: r.composeService,
      swarmService: r.swarmService,
    },
  }));

export const PORTS_LISTED = 10;

// So many ports one after the other change each time.
const TURNS = 3;

// Times the usual time a port was open.
const FAR_LONGER = 3;

// One high port over the window: its ranges, when it came and went, and from
// when until when it was there. Open at its end: `to` is null.
type PortLife = {
  port: number;
  rows: FactRange<"ports">[];
  opened: string[];
  closed: string[];
  from: string;
  to: string | null;
};

function lifeOf(rows: FactRange<"ports">[], from: string, to: string): PortLife {
  const ranges = rows.toSorted((a, b) => (a.from < b.from ? -1 : 1));
  const starts = new Set(ranges.map((r) => r.from));
  const ends = new Set(ranges.map((r) => r.to));
  const last = ranges.at(-1)!.to;

  return {
    port: portOf(ranges[0]).port,
    rows,
    // Closed and opened again at one time, it never went.
    opened: ranges
      .filter((r) => r.from >= from && !r.baseline && !ends.has(r.from))
      .map((r) => r.from),
    closed: ranges.flatMap((r) => (r.to && r.to <= to && !starts.has(r.to) ? [r.to] : [])),
    from: ranges[0].from,
    to: last && last <= to ? last : null,
  };
}

function portOf({ name }: Span) {
  const colon = name.lastIndexOf(":");

  return { address: name.slice(0, colon), port: Number(name.slice(colon + 1)) };
}

const lengthOf = (l: PortLife) => Date.parse(l.to!) - Date.parse(l.from);

// How many of the ports were there one after the other, without overlap.
function turns(lives: PortLife[]): number {
  let count = 0;
  let end = "";

  for (const l of lives.toSorted((a, b) => (a.to! < b.to! ? -1 : 1))) {
    if (l.from < end) continue;

    count += 1;
    end = l.to!;
  }

  return count;
}

// A program that doesn't choose its port, such as a DNS resolver with its
// outgoing UDP sockets, has another one in every list: each would be added and
// removed. Those of one known program on one address of a host are one change
// when three or more were there one after the other. Only ports that came once
// and went once in the window are in it: one that was there before, that is
// still open, that came back (a fixed port of a program that restarts) or that
// was open far longer than the others keeps changes of its own.
function rotatingPorts(rows: FactRange<"ports">[], from: string, to: string) {
  const apart = new Set<FactRange<"ports">>();
  const changes: Change[] = [];
  const high = Map.groupBy(
    rows.filter((r) => portOf(r).port >= EPHEMERAL_FROM),
    (r) => `${r.hostId}\x1f${r.id}`,
  );
  const groups = Map.groupBy(
    [...high.values()].filter(
      ([first, ...rest]) =>
        first.config.process && rest.every((r) => r.config.process === first.config.process),
    ),
    ([r]) => [r.hostId, "rotating", r.transport, portOf(r).address, r.config.process].join("\x1f"),
  );

  for (const [group, ports] of groups) {
    if (ports.length < TURNS) continue;

    const once = ports
      .map((p) => lifeOf(p, from, to))
      .filter((l) => l.to && l.closed.length === 1 && l.opened.length === 1)
      .filter((l) => l.opened[0] === l.from)
      .toSorted((a, b) => lengthOf(b) - lengthOf(a) || a.port - b.port);

    if (!once.length) continue;

    const usual = lengthOf(once[once.length >> 1]);
    const folded = once.filter((l) => lengthOf(l) <= usual * FAR_LONGER);

    if (turns(folded) < TURNS) continue;

    const times = sorted(folded.flatMap((l) => [...l.opened, ...l.closed]));
    const listed = folded.slice(0, PORTS_LISTED).map((l) => l.port);
    const [r] = folded[0].rows;
    const process = [r.config.process!];

    for (const l of folded) for (const row of l.rows) apart.add(row);

    changes.push({
      hostId: r.hostId,
      hostname: r.hostname,
      label: r.label,
      clusterId: r.clusterId,
      at: times.at(-1)!,
      firstAt: times[0],
      key: changeKey("ports", group),
      times: times.length,
      kind: "ports",
      change: "changed",
      name: portOf(r).address,
      transport: r.transport,
      count: null,
      ecosystem: null,
      architectures: null,
      group: null,
      running: null,
      differences: [{ field: "process", before: process, after: process }],
      unknown: [],
      ports: {
        total: folded.length,
        listed,
        notListed: folded.length - listed.length,
      },
    });
  }

  return { apart, changes };
}

export function factChanges<K extends FactKind>(
  kind: K,
  rows: FactRange<K>[],
  from: string,
  to: string,
): Change[] {
  const rotating =
    kind === "ports" ? rotatingPorts(rows as FactRange<"ports">[], from, to) : undefined;

  return [
    ...changesOf(
      kind,
      rows,
      from,
      to,
      factShape(kind),
      // A Swarm service that is created again has a new id.
      (r) => ({ key: kind === "swarm_services" ? r.name : r.id, name: r.name }),
      () => ({ group: null, running: null }),
      rotating?.apart as Set<FactRange<K>> | undefined,
    ),
    ...(rotating?.changes ?? []),
  ];
}

type Position = { at: string; key: string };

// Newest first, then by key.
export const newestFirst = (a: Position, b: Position) =>
  a.at === b.at ? (a.key < b.key ? 1 : a.key > b.key ? -1 : 0) : a.at < b.at ? 1 : -1;
