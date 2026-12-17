/// <reference types="bun" />

import { describe, expect, test } from "bun:test";

import {
  containerChanges,
  factChanges,
  newestFirst,
  type Change,
  type ContainerConfig,
  type ContainerRange,
  type FactConfigs,
  type FactKind,
  type FactRange,
} from "./changes";

// Minute n of one day.
const t = (n: number) =>
  `2026-10-02T${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}:00.000000Z`;
const OLD = "2026-01-01T00:00:00.000000Z";
const [FROM, TO] = [t(0), t(1439)];

type Over = Partial<Omit<ContainerRange, "config">> & { config?: Partial<ContainerConfig> };

function range(from: string, to: string | null, over: Over = {}): ContainerRange {
  return {
    hostId: "h1",
    hostname: "web-01",
    label: null,
    clusterId: null,
    transport: null,
    id: "c1",
    name: "web",
    composeProject: null,
    composeService: null,
    swarmService: null,
    state: "running",
    startedAt: null,
    baseline: false,
    from,
    to,
    ...over,
    config: {
      image: "acme/web:1",
      imageId: "sha256:one",
      ports: [],
      networks: ["bridge"],
      networkMode: "bridge",
      restartPolicy: "always",
      privileged: false,
      mounts: [],
      ...over.config,
    },
  };
}

const TWO = { image: "acme/web:2", imageId: "sha256:two" };
const port = (host_port: number) => ({
  host_ip: "0.0.0.0",
  host_port,
  container_port: 80,
  proto: "tcp",
});

// Oldest first: [change, times, the fields that differ].
const short = (found: Change[]) =>
  found
    .toSorted(newestFirst)
    .toReversed()
    .map((c) => [
      c.change,
      c.times,
      Object.fromEntries(c.differences.map((d) => [d.field, [d.before, d.after]])),
    ]);

const changes = (rows: ContainerRange[]) => short(containerChanges(rows, FROM, TO));

describe("containerChanges", () => {
  test("nothing for a container that stayed the same", () => {
    expect(changes([range(OLD, null)])).toEqual([]);
    // Such as a label, which no field shows.
    expect(changes([range(OLD, t(5)), range(t(5), null)])).toEqual([]);
  });

  test("a stop, a removal and the return of the same one are one item", () => {
    expect(
      changes([
        range(OLD, t(5)),
        range(t(5), t(10), { state: "exited" }),
        range(t(20), null, { id: "c2" }),
      ]),
    ).toEqual([["changed", 3, { state: [["running"], ["running"]] }]]);
  });

  test("starts and stops that end in a removal say removed", () => {
    expect(changes([range(OLD, t(5)), range(t(5), t(10), { state: "exited" })])).toEqual([
      [
        "removed",
        2,
        {
          image: [["acme/web:1"], []],
          image_id: [["sha256:one"], []],
          state: [["running"], []],
        },
      ],
    ]);
  });

  test("a real change splits the starts and stops around it", () => {
    expect(
      changes([
        range(OLD, t(1)),
        range(t(1), t(2), { state: "exited" }),
        range(t(2), t(3), { id: "c2", config: TWO }),
        range(t(3), t(4), { id: "c2", config: TWO, state: "exited" }),
        range(t(4), null, { id: "c2", config: TWO }),
      ]),
    ).toEqual([
      ["changed", 1, { state: [["running"], ["exited"]] }],
      [
        "changed",
        1,
        {
          image: [["acme/web:1"], ["acme/web:2"]],
          image_id: [["sha256:one"], ["sha256:two"]],
          state: [["exited"], ["running"]],
        },
      ],
      ["changed", 2, { state: [["running"], ["running"]] }],
    ]);
  });

  test("ports lost while stopped aren't a change; another port after it is", () => {
    const stopped = { state: "exited", config: { ports: [], networks: [] } };

    expect(
      changes([
        range(OLD, t(1), { config: { ports: [port(80)] } }),
        range(t(1), t(2), stopped),
        range(t(2), t(3), { config: { ports: [port(80)] } }),
        range(t(3), t(4), stopped),
        range(t(4), null, { config: { ports: [port(8080)] } }),
      ]),
    ).toEqual([
      ["changed", 3, { state: [["running"], ["exited"]] }],
      [
        "changed",
        1,
        {
          published_ports: [["0.0.0.0:80->80/tcp"], ["0.0.0.0:8080->80/tcp"]],
          state: [["exited"], ["running"]],
        },
      ],
    ]);
  });

  test("a port Docker picked at random doesn't split a restart loop", () => {
    const [item, ...rest] = changes([
      range(OLD, t(1), { config: { ports: [port(40001)] } }),
      range(t(1), t(2), { config: { ports: [port(40002)] } }),
      range(t(2), null, { config: { ports: [port(40003)] } }),
    ]);

    expect(rest).toEqual([]);
    expect(item.slice(0, 2)).toEqual(["changed", 2]);
  });

  test("details that become known aren't a change", () => {
    const unread = {
      ports: null,
      networkMode: null,
      restartPolicy: null,
      privileged: null,
      mounts: null,
    };

    expect(changes([range(OLD, t(1), { config: unread }), range(t(1), null)])).toEqual([]);
  });

  test("replicas are one group: a rolling update, and scaling up", () => {
    const replica = (n: number, from: string, to: string | null, config = {}) =>
      range(from, to, { id: `${n}${from}`, name: `web.${n}`, swarmService: "web", config });

    expect(
      changes([
        replica(1, OLD, t(1)),
        replica(2, OLD, t(1)),
        replica(1, t(1), null, TWO),
        replica(2, t(1), null, TWO),
      ]),
    ).toEqual([
      [
        "changed",
        1,
        {
          image: [["acme/web:1"], ["acme/web:2"]],
          image_id: [["sha256:one"], ["sha256:two"]],
          state: [["running"], ["running"]],
        },
      ],
    ]);
    expect(changes([replica(1, OLD, null), replica(2, t(1), null)])).toEqual([
      ["changed", 1, { state: [["running"], ["running"]], containers: [["1"], ["2"]] }],
    ]);
  });

  // The running containers of each item, oldest first.
  const running = (rows: ContainerRange[]) =>
    containerChanges(rows, FROM, TO)
      .toSorted(newestFirst)
      .toReversed()
      .map((c) => [c.change, c.times, c.running]);
  const task = (id: string, from: string, to: string | null, state = "running") =>
    range(from, to, { id, swarmService: "web", state });

  test("scaling up is one item with the running count before and after", () => {
    const rows = [task("a", OLD, null), task("b", OLD, null), task("c", t(1), null)];

    expect(running(rows)).toEqual([["changed", 1, { before: 2, after: 3, lowest: 2, highest: 3 }]]);
    expect(changes(rows)[0][2]).toEqual({
      state: [["running"], ["running"]],
      containers: [["2"], ["3"]],
    });
  });

  test("scaling up and back stays visible in the highest running count", () => {
    // An old stopped task goes at the first step, so the total stays 3.
    expect(
      running([
        task("a", OLD, null),
        task("b", OLD, null),
        task("old", OLD, t(1), "exited"),
        task("c", t(1), t(2)),
        task("c", t(2), null, "exited"),
      ]),
    ).toEqual([["changed", 2, { before: 2, after: 2, lowest: 2, highest: 3 }]]);
  });

  test("scaling down and back stays visible in the lowest running count", () => {
    expect(running([task("a", OLD, null), task("b", OLD, t(1)), task("c", t(2), null)])).toEqual([
      ["changed", 2, { before: 2, after: 2, lowest: 1, highest: 2 }],
    ]);
  });

  test("a plain restart loop is one item", () => {
    const loop = [OLD, t(1), t(2), t(3), t(4)].map((from, i, all) =>
      task("a", from, all[i + 1] ?? null, i % 2 ? "exited" : "running"),
    );

    expect(running(loop)).toEqual([["changed", 4, { before: 1, after: 1, lowest: 0, highest: 1 }]]);
  });

  test("a restart loop of one replica of two, its stopped tasks kept, is one item", () => {
    // Each cycle: the task stops, and a push later its replacement runs.
    const rows = [task("other", OLD, null), task("0", OLD, t(1))];

    for (let i = 1; i <= 4; i++)
      rows.push(
        task(`${i - 1}`, t(2 * i - 1), null, "exited"),
        task(`${i}`, t(2 * i), i < 4 ? t(2 * i + 1) : null),
      );

    expect(running(rows)).toEqual([["changed", 8, { before: 2, after: 2, lowest: 1, highest: 2 }]]);
  });

  test("a new image splits a run, and each item has its own counts", () => {
    const next = { swarmService: "web", config: TWO };

    expect(
      running([
        task("a", OLD, t(3)),
        task("b", t(1), t(2)),
        range(t(3), null, { ...next, id: "c" }),
        range(t(4), null, { ...next, id: "d" }),
      ]),
    ).toEqual([
      ["changed", 2, { before: 1, after: 1, lowest: 1, highest: 2 }],
      ["changed", 1, { before: 1, after: 1, lowest: 1, highest: 1 }],
      ["changed", 1, { before: 1, after: 2, lowest: 1, highest: 2 }],
    ]);
  });

  test("one replica of two that keeps stopping and starting is one item", () => {
    const other = range(OLD, null, { id: "b", swarmService: "web" });
    const loop = [OLD, t(1), t(2), t(3)].map((from, i, all) =>
      range(from, all[i + 1] ?? null, {
        id: "a",
        swarmService: "web",
        state: i % 2 ? "exited" : "running",
      }),
    );

    expect(changes([other, ...loop]).map((c) => c.slice(0, 2))).toEqual([["changed", 3]]);
  });

  test("a push that saw the container missing: removed, then added with the new image", () => {
    expect(
      changes([range(OLD, t(1)), range(t(2), null, { id: "c2", config: TWO })]).map((c) =>
        c.slice(0, 2),
      ),
    ).toEqual([
      ["removed", 1],
      ["added", 1],
    ]);
    expect(
      changes([range(OLD, t(1)), range(t(1), null, { id: "c2", config: TWO })]).map((c) =>
        c.slice(0, 2),
      ),
    ).toEqual([["changed", 1]]);
  });

  test("old tasks that Swarm keeps don't hide or repeat an update", () => {
    const task = { swarmService: "web" };

    expect(
      changes([
        range(OLD, null, {
          ...task,
          id: "a",
          state: "exited",
          config: { image: "acme/web:0", imageId: "zero" },
        }),
        range(OLD, t(1), { ...task, id: "b" }),
        range(t(1), null, { ...task, id: "b", state: "exited" }),
        range(t(1), null, { ...task, id: "c" }),
      ]),
    ).toEqual([
      [
        "changed",
        1,
        {
          state: [
            ["exited", "running"],
            ["exited", "running"],
          ],
          containers: [["2"], ["3"]],
        },
      ],
    ]);
  });

  test("the same name on two hosts, or as a service and a container, stays apart", () => {
    const rows = [
      range(OLD, t(1)),
      range(OLD, t(1), { hostId: "h2" }),
      range(OLD, t(1), { swarmService: "web" }),
      range(OLD, t(1), { composeService: "web", composeProject: "a" }),
      range(OLD, t(1), { composeService: "web", composeProject: "b" }),
    ];
    const found = containerChanges(rows, FROM, TO);

    expect(found.map((c) => c.change)).toEqual(Array(5).fill("removed"));
    expect(new Set(found.map((c) => c.key)).size).toBe(5);
  });

  test("a host's first list is one item, and what follows is compared with it", () => {
    expect(
      containerChanges(
        [
          range(t(1), t(5), { baseline: true }),
          range(t(1), null, { baseline: true, id: "c2", name: "db" }),
          range(t(5), null, { config: TWO }),
        ],
        FROM,
        TO,
      ).map((c) => [c.change, c.name, c.count]),
    ).toEqual([
      ["first_inventory", null, 2],
      ["changed", "web", null],
    ]);
  });

  test("a state the agent didn't report is unknown, not stopped", () => {
    expect(changes([range(OLD, t(1)), range(t(1), null, { state: null })])).toEqual([
      ["changed", 1, { state: [["running"], ["unknown"]] }],
    ]);
  });
});

const DEFAULTS: FactConfigs = {
  services: {
    state: "running",
    startMode: "auto",
    runAs: "root",
    dynamicUser: false,
    unreadable: false,
    binaryPath: "/usr/sbin/sshd",
    activatedBy: null,
    description: "OpenSSH",
  },
  ports: { process: "postgres" },
  users: {
    uid: 1000,
    gid: 1000,
    home: "/home/ada",
    shell: "/bin/bash",
    groups: ["ada"],
    loginShell: true,
    admin: false,
  },
  swarm_services: {
    image: "acme/api:1",
    mode: "replicated",
    replicas: 2,
    stack: "shop",
    ports: [],
  },
};

function fact<K extends FactKind>(
  kind: K,
  from: string,
  to: string | null,
  config: Partial<FactConfigs[K]> = {},
  over: Partial<Omit<FactRange<K>, "config">> = {},
): FactRange<K> {
  return {
    hostId: "h1",
    hostname: "web-01",
    label: null,
    clusterId: null,
    transport: null,
    id: "a",
    name: "a",
    baseline: false,
    from,
    to,
    ...over,
    config: { ...DEFAULTS[kind], ...config },
  };
}

const facts = <K extends FactKind>(kind: K, rows: FactRange<K>[]) =>
  short(factChanges(kind, rows, FROM, TO));

const KINDS: FactKind[] = ["services", "ports", "users", "swarm_services"];

describe("factChanges", () => {
  test.each(KINDS)("%s: added, removed, and back with the same settings", (kind) => {
    const added = factChanges(kind, [fact(kind, t(5), null)], FROM, TO);
    const removed = factChanges(kind, [fact(kind, OLD, t(5))], FROM, TO);

    expect(added).toMatchObject([{ kind, change: "added", times: 1, name: "a", running: null }]);
    expect(removed).toMatchObject([{ kind, change: "removed", times: 1, unknown: [] }]);
    // Every setting it had, on the side where it was there.
    expect(added[0].differences.every((d) => !d.before.length && d.after.length)).toBe(true);
    expect(removed[0].differences.every((d) => d.before.length && !d.after.length)).toBe(true);
    expect(added[0].differences.map((d) => d.field)).toEqual(
      removed[0].differences.map((d) => d.field),
    );
    expect(facts(kind, [fact(kind, OLD, t(5)), fact(kind, t(9), null)])).toEqual([
      ["changed", 2, kind === "services" ? { state: [["running"], ["running"]] } : {}],
    ]);
  });

  test.each(KINDS)("%s: a first list is one item, and what follows is compared", (kind) => {
    const first = { baseline: true };
    const rows = [
      ...Array.from({ length: 40 }, (_, i) =>
        fact(kind, t(5), null, {}, { ...first, id: `x${i}`, name: `x${i}` }),
      ),
      fact(kind, t(5), t(9), {}, first),
      fact(kind, t(20), null, {}, { id: "new", name: "new" }),
    ];

    expect(
      factChanges(kind, rows, FROM, TO)
        .toSorted(newestFirst)
        .map((c) => [c.change, c.name, c.count]),
    ).toEqual([
      ["added", "new", null],
      ["removed", "a", null],
      ["first_inventory", null, 41],
    ]);
  });

  test.each(KINDS)("%s: a detail no field shows isn't a change", (kind) => {
    expect(facts(kind, [fact(kind, OLD, t(5)), fact(kind, t(5), null)])).toEqual([]);
  });

  test("a service that starts and stops all day is one item, apart from a real change", () => {
    const flaps = Array.from({ length: 200 }, (_, i) =>
      fact("services", i ? t(i) : OLD, t(i + 1), { state: i % 2 ? "stopped" : "running" }),
    );

    expect(facts("services", [...flaps, fact("services", t(200), null)])).toEqual([
      ["changed", 200, { state: [["running"], ["running"]] }],
    ]);
    expect(
      facts("services", [
        ...flaps,
        fact("services", t(200), t(300), { runAs: "ada" }),
        fact("services", t(300), null, { runAs: "ada", state: "stopped" }),
      ]),
    ).toEqual([
      ["changed", 199, { state: [["running"], ["stopped"]] }],
      ["changed", 1, { state: [["stopped"], ["running"]], run_as: [["root"], ["ada"]] }],
      ["changed", 1, { state: [["running"], ["stopped"]] }],
    ]);
  });

  test("a service's settings: what isn't known isn't a change, nor none", () => {
    const of = (a: Partial<FactConfigs["services"]>, b: Partial<FactConfigs["services"]>) =>
      facts("services", [fact("services", OLD, t(5), a), fact("services", t(5), null, b)]).map(
        ([, , fields]) => fields as unknown,
      );
    const state = [["running"], ["running"]];

    expect(of({}, { state: null })).toEqual([]);
    expect(of({}, { state: "odd" })).toEqual([]);
    expect(of({}, { startMode: "", runAs: "", unreadable: true, description: null })).toEqual([]);
    expect(of({ startMode: "disabled" }, {})).toEqual([
      { state, start_mode: [["disabled"], ["auto"]] },
    ]);
    expect(of({}, { runAs: "", dynamicUser: true })).toEqual([
      { state, run_as: [["root"], []], dynamic_user: [["false"], ["true"]] },
    ]);
    // Nobody looks for the trigger of a service that starts at boot.
    expect(of({ startMode: "manual", activatedBy: "a.socket" }, {})).toEqual([
      { state, start_mode: [["manual"], ["auto"]] },
    ]);
    expect(of({ startMode: "manual", activatedBy: "a.socket" }, { startMode: "static" })).toEqual([
      { state, start_mode: [["manual"], ["static"]], activated_by: [["a.socket"], []] },
    ]);
    expect(of({}, { startMode: "masked", runAs: "", binaryPath: null, description: null })).toEqual(
      [{ state, start_mode: [["auto"], ["masked"]], run_as: [["root"], []] }],
    );
  });

  test("a state that wasn't known for a while is compared with the last known one", () => {
    const rows = [
      fact("services", OLD, t(5)),
      fact("services", t(5), t(9), { state: null }),
      fact("services", t(9), null, { state: "stopped" }),
    ];

    expect(facts("services", rows)).toEqual([
      ["changed", 1, { state: [["running"], ["stopped"]] }],
    ]);
  });

  test("what isn't known of something added or removed is named", () => {
    const unknown = <K extends FactKind>(kind: K, config: Partial<FactConfigs[K]>) =>
      factChanges(kind, [fact(kind, t(5), null, config)], FROM, TO)[0].unknown;

    expect(unknown("ports", { process: null })).toEqual(["process"]);
    expect(unknown("swarm_services", { image: null, replicas: null })).toEqual(["image"]);
    expect(
      unknown("services", {
        state: null,
        startMode: "",
        runAs: "",
        binaryPath: null,
        unreadable: true,
      }),
    ).toEqual(["state", "start_mode", "run_as", "binary_path"]);
    // Known to have none.
    expect(unknown("services", { runAs: null, dynamicUser: true, binaryPath: null })).toEqual([]);
    expect(
      factChanges("ports", [fact("ports", OLD, t(5), { process: null })], FROM, TO)[0].unknown,
    ).toEqual(["process"]);
  });

  test("ports: another process is a change; one that can't be read isn't", () => {
    expect(
      facts("ports", [
        fact("ports", OLD, t(5)),
        fact("ports", t(5), t(9), { process: null }),
        fact("ports", t(9), t(12)),
        fact("ports", t(12), null, { process: "nc" }),
      ]),
    ).toEqual([["changed", 1, { process: [["postgres"], ["nc"]] }]]);
  });

  describe("ports that change each time", () => {
    const high = (
      port: number,
      from: string,
      to: string | null,
      process: string | null = "dns",
      over: Partial<FactRange<"ports">> = {},
      addr = "0.0.0.0",
    ) =>
      fact(
        "ports",
        from,
        to,
        { process },
        {
          transport: "udp",
          id: `udp ${addr}:${port}`,
          name: `${addr}:${port}`,
          ...over,
        },
      );
    // Another port at every push, the first one from before the window.
    const rotating = (n: number, ...rest: [(string | null)?, object?, string?]) =>
      Array.from({ length: n + 1 }, (_, i) =>
        high(40000 + i, i ? t(i * 5) : OLD, i < n ? t(i * 5 + 5) : null, ...rest),
      );
    const found = (rows: FactRange<"ports">[]) =>
      factChanges("ports", rows, FROM, TO)
        .toSorted((a, b) => (a.at + a.name < b.at + b.name ? -1 : 1))
        .map((c) => [c.change, c.name, c.times]);

    test("are one item with a count, apart from the first and the one still open", () => {
      const all = factChanges("ports", rotating(5), FROM, TO);

      expect(found(rotating(5))).toEqual([
        ["removed", "0.0.0.0:40000", 1],
        ["changed", "0.0.0.0", 5],
        ["added", "0.0.0.0:40005", 1],
      ]);
      expect(all.find((c) => c.ports)).toMatchObject({
        transport: "udp",
        firstAt: t(5),
        at: t(25),
        differences: [{ field: "process", before: ["dns"], after: ["dns"] }],
        unknown: [],
        ports: { total: 4, listed: [40001, 40002, 40003, 40004], notListed: 0 },
      });

      const many = factChanges("ports", rotating(50), FROM, TO).find((c) => c.ports)!;

      expect(many.ports).toMatchObject({ total: 49, notListed: 39 });
      expect(many.ports!.listed).toHaveLength(10);
    });

    test("with moments in between without one", () => {
      const rows = [1, 2, 3].map((i) => high(40000 + i, t(i * 10), t(i * 10 + 5)));

      expect(factChanges("ports", rows, FROM, TO)).toMatchObject([
        { change: "changed", times: 6, ports: { total: 3 } },
      ]);
    });

    test("not the fixed ports of a program that restarts", () => {
      const each = (spans: [string, string | null][]) =>
        [50051, 50052].flatMap((port) => spans.map(([a, b]) => high(port, a, b)));

      // New in the window and still open, with a list while it was down, twice.
      expect(
        found(
          each([
            [t(5), t(10)],
            [t(12), t(20)],
            [t(22), null],
          ]),
        ),
      ).toEqual([
        ["added", "0.0.0.0:50051", 1],
        ["added", "0.0.0.0:50052", 1],
        ["changed", "0.0.0.0:50051", 4],
        ["changed", "0.0.0.0:50052", 4],
      ]);
      // There before, and closed at the end.
      expect(
        found(
          each([
            [OLD, t(10)],
            [t(12), t(20)],
            [t(22), t(30)],
          ]),
        ),
      ).toEqual([
        ["removed", "0.0.0.0:50051", 5],
        ["removed", "0.0.0.0:50052", 5],
      ]);
      // Next to ports that do change each time.
      expect(
        found([
          ...rotating(5),
          ...each([
            [t(7), t(12)],
            [t(14), null],
          ]),
        ]),
      ).toHaveLength(7);
    });

    test("not one that is open, however many are", () => {
      const open = Array.from({ length: 12 }, (_, i) => high(50000 + i, t(26), null));

      expect(
        found([...rotating(5), ...open]).filter(([, name]) => `${name}`.includes(":500")),
      ).toHaveLength(12);
    });

    test("not one that was open far longer than the others", () => {
      const rows = [1, 2, 3, 4].map((i) => high(40000 + i, t(i), t(i + 1)));

      expect(found([...rows, high(50000, t(6), t(40))])).toEqual([
        ["changed", "0.0.0.0", 5],
        ["added", "0.0.0.0:50000", 1],
        ["removed", "0.0.0.0:50000", 1],
      ]);
    });

    test("one that comes, goes or is replaced once keeps its number", () => {
      expect(found([high(40000, t(5), null)])).toEqual([["added", "0.0.0.0:40000", 1]]);
      expect(found([high(40000, OLD, t(5))])).toEqual([["removed", "0.0.0.0:40000", 1]]);
      expect(found([high(40000, OLD, t(5)), high(40001, t(5), null)])).toEqual([
        ["removed", "0.0.0.0:40000", 1],
        ["added", "0.0.0.0:40001", 1],
      ]);
      // Several that came apart and stay, or all went together.
      expect(found([1, 2, 3].map((i) => high(40000 + i, t(i), null)))).toHaveLength(3);
      expect(found([1, 2, 3].map((i) => high(40000 + i, t(i), t(9))))).toHaveLength(6);
    });

    test("one that stays while the others come and go keeps its own item", () => {
      const rows = [...rotating(5), high(50000, t(6), null), high(50001, OLD, t(17))];

      expect(found(rows)).toEqual([
        ["removed", "0.0.0.0:40000", 1],
        ["added", "0.0.0.0:50000", 1],
        ["removed", "0.0.0.0:50001", 1],
        ...found(rotating(5)).slice(1),
      ]);
    });

    test("only of one known process, on one host, transport and address", () => {
      expect(found(rotating(5, null))).toHaveLength(10);
      // A process that wasn't always known.
      expect(found([high(50000, t(1), t(2)), high(50000, t(2), t(3), null), ...rotating(5)]))
        // Its own two, next to the folded one.
        .toEqual([
          ["added", "0.0.0.0:50000", 1],
          ["removed", "0.0.0.0:50000", 1],
          ...found(rotating(5)),
        ]);
      // Below the range programs get a port from.
      expect(found([1, 2, 3].map((i) => high(32764 + i, t(i * 5), t(i * 5 + 5))))).toHaveLength(6);

      const apart = [
        rotating(5),
        rotating(5, "mdns"),
        rotating(5, "dns", { hostId: "h2" }),
        rotating(5, "dns", { transport: "tcp" }),
        rotating(5, "dns", {}, "[::]"),
      ].map((rows, n) => rows.map((r) => ({ ...r, id: `${n} ${r.id}` })));
      const all = factChanges("ports", apart.flat(), FROM, TO);

      expect(all.flatMap((c) => c.ports?.total ?? [])).toEqual([4, 4, 4, 4, 4]);
      expect(new Set(all.map((c) => c.key)).size).toBe(15);

      // Two replacements, of two processes: none changes each time.
      expect(
        found([
          high(40000, OLD, t(5)),
          high(40001, t(5), null),
          high(41000, OLD, t(9), "mdns"),
          high(41001, t(9), null, "mdns"),
        ]),
      ).toHaveLength(4);
    });

    test("still count in the first list", () => {
      const rows = rotating(5).map((r, i) => (i ? r : { ...r, from: t(1), baseline: true }));

      expect(found([...rows, high(45000, t(1), null, "web", { baseline: true })])).toEqual([
        ["first_inventory", null, 1],
        ...found(rotating(5)),
      ]);
      expect(factChanges("ports", rows, FROM, TO)[0].count).toBe(1);
    });
  });

  test("another service under an old name shows nothing of the old one", () => {
    const unreadable = {
      state: null,
      startMode: "",
      runAs: "",
      binaryPath: "/opt/other",
      description: null,
      unreadable: true,
    };
    const rows = [fact("services", OLD, t(5)), fact("services", t(9), t(20), unreadable)];
    const [, added, removed] = factChanges("services", rows, FROM, TO).toSorted((a, b) =>
      a.at < b.at ? -1 : 1,
    );
    const unknown = ["state", "start_mode", "run_as"];

    expect(added).toMatchObject({
      change: "added",
      differences: [{ field: "binary_path", before: [], after: ["/opt/other"] }],
      unknown,
    });
    expect(removed).toMatchObject({
      change: "removed",
      differences: [{ field: "binary_path", before: ["/opt/other"], after: [] }],
      unknown,
    });
  });

  test("ports: TCP and UDP have a first list each", () => {
    const first = { baseline: true };
    const found = factChanges(
      "ports",
      [
        fact("ports", t(5), null, {}, { ...first, transport: "tcp", id: "1" }),
        fact("ports", t(5), null, {}, { ...first, transport: "tcp", id: "2" }),
        fact("ports", t(5), null, {}, { ...first, transport: "udp", id: "3" }),
      ],
      FROM,
      TO,
    );

    expect(found.map((c) => [c.change, c.transport, c.count])).toEqual([
      ["first_inventory", "tcp", 2],
      ["first_inventory", "udp", 1],
    ]);
    expect(new Set(found.map((c) => c.key)).size).toBe(2);
  });

  test("users: groups, admin, and settings known to be empty", () => {
    expect(
      facts("users", [
        fact("users", OLD, t(5)),
        fact("users", t(5), null, { groups: ["sudo", "ada"], admin: true, shell: null }),
      ]),
    ).toEqual([
      [
        "changed",
        1,
        {
          shell: [["/bin/bash"], []],
          groups: [["ada"], ["ada", "sudo"]],
          admin: [["false"], ["true"]],
        },
      ],
    ]);
  });

  test("Swarm services: by name, so one created again is a change, in each Swarm apart", () => {
    const of = (clusterId: string) => ({ hostId: null, hostname: null, clusterId, name: "api" });
    const ports = [
      { published: 8080, target: 80, proto: "tcp", publish_mode: "ingress" },
      { target: 53, proto: "udp", publish_mode: "host" },
    ];
    const found = factChanges(
      "swarm_services",
      [
        fact("swarm_services", OLD, t(5), {}, { ...of("s1"), id: "1" }),
        fact("swarm_services", t(5), null, { image: "acme/api:2" }, { ...of("s1"), id: "2" }),
        fact("swarm_services", OLD, t(9), {}, { ...of("s2"), id: "3" }),
        fact("swarm_services", t(9), null, { replicas: 5, ports }, { ...of("s2"), id: "3" }),
      ],
      FROM,
      TO,
    );

    expect(found).toMatchObject([
      { hostId: null, clusterId: "s1", name: "api" },
      { hostId: null, clusterId: "s2", name: "api" },
    ]);
    expect(short(found)).toEqual([
      ["changed", 1, { image: [["acme/api:1"], ["acme/api:2"]] }],
      [
        "changed",
        1,
        {
          replicas: [["2"], ["5"]],
          published_ports: [[], ["53/udp (host, no fixed port)", "8080->80/tcp (ingress)"]],
        },
      ],
    ]);
  });

  test("a Swarm service listed under its old and new id goes by the new one", () => {
    const both = [
      fact("swarm_services", OLD, null, {}, { id: "1" }),
      fact("swarm_services", t(5), null, { image: "acme/api:2" }, { id: "2" }),
    ];

    expect(facts("swarm_services", both)).toEqual([
      ["changed", 1, { image: [["acme/api:1"], ["acme/api:2"]] }],
    ]);
  });
});
