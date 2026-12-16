/// <reference types="bun" />

import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";

import type { Role } from "@/lib/roles";

import {
  actAs,
  addMember,
  cleanup,
  createUser,
  createWorkspace,
  signIn,
  testPool,
  type TestUser,
} from "./harness";

// Server actions act in the organization they are given, as the role the
// caller has there now. src/server-actions.test.ts checks that each takes one.

mock.module("next/cache", () => ({ revalidatePath: () => {} }));

// Loaded after the harness, which sets DATABASE_URL and mocks next/headers.
const enrollment = await import("@/app/dashboard/[org]/actions");
const manage = await import("@/app/dashboard/[org]/manage-actions");
const rules = await import("@/app/dashboard/[org]/alert-rule-actions");
const notifications = await import("@/app/dashboard/[org]/notification-actions");
const integrations = await import("@/app/dashboard/[org]/settings/integrations/actions");
const members = await import("@/app/dashboard/[org]/settings/members/actions");

const NOT_IN_IT = "This organization doesn't exist, or you are not in it.";
const MEMBER_DOMAIN = "members.example";
const ADMIN_ONLY = "Only administrators can make changes.";

type Org = {
  id: string;
  slug: string;
  host: string;
  agent: string;
  channel: string;
  rule: string;
  schedule: string;
  member: string;
};

const one = async (sql: string, params: unknown[]) =>
  (await testPool.query<{ id: string }>(sql, params)).rows[0].id;

// An organization with one of everything the actions change.
async function createOrg(): Promise<Org> {
  const { id, slug } = await createWorkspace();
  // Never signs in, so it needs no account with a (slow) password hash.
  const member = await one(`INSERT INTO users (email, name) VALUES ($1, 'Member') RETURNING id`, [
    `${slug}@${MEMBER_DOMAIN}`,
  ]);

  await addMember(id, member, "member");

  return {
    id,
    slug,
    member,
    host: await one(
      `INSERT INTO hosts (workspace_id, hostname) VALUES ($1, 'web-1') RETURNING id`,
      [id],
    ),
    agent: await one(`INSERT INTO agents (workspace_id, name) VALUES ($1, 'web-1') RETURNING id`, [
      id,
    ]),
    channel: await one(
      `INSERT INTO notification_channels (workspace_id, name, type) VALUES ($1, 'Ops', 'webhook')
       RETURNING id`,
      [id],
    ),
    rule: await one(
      `INSERT INTO alert_rules (workspace_id, name, condition)
       VALUES ($1, 'Rule', '{"property": "x", "operator": "y"}') RETURNING id`,
      [id],
    ),
    schedule: await one(
      `INSERT INTO report_schedules (workspace_id, name, cadence, weekday, hour, timezone)
       VALUES ($1, 'Weekly', 'weekly', 1, 9, 'UTC') RETURNING id`,
      [id],
    ),
  };
}

const TABLES = [
  "hosts",
  "agents",
  "notification_channels",
  "alert_rules",
  "report_schedules",
  "workspace_members",
  "enrollment_tokens",
  "notifications",
];

// Every row of the organization, the tokens its people have, and the jobs
// waiting for the worker.
async function everything(org: Org): Promise<unknown> {
  const rows: Record<string, unknown> = {};

  for (const table of TABLES) {
    const res = await testPool.query(
      `SELECT to_jsonb(t) AS row FROM ${table} t WHERE workspace_id = $1 ORDER BY 1`,
      [org.id],
    );

    rows[table] = res.rows;
  }

  const tokens = await testPool.query(`SELECT id, user_id FROM api_tokens ORDER BY id`);
  const jobs = await testPool.query(`SELECT id, kind FROM river_job ORDER BY id`);

  return { ...rows, tokens: tokens.rows, jobs: jobs.rows };
}

// What the caller is told when an action is refused. The ones that don't
// return a result object throw.
async function refusal(result: Promise<unknown>): Promise<string | null> {
  try {
    const res = (await result) as { ok?: boolean; error?: string };

    return res.ok === false ? (res.error ?? "") : null;
  } catch (err) {
    if ((err as Error).name !== "ForbiddenError") throw err;

    return (err as Error).message;
  }
}

type Action = (org: string, ids: Org) => Promise<unknown>;

// At least one from each file. Each changes something when it is allowed.
const ADMIN_ACTIONS: [name: string, run: Action][] = [
  ["issueEnrollmentToken", (org) => enrollment.issueEnrollmentToken(org, "new-agent")],
  ["renameHost", (org, b) => manage.renameHost(org, b.host, "renamed")],
  [
    "addRemoteHost",
    (org, b) =>
      manage.addRemoteHost(org, {
        agentId: b.agent,
        address: "10.0.0.5",
        port: 22,
        username: "limpet",
        label: "",
      }),
  ],
  ["setAlertRuleEnabled", (org, b) => rules.setAlertRuleEnabled(org, b.rule, false)],
  ["deleteAlertRule", (org, b) => rules.deleteAlertRule(org, b.rule)],
  ["setChannelEnabled", (org, b) => notifications.setChannelEnabled(org, b.channel, false)],
  ["sendReportNow", (org, b) => notifications.sendReportNow(org, b.schedule)],
  ["setMemberRole", (org, b) => members.setMemberRole(org, b.member, "admin")],
];
const MEMBER_ACTIONS: typeof ADMIN_ACTIONS = [
  ["createApiToken", (org) => integrations.createApiToken(org, { name: "CI", expiry: "30" })],
];
const ACTIONS = [...ADMIN_ACTIONS, ...MEMBER_ACTIONS];

let a: Org;
let b: Org;
let person: TestUser;
let lastJob: string;

beforeEach(async () => {
  const { rows } = await testPool.query(`SELECT coalesce(max(id), 0) AS id FROM river_job`);

  lastJob = rows[0].id;
  [a, b] = [await createOrg(), await createOrg()];
  person = await createUser();
});
afterEach(async () => {
  await testPool.query(`DELETE FROM river_job WHERE id > $1`, [lastJob]);
  await testPool.query(`DELETE FROM users WHERE email LIKE '%@' || $1`, [MEMBER_DOMAIN]);
  await cleanup();
});

async function signInWith(roles: { a?: Role; b?: Role }): Promise<void> {
  if (roles.a) await addMember(a.id, person.id, roles.a);

  if (roles.b) await addMember(b.id, person.id, roles.b);

  actAs(await signIn(person));
}

describe("an organization the caller isn't in", () => {
  test.each(ACTIONS)("%s is refused, and nothing changes", async (_name, run) => {
    await signInWith({ a: "owner" });
    const before = await everything(b);

    expect(await refusal(run(b.slug, b))).toBe(NOT_IN_IT);
    expect(await everything(b)).toEqual(before);
  });

  test.each(ACTIONS)("%s says the same when there is no such organization", async (_name, run) => {
    await signInWith({ a: "owner" });
    const before = await everything(a);
    const slugs: unknown[] = ["no-such-organization", "login", "", a.id, null, undefined, 7];

    for (const org of [...slugs, [a.slug], { slug: a.slug }]) {
      expect(await refusal(run(org as string, a))).toBe(NOT_IN_IT);
    }

    expect(await everything(a)).toEqual(before);
  });

  test.each(ACTIONS)("%s needs someone signed in", async (_name, run) => {
    const before = await everything(a);

    expect(await refusal(run(a.slug, a))).toBe("You are not signed in.");
    expect(await everything(a)).toEqual(before);
  });
});

// Joined in both orders: the action must not act in the oldest one.
describe.each(["first", "second"])("an administrator in the %s they joined", (which) => {
  const orgs = () => (which === "first" ? [a, b] : [b, a]);
  const join = () =>
    signInWith(which === "first" ? { a: "admin", b: "member" } : { a: "member", b: "admin" });

  test.each(ADMIN_ACTIONS)("%s works there only", async (_name, run) => {
    await join();
    const [admin, member] = orgs();
    const before = { admin: await everything(admin), member: await everything(member) };

    expect(await refusal(run(member.slug, member))).toBe(ADMIN_ONLY);
    expect(await everything(member)).toEqual(before.member);
    expect(await refusal(run(admin.slug, admin))).toBeNull();
    expect(await everything(admin)).not.toEqual(before.admin);
  });
});

test.each(MEMBER_ACTIONS)("%s works for a member", async (_name, run) => {
  await signInWith({ a: "member" });
  const before = await everything(a);

  expect(await refusal(run(a.slug, a))).toBeNull();
  expect(await everything(a)).not.toEqual(before);
});

// Nothing about the role is remembered in the session.
describe("the same session after a first success", () => {
  const membership = (sql: string) =>
    testPool.query(`${sql} WHERE workspace_id = $1 AND user_id = $2`, [a.id, person.id]);
  const label = async () =>
    (await testPool.query(`SELECT label FROM hosts WHERE id = $1`, [a.host])).rows[0].label;

  test.each([
    ["demoted", "UPDATE workspace_members SET role = 'member'", ADMIN_ONLY],
    ["removed", "DELETE FROM workspace_members", NOT_IN_IT],
  ])("is refused once %s", async (_name, sql, error) => {
    await signInWith({ a: "admin" });
    expect(await manage.renameHost(a.slug, a.host, "first")).toEqual({ ok: true });
    expect(await label()).toBe("first");

    await membership(sql);
    const before = await everything(a);

    expect(await manage.renameHost(a.slug, a.host, "second")).toEqual({ ok: false, error });

    for (const [, run] of ADMIN_ACTIONS) expect(await refusal(run(a.slug, a))).toBe(error);

    expect(await everything(a)).toEqual(before);
    expect(await label()).toBe("first");
  });
});

// The organization in the address decides, not the one the id belongs to,
// even for someone who could have made the change over there.
describe("one organization's address with another's id, by an administrator of both", () => {
  const WITH_IDS = ADMIN_ACTIONS.filter(([name]) => name !== "issueEnrollmentToken");

  test.each(WITH_IDS)("%s finds nothing", async (_name, run) => {
    await signInWith({ a: "admin", b: "admin" });
    const before = [await everything(a), await everything(b)];

    expect(await refusal(run(a.slug, b))).toMatch(/not found|no longer in this organization/i);
    expect([await everything(a), await everything(b)]).toEqual(before);
  });

  test("an enrollment token's progress", async () => {
    await signInWith({ a: "admin", b: "admin" });
    const issued = await enrollment.issueEnrollmentToken(b.slug);

    if (!issued.ok) throw new Error(issued.error);

    const { token, issuedAt } = issued;

    expect(await enrollment.getEnrollmentStatus(a.slug, token, issuedAt)).toEqual({
      state: "expired",
    });
    expect(await enrollment.getEnrollmentStatus(b.slug, token, issuedAt)).toEqual({
      state: "waiting",
    });
  });

  test("a remote host's connection state", async () => {
    await signInWith({ a: "admin", b: "admin" });
    const added = await manage.addRemoteHost(b.slug, {
      agentId: b.agent,
      address: "10.0.0.5",
      port: 22,
      username: "limpet",
      label: "",
    });

    if (!added.ok) throw new Error(added.error);

    expect(await manage.fetchRemoteTarget(a.slug, b.agent, added.hostId)).toBeNull();
    expect(await manage.fetchRemoteTarget(b.slug, b.agent, added.hostId)).not.toBeNull();
  });
});
