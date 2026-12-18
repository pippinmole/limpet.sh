/// <reference types="bun" />

import { describe, expect, test } from "bun:test";

import {
  containerChanges,
  newestFirst,
  type ContainerConfig,
  type ContainerRange,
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
const changes = (rows: ContainerRange[]) =>
  containerChanges(rows, FROM, TO)
    .toSorted(newestFirst)
    .toReversed()
    .map((c) => [
      c.change,
      c.times,
      Object.fromEntries(c.differences.map((d) => [d.field, [d.before, d.after]])),
    ]);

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
