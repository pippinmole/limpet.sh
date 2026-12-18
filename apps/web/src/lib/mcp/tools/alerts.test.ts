/// <reference types="bun" />

import { describe, expect, test } from "bun:test";

import { RESOLVED_REASON_LABEL } from "@/lib/alerts-table";
import type { AlertListQuery, AlertListRow, AlertRuleSummary } from "@/lib/queries-alerts";

import { ALERT_SOURCES, IMAGE_USE_SOURCES } from "../data-status";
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
import { alertsTool, RESOLVED_REASONS, RULES_LISTED } from "./alerts";

function row(over: Partial<AlertListRow> = {}): AlertListRow {
  return {
    id: "a1",
    state: "firing",
    title: "Port 22/tcp is listening",
    subject: "22/tcp",
    property: "listening_port",
    ruleId: "r1",
    ruleName: "SSH listening (port 22)",
    hostId: "h1",
    hostname: "web-01",
    label: null,
    hostArchived: false,
    firedAt: "2026-12-01T10:00:00.000Z",
    resolvedAt: null,
    resolvedReason: null,
    details: { addresses: ["0.0.0.0"], processes: ["sshd"] },
    ...over,
  };
}

function rule(over: Partial<AlertRuleSummary> = {}): AlertRuleSummary {
  return {
    id: "r1",
    name: "SSH listening (port 22)",
    enabled: true,
    condition: {
      property: "listening_port",
      operator: "in",
      value: [22],
      options: { bind: "non_loopback", protocol: "tcp" },
    },
    allHosts: true,
    hosts: [],
    missingHosts: 0,
    firing: 1,
    ...over,
  };
}

function fakes(
  rows: AlertListRow[] = [],
  {
    rules = [],
    gap,
    gapHost = "h1",
  }: {
    rules?: AlertRuleSummary[];
    gap?: Parameters<typeof fakeDataStatus>[0];
    gapHost?: string;
  } = {},
) {
  const calls: AlertListQuery[] = [];
  const status = fakeDataStatus(gap, gapHost, null);

  return {
    calls,
    status,
    deps: {
      getDataStatus: status.getDataStatus,
      getHostDataStatus: status.getHostDataStatus,
      resolveHost: fakeResolveHost,
      countUnassessedImages: async (_ws: string, _host: string | null) => 0,
      getAlertRuleSummaries: async (ws: string) => {
        expect(ws).toBe(WORKSPACE);

        return rules;
      },
      getAlertList: async (ws: string, q: AlertListQuery) => {
        expect(ws).toBe(WORKSPACE);
        calls.push(q);

        return { rows: rows.slice(q.offset, q.offset + q.limit), total: rows.length };
      },
    },
  };
}

type Out = Record<string, any>;

async function call(args: unknown, f = fakes()) {
  const { deps } = testDeps();
  const res = await alertsTool(f.deps).call(args, testCtx, deps);

  return { res, out: res.structuredContent as Out | undefined, f };
}

describe("list_alerts", () => {
  test("an alert: title, subject, host, rule, when it fired, and its details", async () => {
    const { out, res } = await call({}, fakes([row()]));

    expect(out!.alerts[0]).toMatchObject({
      id: "a1",
      state: "firing",
      title: { untrusted: true, text: "Port 22/tcp is listening" },
      subject: { text: "22/tcp" },
      property: "listening_port",
      rule: { id: "r1", name: "SSH listening (port 22)", deleted: false },
      host: { id: "h1", hostname: "web-01", archived: false },
      fired_at: "2026-12-01T10:00:00.000Z",
      resolved_at: null,
      resolved_reason: null,
      detail: { text: "on 0.0.0.0 (sshd)" },
      missing_data: [],
    });
    expect(resultText(res)).toContain('- "Port 22/tcp is listening" on web-01: firing');
    expect(resultText(res)).toContain("still firing");
  });

  test("an alert on an archived host is listed and marked archived", async () => {
    const { out, res } = await call(
      {},
      fakes([
        row({
          id: "a2",
          hostArchived: true,
          state: "resolved",
          resolvedAt: "2026-12-05T00:00:00.000Z",
          resolvedReason: "host_archived",
        }),
      ]),
    );

    expect(out!.alerts[0].host.archived).toBe(true);
    expect(resultText(res)).toContain("on web-01 (archived)");
    expect(resultText(res)).toContain("because: Host archived");
  });

  test("a resolved alert says why it resolved, with each reason's label", async () => {
    const reasons = RESOLVED_REASONS.map((reason, i) =>
      row({
        id: `r-${i}`,
        state: "resolved",
        resolvedAt: "2026-12-05T00:00:00.000Z",
        resolvedReason: reason,
      }),
    );
    const { out, res } = await call({}, fakes(reasons));

    expect(out!.alerts.map((a: Out) => a.resolved_reason)).toEqual([...RESOLVED_REASONS]);

    for (const reason of RESOLVED_REASONS)
      expect(resultText(res)).toContain(`because: ${RESOLVED_REASON_LABEL[reason]}`);
  });

  test("an alert whose rule was deleted keeps its rule name and says so", async () => {
    const { out, res } = await call(
      {},
      fakes([
        row({
          ruleId: null,
          ruleName: "Old rule",
          state: "resolved",
          resolvedAt: "2026-12-05T00:00:00.000Z",
          resolvedReason: "rule_deleted",
        }),
      ]),
    );

    expect(out!.alerts[0].rule).toEqual({ id: null, name: "Old rule", deleted: true });
    expect(resultText(res)).toContain('rule "Old rule" (rule deleted)');
  });

  test("the filters are passed on, and the host through the resolver", async () => {
    const { f } = await call(
      { host: "web-01", state: "resolved", query: "ssh", limit: 3 },
      fakes([]),
    );

    expect(f.calls).toEqual([
      { hostId: HOST.id, state: "resolved", query: "ssh", limit: 3, offset: 0 },
    ]);
    expect(f.status.asked[0][1]).toEqual([HOST.id]);
  });

  test("no alerts with a host's data missing says so, and doesn't say nothing is wrong", async () => {
    const { res, out } = await call({}, fakes([], { gap: "stale", gapHost: "h1" }));

    expect(out).toMatchObject({ total: 0, alerts: [] });
    expect(resultText(res)).toContain("Missing or out-of-date data");
    expect(resultText(res)).toContain("- An alert may be missing here");
    expect(resultText(res)).not.toMatch(/^No alerts match \(/m);
  });

  test("no alerts and no gaps says there are none", async () => {
    const { res } = await call({}, fakes([]));

    expect(resultText(res)).toContain(`No alerts match (${BASE}/dashboard/acme/alerts).`);
  });

  test("an alert's missing data is that of its own host, archived or not", async () => {
    const { out } = await call({}, fakes([row()], { gap: "stale", gapHost: "h1" }));

    expect(out!.alerts[0].missing_data).toContainEqual(
      expect.objectContaining({ source: "listeners:tcp", reason: "stale" }),
    );
  });

  test("a rule reads as a sentence, disabled ones too, with its scope and firing count", async () => {
    const { res, out } = await call(
      {},
      fakes([], {
        rules: [
          rule(),
          rule({
            id: "r2",
            name: "Reboot",
            enabled: false,
            condition: { property: "reboot_required", operator: "is_true" },
            allHosts: false,
            hosts: [{ id: "h1", hostname: "web-01", label: "eu", archived: true }],
            missingHosts: 1,
            firing: 0,
          }),
        ],
      }),
    );

    expect(out!.rules).toHaveLength(2);
    expect(out!.rules[1]).toMatchObject({
      id: "r2",
      enabled: false,
      all_hosts: false,
      missing_hosts: 1,
      firing: 0,
      hosts: [{ id: "h1", hostname: "web-01", archived: true }],
    });
    expect(resultText(res)).toContain(
      '- "SSH listening (port 22)" (enabled): Listening port is one of 22',
    );
    expect(resultText(res)).toContain("on all hosts; 1 firing.");
    expect(resultText(res)).toContain(
      '- "Reboot" (disabled): Reboot required is required, on web-01 (eu) (archived), 1 host that no longer exists; 0 firing.',
    );
  });

  test("the rule's output has only the fields it names, so no channel can appear", async () => {
    const { out } = await call({}, fakes([], { rules: [rule()] }));

    expect(Object.keys(out!.rules[0]).sort()).toEqual(
      [
        "all_hosts",
        "condition",
        "dashboard_url",
        "enabled",
        "firing",
        "hosts",
        "id",
        "missing_hosts",
        "name",
      ].sort(),
    );
  });

  test("with every rule disabled, it says no alert can fire", async () => {
    const { res } = await call({}, fakes([], { rules: [rule({ enabled: false })] }));

    expect(resultText(res)).toContain("No alert rule is enabled, so no new alert can fire.");
  });

  test("with no rules at all, it says no alert can fire", async () => {
    const { res } = await call({}, fakes([]));

    expect(resultText(res)).toContain("There are no alert rules, so no alert can fire.");
  });

  test("rules are listed on the first page only, capped with a count", async () => {
    const many = Array.from({ length: RULES_LISTED + 2 }, (_, i) =>
      rule({ id: `r${i}`, name: `rule ${i}` }),
    );
    const rows = [row({ id: "a1" }), row({ id: "a2" })];
    const f = fakes(rows, { rules: many });
    const first = await call({ limit: 1 }, f);

    expect(first.out!.rules).toHaveLength(RULES_LISTED);
    expect(first.out!.rules_total).toBe(RULES_LISTED + 2);
    expect(resultText(first.res)).toContain("2 more rules not shown.");
    expect(first.out!.next_cursor).not.toBeNull();

    const second = await call({ limit: 1, cursor: first.out!.next_cursor }, f);

    expect(second.res.isError).toBeFalsy();
    expect(second.out!.rules).toBeNull();
    expect(second.out!.alerts[0].id).toBe("a2");
  });

  test("an unknown state is refused", async () => {
    expect((await call({ state: "acknowledged" })).res.isError).toBe(true);
  });

  test("the alerts link is filtered to the host", async () => {
    const { out } = await call({ host: "web-01" }, fakes([row()]));

    expect(out!.dashboard_url).toBe(`${BASE}/dashboard/acme/alerts?host=${HOST.id}`);
    expect(out!.alerts[0].dashboard_url).toBe(`${BASE}/dashboard/acme/alerts?host=h1`);
  });
});

describe("list_alerts reasons", () => {
  test("every resolved reason the database allows has a label", () => {
    const reasons: string[] = [...RESOLVED_REASONS].sort();

    expect(reasons).toEqual(Object.keys(RESOLVED_REASON_LABEL).sort());
  });
});

describe("list_alerts gaps and wording", () => {
  const vulnRule = (source: string | null, over: Partial<AlertRuleSummary> = {}) =>
    rule({
      id: `vuln-${source}`,
      condition: {
        property: "vulnerability",
        operator: "kev",
        ...(source === null ? {} : { options: { source } }),
      },
      ...over,
    });

  // Docker unread on every host, two images unassessed, and these rules.
  async function withImageGaps(rules: AlertRuleSummary[], args: object = {}, rows = [row()]) {
    const f = fakes(rows, { rules, gap: "not_enabled" });
    const counted: [string, string | null][] = [];
    const deps = {
      ...f.deps,
      countUnassessedImages: async (ws: string, host: string | null) => {
        counted.push([ws, host]);

        return 2;
      },
    };

    return { ...(await call(args, { ...f, deps })), counted };
  }

  const beyondCap = [
    ...Array.from({ length: RULES_LISTED }, (_, i) => rule({ id: `r${i}` })),
    vulnRule("any"),
  ];

  test.each([
    ["images", [rule(), vulnRule("images")]],
    ["host packages and images", [vulnRule("any")]],
    ["both, as the default of a missing source", [vulnRule(null)]],
    ["both, as the default of an empty source", [vulnRule("")]],
    ["images, beyond the rules listed", beyondCap],
  ])("image gaps are reported when an enabled rule covers %s", async (_name, rules) => {
    const { out, res, f, counted } = await withImageGaps(rules);

    expect(counted).toEqual([[WORKSPACE, null]]);
    expect(out!.images_not_assessed).toBe(2);
    expect(resultText(res)).toContain("2 images aren't assessed");

    // Asked for the whole answer, and for the hosts of its alerts.
    expect(f.status.asked).toHaveLength(2);

    for (const [sources] of f.status.asked)
      expect(sources).toEqual([...ALERT_SOURCES, ...IMAGE_USE_SOURCES]);
  });

  test.each([
    ["only the default SSH rule", [rule()]],
    ["a vulnerability rule for host packages", [rule(), vulnRule("packages")]],
    ["a disabled rule for images", [rule(), vulnRule("images", { enabled: false, firing: 1 })]],
    ["a rule the server skips as invalid", [rule(), vulnRule("nonsense")]],
    ["no rules", []],
  ])("image gaps are left out with %s", async (_name, rules) => {
    const { out, res, f, counted } = await withImageGaps(rules);

    expect(counted).toEqual([]);
    expect(out!.images_not_assessed).toBeNull();
    expect(resultText(res)).not.toContain("assessed");
    expect(resultText(res)).not.toContain("docker");
    expect(f.status.asked.map(([sources]) => sources)).toEqual([ALERT_SOURCES, ALERT_SOURCES]);
  });

  test("unassessed images alone keep an empty answer from saying there are none", async () => {
    const f = fakes([], { rules: [vulnRule("images")] });
    const asked: (string | null)[] = [];
    const deps = {
      ...f.deps,
      countUnassessedImages: async (_ws: string, host: string | null) => {
        asked.push(host);

        return 2;
      },
    };
    const { res } = await call({ host: "web-01" }, { ...f, deps });

    expect(resultText(res)).toContain("2 images aren't assessed");
    expect(resultText(res)).not.toMatch(/^No alerts match \(/m);
    expect(asked).toEqual([HOST.id]);
  });

  test("a disabled rule's firing alerts are said to close at the next evaluation", async () => {
    const { res } = await call(
      {},
      fakes([row()], { rules: [rule({ enabled: false, firing: 1 })] }),
    );

    expect(resultText(res)).toContain(
      "- 1 disabled rule still has firing alerts: they close at the next evaluation.",
    );
    expect(resultText(res)).toContain("(disabled)");
  });

  test("resolved alerts are kept for 90 days, and the output and the description say so", async () => {
    const { res, out } = await call({}, fakes([]));

    expect(out!.resolved_kept_days).toBe(90);
    expect(alertsTool(fakes([]).deps).description).toContain(
      "Resolved alerts are kept for 90 days",
    );
    expect(resultText(res)).toContain("No alerts match");
  });

  test("the description says the evaluator may not have run, and notifications aren't covered", () => {
    const { description } = alertsTool(fakes([]).deps);

    expect(description).toContain("The rule evaluator may not have run");
    expect(description).toContain("doesn't show whether notifications were delivered");
  });

  test("notes: an alert closed without clearing, one on a host with old data, rules all off", async () => {
    const at = "2026-10-03T00:00:00.000Z";
    const rows = [
      row({ state: "resolved", resolvedAt: at, resolvedReason: "rule_disabled" }),
      row({ state: "resolved", resolvedAt: at, resolvedReason: "cleared" }),
    ];
    const { out } = await call({}, fakes(rows, { rules: [rule({ enabled: false, firing: 0 })] }));

    expect(out!.notes).toEqual([
      expect.stringContaining("1 alert on this page resolved for a reason other than cleared"),
      "No alert rule is enabled, so no new alert can fire.",
    ]);

    const old = await call({}, fakes([row()], { rules: [rule()], gap: "stale", gapHost: "h1" }));

    expect(old.out!.notes).toEqual([
      expect.stringContaining("An alert may be missing here"),
      expect.stringContaining("1 firing alert is on a host with missing or old data"),
    ]);
    expect((await call({}, fakes([row()], { rules: [rule()] }))).out!.notes).toEqual([]);
    expect((await call({}, fakes([], { rules: [] }))).out!.notes).toEqual([
      "There are no alert rules, so no alert can fire.",
    ]);
  });
});
