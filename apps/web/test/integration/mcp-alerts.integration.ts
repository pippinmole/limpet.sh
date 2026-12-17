// list_alerts against a real database: firing and resolved alerts, every
// resolved reason, an archived host, a deleted rule, rules that cover all
// hosts or name some (one gone), the filters alone and together, a quiet host
// with no agent, and what stays out: notification channels (their webhook URL,
// token and address never appear) and other workspaces.
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, expect, test } from "bun:test";

import type { ToolContext } from "@/lib/mcp/tool";

import { cleanup, createWorkspace, testPool } from "./harness";

// After the harness has pointed the app's pool at the test database.
const { MCP_TOOLS } = await import("@/lib/mcp/registry");
const { resultText, testDeps, testViewer } = await import("@/lib/mcp/test-utils");

const tag = randomUUID().slice(0, 8);
const SECRET_URL = `https://hooks.example.test/${tag}-secret-path`;
const SECRET_TOKEN = `token-${tag}-xyz`;
const SECRET_MAIL = `ops-${tag}@example.test`;

let ctx: ToolContext;
let other: ToolContext;
let webId: string;
let gone: string;
let quiet: string;
const missingHost = randomUUID();

const one = async (sql: string, ...args: unknown[]): Promise<string> =>
  (await testPool.query<{ id: string }>(sql, args)).rows[0].id;

async function host(ws: string, hostname: string, archived = false): Promise<string> {
  return one(
    `INSERT INTO hosts (workspace_id, hostname, last_seen_at, archived_at)
     VALUES ($1, $2, now(), CASE WHEN $3 THEN now() END) RETURNING id`,
    ws,
    hostname,
    archived,
  );
}

async function rule(
  ws: string,
  name: string,
  over: { enabled?: boolean; hostIds?: string[] | null; condition?: object } = {},
) {
  return one(
    `INSERT INTO alert_rules (workspace_id, name, enabled, host_ids, condition)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    ws,
    name,
    over.enabled ?? true,
    over.hostIds === undefined ? null : over.hostIds,
    JSON.stringify(over.condition ?? { property: "listening_port", operator: "in", value: [22] }),
  );
}

type Alert = {
  ws: string;
  rule: string | null;
  ruleName: string;
  host: string;
  subject?: string;
  state: "firing" | "resolved";
  title: string;
  fired?: string;
  reason?: string;
  details?: object;
  property?: string;
};

async function alert(a: Alert) {
  await testPool.query(
    `INSERT INTO alert_instances (workspace_id, rule_id, rule_name, host_id, subject, property,
                                  condition, state, title, details, fired_at, updated_at,
                                  resolved_at, resolved_reason)
     VALUES ($1, $2, $3, $4, $5, $6, '{"property":"listening_port","operator":"in","value":[22]}',
             $7, $8, $9, $10, $10,
             CASE WHEN $7 = 'resolved' THEN '2026-12-05T00:00:00Z'::timestamptz END, $11)`,
    [
      a.ws,
      a.rule,
      a.ruleName,
      a.host,
      a.subject ?? "",
      a.property ?? "listening_port",
      a.state,
      a.title,
      JSON.stringify(a.details ?? {}),
      a.fired ?? "2026-12-01T10:00:00Z",
      a.reason ?? null,
    ],
  );
}

beforeAll(async () => {
  const ws = await createWorkspace();
  const ws2 = await createWorkspace();

  ctx = {
    viewer: { ...testViewer, workspaceId: ws.id, slug: ws.slug },
    dashboardUrl: (p) => `https://limpet.example.com/dashboard/${ws.slug}${p}`,
  };
  other = {
    viewer: { ...testViewer, workspaceId: ws2.id, slug: ws2.slug },
    dashboardUrl: (p) => `https://limpet.example.com/dashboard/${ws2.slug}${p}`,
  };

  // web-01: read in full, with alerts in both states.
  webId = await host(ws.id, "web-01");
  gone = await host(ws.id, "gone-01", true);
  quiet = await host(ws.id, "quiet-01");

  const r1 = await rule(ws.id, `SSH ${tag}`, { hostIds: null });
  const r2 = await rule(ws.id, `Reboot ${tag}`, {
    enabled: false,
    hostIds: [webId, gone, missingHost],
    condition: { property: "reboot_required", operator: "is_true" },
  });

  await alert({
    ws: ws.id,
    rule: r1,
    ruleName: `SSH ${tag}`,
    host: webId,
    subject: "22/tcp",
    state: "firing",
    title: "Port 22/tcp is listening",
    details: { addresses: ["0.0.0.0"], processes: ["sshd"] },
  });
  await alert({
    ws: ws.id,
    rule: r1,
    ruleName: `SSH ${tag}`,
    host: gone,
    subject: "22/tcp",
    state: "resolved",
    title: "Port 22/tcp is listening",
    reason: "host_archived",
    fired: "2026-11-20T10:00:00Z",
  });
  // A rule that was deleted: its alert keeps the name and the reason.
  await alert({
    ws: ws.id,
    rule: null,
    ruleName: `Old ${tag}`,
    host: webId,
    subject: "8080/tcp",
    state: "resolved",
    title: "Port 8080/tcp is listening",
    reason: "rule_deleted",
  });
  // Every other reason.

  for (const reason of ["cleared", "rule_changed", "rule_disabled", "out_of_scope"]) {
    await alert({
      ws: ws.id,
      rule: r2,
      ruleName: `Reboot ${tag}`,
      host: webId,
      subject: reason,
      state: "resolved",
      title: `Reason ${reason}`,
      reason,
      property: "reboot_required",
    });
  }
  // A firing alert on the quiet host, which has no agent.

  await alert({
    ws: ws.id,
    rule: r1,
    ruleName: `SSH ${tag}`,
    host: quiet,
    subject: "443/tcp",
    state: "firing",
    title: "Port 443/tcp is listening",
  });

  // Notification channel secrets, linked to the rule: none may come out.
  const channel = await one(
    `INSERT INTO notification_channels (workspace_id, name, type, config, secrets)
     VALUES ($1, $2, 'webhook', $3, $4) RETURNING id`,
    ws.id,
    `Pager ${tag}`,
    JSON.stringify({ url: SECRET_URL, to: SECRET_MAIL }),
    JSON.stringify({ token: SECRET_TOKEN }),
  );

  await testPool.query(
    `INSERT INTO alert_rule_channels (rule_id, channel_id, workspace_id) VALUES ($1, $2, $3)`,
    [r1, channel, ws.id],
  );

  // Another workspace's alert, which must not appear.
  const foreign = await host(ws2.id, "foreign-01");
  const foreignRule = await rule(ws2.id, `Foreign ${tag}`);

  await alert({
    ws: ws2.id,
    rule: foreignRule,
    ruleName: `Foreign ${tag}`,
    host: foreign,
    subject: "secret-" + tag,
    state: "firing",
    title: "secret-" + tag,
  });
}, 30_000);

afterAll(cleanup);

type Out = {
  alerts: Array<{
    id: string;
    state: string;
    title: { text: string } | null;
    subject: { text: string } | null;
    rule: { id: string | null; name: string; deleted: boolean };
    host: { id: string; hostname: string; archived: boolean };
    resolved_reason: string | null;
    detail: { text: string } | null;
    missing_data: { source: string; reason: string }[];
  }>;
  total: number;
  rules: Array<{
    name: string;
    enabled: boolean;
    condition: string;
    all_hosts: boolean;
    hosts: { hostname: string; archived: boolean }[];
    missing_hosts: number;
    firing: number;
  }> | null;
  rules_total: number;
  next_cursor: string | null;
  data_status: unknown[];
};

async function run(args: Record<string, unknown>, c = ctx) {
  const tool = MCP_TOOLS.find((t) => t.name === "list_alerts")!;

  return tool.call({ limit: 100, ...args }, c, testDeps().deps);
}

async function read(args: Record<string, unknown> = {}, c = ctx): Promise<Out> {
  const res = await run(args, c);

  if (res.isError) throw new Error(resultText(res));

  return res.structuredContent as Out;
}

test("firing alerts come first, and each alert is listed with its host and rule", async () => {
  const out = await read();
  const titles = out.alerts.map((a) => a.title?.text);

  expect(out.total).toBe(out.alerts.length);
  expect(out.alerts.slice(0, 2).map((a) => a.state)).toEqual(["firing", "firing"]);
  expect(titles).toContain("Port 22/tcp is listening");
  expect(
    out.alerts.find((a) => a.title?.text === "Port 22/tcp is listening" && a.state === "firing"),
  ).toMatchObject({
    host: { hostname: "web-01", archived: false },
    rule: { name: `SSH ${tag}`, deleted: false },
    subject: { text: "22/tcp" },
    detail: { text: "on 0.0.0.0 (sshd)" },
  });
});

test("an alert on an archived host is listed and marked archived", async () => {
  const out = await read({ host: "gone-01" });

  expect(out.alerts).toHaveLength(1);
  expect(out.alerts[0]).toMatchObject({
    state: "resolved",
    resolved_reason: "host_archived",
    host: { hostname: "gone-01", archived: true },
  });
});

test("each resolved reason is returned as it is stored", async () => {
  const out = await read({ state: "resolved", limit: 100 });
  const reasons = out.alerts.map((a) => a.resolved_reason).sort();

  expect(reasons).toEqual(
    [
      "cleared",
      "host_archived",
      "out_of_scope",
      "rule_changed",
      "rule_deleted",
      "rule_disabled",
    ].sort(),
  );
});

test("an alert whose rule was deleted keeps its rule name, and says so", async () => {
  const out = await read({ query: `Old ${tag}` });

  expect(out.alerts).toEqual([
    expect.objectContaining({
      state: "resolved",
      resolved_reason: "rule_deleted",
      rule: { id: null, name: `Old ${tag}`, deleted: true },
      host: expect.objectContaining({ hostname: "web-01" }),
    }),
  ]);
});

test("each filter alone and all together give exactly the alerts they should", async () => {
  // Seeded on web-01: firing "Port 22/tcp" (SSH rule), resolved "Port 8080/tcp"
  // (deleted rule), and four resolved "Reason ..." alerts. On gone-01: resolved
  // "Port 22/tcp". On quiet-01: firing "Port 443/tcp".
  const titles = async (args: Record<string, unknown>) =>
    (await read({ limit: 100, ...args })).alerts.map((a) => a.title?.text).sort();
  const web = [
    "Port 22/tcp is listening",
    "Port 8080/tcp is listening",
    "Reason cleared",
    "Reason out_of_scope",
    "Reason rule_changed",
    "Reason rule_disabled",
  ];

  // Each filter alone excludes some of the others' rows.
  expect(await titles({ host: "web-01" })).toEqual(web);
  expect(await titles({ state: "firing" })).toEqual(
    ["Port 22/tcp is listening", "Port 443/tcp is listening"].sort(),
  );
  expect(await titles({ query: "reason" })).toEqual(
    ["Reason cleared", "Reason out_of_scope", "Reason rule_changed", "Reason rule_disabled"].sort(),
  );

  // Together. In the first only the query narrows the result; in the second
  // both filters do, and in the third the host does.
  expect(await titles({ host: "web-01", state: "resolved", query: "reason" })).toEqual([
    "Reason cleared",
    "Reason out_of_scope",
    "Reason rule_changed",
    "Reason rule_disabled",
  ]);
  expect(await titles({ host: "web-01", state: "firing" })).toEqual(["Port 22/tcp is listening"]);
  expect(await titles({ host: "gone-01", state: "resolved", query: "port" })).toEqual([
    "Port 22/tcp is listening",
  ]);
});

test("rules are listed as sentences: scope, a missing host, disabled, and firing count", async () => {
  const res = await run({ limit: 100 });
  const text = resultText(res);
  // The workspace also has the default rules; only this test's are checked.
  const rules = (await read({ limit: 100 })).rules!.filter((r) => r.name.includes(tag));

  expect(rules.map((r) => r.name).sort()).toEqual([`Reboot ${tag}`, `SSH ${tag}`].sort());

  const reboot = rules.find((r) => r.name === `Reboot ${tag}`)!;

  expect(reboot).toMatchObject({
    enabled: false,
    all_hosts: false,
    missing_hosts: 1,
    firing: 0,
  });
  expect(reboot.hosts.map((h) => h.hostname).sort()).toEqual(["gone-01", "web-01"]);
  expect(reboot.hosts.find((h) => h.hostname === "gone-01")?.archived).toBe(true);
  expect(text).toContain(`- "Reboot ${tag}" (disabled)`);
  expect(text).toContain("1 host that no longer exists");
  expect(text).toContain(`- "SSH ${tag}" (enabled)`);
  expect(rules.find((r) => r.name === `SSH ${tag}`)).toMatchObject({ all_hosts: true, firing: 2 });
});

test("a host with no agent and no matching alert says its data may be incomplete", async () => {
  const res = await run({ host: "quiet-01", state: "resolved" });
  const text = resultText(res);

  expect(res.structuredContent).toMatchObject({ total: 0, alerts: [] });
  expect(text).not.toMatch(/^No alerts match \(/m);
  expect(text).toContain("Missing or out-of-date data");
  expect(text).toContain("may be missing from this answer");
});

test("the quiet host's firing alert is listed", async () => {
  const out = await read({ host: "quiet-01" });

  expect(out.alerts).toHaveLength(1);
  expect(out.alerts[0]).toMatchObject({ state: "firing", host: { hostname: "quiet-01" } });
});

test("no notification channel detail appears anywhere in the answer", async () => {
  const res = await run({ limit: 100 });
  const text = resultText(res);
  const json = JSON.stringify(res.structuredContent);

  for (const secret of [
    SECRET_URL,
    SECRET_TOKEN,
    SECRET_MAIL,
    `Pager ${tag}`,
    "hooks.example.test",
    "webhook",
  ]) {
    expect(text).not.toContain(secret);
    expect(json).not.toContain(secret);
  }
});

test("another workspace's alerts and rules do not appear", async () => {
  const out = await read({ query: `secret-${tag}` }, ctx);

  expect(out.alerts).toEqual([]);
  expect((await read({}, other)).alerts.map((a) => a.title?.text)).toEqual([`secret-${tag}`]);
  const names = (await read({}, other)).rules!.map((r) => r.name);

  expect(names).toContain(`Foreign ${tag}`);
  expect(names.some((n) => n.includes(tag) && !n.startsWith("Foreign"))).toBe(false);
});

test("rules are listed on the first page only", async () => {
  const first = await read({ limit: 1 });
  const second = await read({ limit: 1, cursor: first.next_cursor! });

  expect(first.rules).toHaveLength(first.rules_total);
  expect(first.rules_total).toBeGreaterThanOrEqual(3);
  expect(second.rules).toBeNull();
  expect(second.alerts).toHaveLength(1);
});
