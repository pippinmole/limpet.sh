/// <reference types="bun" />

import { describe, expect, test } from "bun:test";
import * as z from "zod";

import type { ServiceListRow, ServicesQuery } from "@/lib/queries-services";

import type { GapReason } from "../data-status";
import {
  BASE,
  expectHostErrors,
  fakeDataStatus,
  fakeResolveHost,
  HOST,
  resultText,
  testCtx,
  testDeps,
  WORKSPACE,
} from "../test-utils";
import { servicesTool } from "./services";

function row(over: Partial<ServiceListRow> = {}): ServiceListRow {
  return {
    hostId: "h1",
    hostname: "web-01",
    label: null,
    name: "nginx.service",
    displayName: "A high performance web server",
    state: "running",
    startMode: "auto",
    runAs: "root",
    dynamicUser: false,
    unitFileUnreadable: false,
    binaryPath: "/usr/sbin/nginx",
    activatedBy: null,
    firstSeenAt: "2026-10-01T00:00:00.000Z",
    ...over,
  };
}

function fakes(
  rows: ServiceListRow[] = [],
  {
    gap,
    gapHost = "h1",
    unknown = {},
  }: {
    gap?: GapReason;
    gapHost?: string;
    unknown?: { state?: number; startMode?: number; runAs?: number };
  } = {},
) {
  const calls: ServicesQuery[] = [];
  const status = fakeDataStatus(gap, gapHost, null);

  return {
    calls,
    status,
    deps: {
      getHostDataStatus: status.getHostDataStatus,
      resolveHost: fakeResolveHost,
      getServices: async (ws: string, q: ServicesQuery) => {
        expect(ws).toBe(WORKSPACE);
        calls.push(q);

        return {
          rows: rows.slice(0, q.limit),
          total: rows.length,
          unknownState: unknown.state ?? 0,
          unknownStartMode: unknown.startMode ?? 0,
          unknownRunAs: unknown.runAs ?? 0,
        };
      },
    },
  };
}

type Item = Record<string, any>;
type Out = {
  services: Item[];
  total: number;
  unknown_matches: { state: number; start_mode: number; run_as: number };
  next_cursor: string | null;
};

async function call(args: unknown, f = fakes()) {
  const { deps } = testDeps();
  const res = await servicesTool(f.deps).call(args, testCtx, deps);

  return { res, out: res.structuredContent as Out | undefined, f };
}

describe("list_services", () => {
  test("a service: host, state, start mode, user, program and trigger", async () => {
    const { out, res, f } = await call(
      { limit: 5 },
      fakes([row({ activatedBy: "nginx.socket", runAs: "www-data" })]),
    );

    expect(f.calls).toEqual([
      {
        hostId: null,
        query: null,
        state: null,
        startMode: null,
        runAs: null,
        limit: 5,
        offset: 0,
      },
    ]);
    expect(f.status.asked[0]).toEqual([["services:systemd"], null]);
    expect(out!.services[0]).toMatchObject({
      host: { id: "h1", hostname: "web-01", dashboard_url: `${BASE}/dashboard/acme/hosts/h1` },
      name: { text: "nginx.service" },
      description: { text: "A high performance web server" },
      state: "running",
      start_mode: "auto",
      run_as: { text: "www-data" },
      dynamic_user: false,
      unit_file_unreadable: false,
      binary_path: { text: "/usr/sbin/nginx" },
      activated_by: { text: "nginx.socket" },
      first_seen_at: "2026-10-01T00:00:00.000Z",
      missing_data: [],
      dashboard_url: `${BASE}/dashboard/acme/hosts/h1/services`,
    });
    expect(resultText(res)).toContain(
      '- "nginx.service" on web-01: running, start mode auto, runs as "www-data"',
    );
    expect(resultText(res)).toContain('activated by: "nginx.socket"');
  });

  test("an unknown state, start mode or user is null, never stopped or root", async () => {
    const { out, res } = await call(
      {},
      fakes([row({ state: null, startMode: null, runAs: null, unitFileUnreadable: true })]),
    );
    const s = out!.services[0];

    expect(s).toMatchObject({
      state: null,
      start_mode: null,
      run_as: null,
      dynamic_user: false,
      unit_file_unreadable: true,
    });
    const line = resultText(res)
      .split("\n")
      .find((l) => l.startsWith('- "nginx.service"'))!;

    expect(line).toContain("state unknown, start mode unknown, runs as unknown");
    expect(line).not.toContain("stopped");
    expect(line).not.toContain("root");
    expect(resultText(res)).toContain("a unit file the agent couldn't read");
  });

  test("a DynamicUser service has no user name, and is not called root or unknown", async () => {
    const { out, res } = await call({}, fakes([row({ runAs: null, dynamicUser: true })]));

    expect(out!.services[0]).toMatchObject({ run_as: null, dynamic_user: true });
    expect(resultText(res)).toContain("runs as a dynamic user");
    expect(resultText(res)).not.toContain("runs as unknown");
  });

  test("the text says that a failed service reads as stopped", async () => {
    const { res } = await call({}, fakes([row({ state: "stopped" })]));

    expect(resultText(res)).toContain("limpet.sh can't tell a failed service from a stopped one");
  });

  test("filters are passed on, a host through the resolver", async () => {
    const { f, out } = await call(
      {
        host: "web-01",
        query: "ssh",
        state: "stopped",
        start_mode: "manual",
        run_as: "root",
        limit: 3,
      },
      fakes([]),
    );

    expect(f.calls).toEqual([
      {
        hostId: HOST.id,
        query: "ssh",
        state: "stopped",
        startMode: "manual",
        runAs: "root",
        limit: 3,
        offset: 0,
      },
    ]);
    expect(f.status.asked[0][1]).toEqual([HOST.id]);
    expect(out).toMatchObject({ total: 0, next_cursor: null });
  });

  test("a bad state, start mode or empty user is refused", async () => {
    expect((await call({ state: "failed" })).res.isError).toBe(true);
    expect((await call({ start_mode: "onboot" })).res.isError).toBe(true);
    expect((await call({ run_as: "" })).res.isError).toBe(true);
  });

  test("an unknown or ambiguous host is an error", async () => {
    await expectHostErrors(async (host) => (await call({ host })).res);
  });

  test("services whose state, start mode or user is unknown are counted, not dropped", async () => {
    const f = fakes([], { unknown: { state: 2, startMode: 1, runAs: 3 } });
    const { out, res } = await call({ state: "running", start_mode: "auto", run_as: "root" }, f);

    expect(out!.unknown_matches).toEqual({ state: 2, start_mode: 1, run_as: 3 });
    expect(resultText(res)).toContain("No services are known to match");
    expect(resultText(res)).toContain(
      "2 services may match the other filters: their state is unknown (other filtered values may be too), so they are not counted.",
    );
    expect(resultText(res)).toContain(
      "1 service may match the other filters: its start mode is unknown (other filtered values may be too), so it is not counted.",
    );
    expect(resultText(res)).toContain(
      "3 services may match the other filters: their user is unknown (other filtered values may be too), so they are not counted.",
    );
    expect(resultText(res)).not.toMatch(/^No services match/m);
  });

  test("unknown counts are shown after a list too", async () => {
    const { res } = await call({ run_as: "root" }, fakes([row()], { unknown: { runAs: 3 } }));

    expect(resultText(res)).toContain("3 more services");
  });

  test("an empty list with a gap is not 'no services'", async () => {
    const { res } = await call({}, fakes([], { gap: "stale" }));

    expect(resultText(res)).toContain("Missing or out-of-date data");
    expect(resultText(res)).toContain("No services match in the data limpet.sh has");
    expect(resultText(res)).not.toMatch(/^No services match \(/m);
  });

  test("a host with a gap names it on the row", async () => {
    const { out, res } = await call({}, fakes([row()], { gap: "incomplete" }));

    expect(out!.services[0].missing_data).toEqual([
      { source: "services:systemd", reason: "incomplete", last_confirmed_at: null },
    ]);
    expect(resultText(res)).toContain("this host's services data: services:systemd incomplete");
  });

  test("the next page is offered", async () => {
    const rows = [row({ name: "a.service" }), row({ name: "b.service" })];
    const { out, res } = await call({ limit: 1 }, fakes(rows));

    expect(out!.services).toHaveLength(1);
    expect(out!.next_cursor).not.toBeNull();
    expect(resultText(res)).toContain("cursor");
  });
});

describe("list_services: triggers, masked units and the footer", () => {
  test("a boot-enabled service's trigger is not checked, so it is not 'no trigger found'", async () => {
    const { res } = await call({}, fakes([row({ startMode: "auto", activatedBy: null })]));
    const text = resultText(res);

    expect(text).toContain("activated by: not checked (it starts at boot)");
    expect(text).not.toContain("no trigger found");
  });

  test("a masked, unreadable or gap-host service with no trigger is unknown, not 'no trigger found'", async () => {
    const masked = await call({}, fakes([row({ startMode: "masked", activatedBy: null })]));
    const unreadable = await call(
      {},
      fakes([row({ startMode: null, activatedBy: null, unitFileUnreadable: true })]),
    );
    const gap = await call(
      {},
      fakes([row({ startMode: "disabled", activatedBy: null })], { gap: "incomplete" }),
    );

    for (const { res } of [masked, unreadable, gap]) {
      expect(resultText(res)).toContain("activated by: unknown");
      expect(resultText(res)).not.toContain("no trigger found");
    }
  });

  test("a disabled or manual service with no trigger says none was found", async () => {
    const { res } = await call({}, fakes([row({ startMode: "disabled", activatedBy: null })]));

    expect(resultText(res)).toContain("activated by: no trigger found");
  });

  test("a masked service has no user, and is not called unknown", async () => {
    const { res } = await call(
      {},
      fakes([row({ startMode: "masked", runAs: null, state: "stopped" })]),
    );
    const line = resultText(res)
      .split("\n")
      .find((l) => l.startsWith('- "nginx.service"'))!;

    expect(line).toContain("runs as nothing (masked)");
    expect(line).not.toContain("runs as unknown");
  });

  test("the footer says gap hosts keep their last values read, not that they become unknown", async () => {
    const { res } = await call({}, fakes([row()], { gap: "stale" }));
    const text = resultText(res);

    expect(text).toContain("the last ones read");
    expect(text).not.toContain("out of date or incomplete becomes");
  });
});

describe("list_services: wording of masked units and unknown counts", () => {
  test("a masked service has no program, and says so: none, not unknown", async () => {
    const { res } = await call(
      {},
      fakes([row({ startMode: "masked", binaryPath: null, runAs: null })]),
    );
    const text = resultText(res);

    expect(text).toContain("program: none (masked)");
    expect(text).not.toContain("program: unknown");
  });

  test("a service unknown on two filters is said to 'may match', with the other values unknown too", async () => {
    const f = fakes([], { unknown: { startMode: 1 } });
    const { res } = await call({ start_mode: "disabled", run_as: "root" }, f);

    expect(resultText(res)).toContain(
      "1 service may match the other filters: its start mode is unknown (other filtered values may be too), so it is not counted.",
    );
    expect(resultText(res)).not.toMatch(/match the other filters, but/);
  });

  test("the schema says masked units have no user or program, and each unknown service is counted once", () => {
    const tool = servicesTool();
    const input = z.toJSONSchema(tool.input) as any;
    const output = z.toJSONSchema(tool.output) as any;
    const counts = output.properties.unknown_matches;

    expect(input.properties.run_as.description).toContain("masked");
    expect(counts.description).toContain("counted once");
    expect(counts.description).toContain("state, start mode, user");
    expect(counts.properties.run_as.description).toContain("masked");
    expect(counts.properties.state.description).toContain("may match");
    expect(output.properties.services.items.properties.binary_path.description).toContain("masked");
  });
});
