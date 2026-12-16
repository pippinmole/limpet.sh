// Integration tests against a real, migrated Postgres (LIMPET_TEST_DATABASE_URL).
// Import this module first: it points the app's pool at the test database and
// mocks next/headers before any app module loads.
import { randomUUID } from "node:crypto";

import { mock, spyOn } from "bun:test";
import { Client, Pool } from "pg";

import type { Role } from "@/lib/roles";

const url = process.env.LIMPET_TEST_DATABASE_URL;

if (!url) throw new Error("LIMPET_TEST_DATABASE_URL is required");

process.env.DATABASE_URL = url;
process.env.BETTER_AUTH_SECRET ??= "integration-test-secret-not-for-production";
process.env.BETTER_AUTH_URL ??= "http://localhost:3000";

export const testPool = new Pool({ connectionString: url, max: 2 });

let cookie: string | null = null;

// What next/headers returns to code called in-process. cookies() fails the
// way Next does outside a request, which Better Auth's nextCookies() plugin
// treats as "nothing to set".
mock.module("next/headers", () => ({
  headers: async () => {
    const h = new Headers();

    if (cookie) h.set("cookie", cookie);

    return h;
  },
  cookies: async () => {
    throw new Error("`cookies` was called outside a request scope.");
  },
}));

export function actAs(next: string | null): void {
  cookie = next;
}

export type TestUser = { id: string; email: string; username: string; password: string };

const userIds: string[] = [];
const workspaceIds: string[] = [];

export async function createUser(
  opts: { email?: string; username?: string; password?: string } = {},
): Promise<TestUser> {
  const { asAdminAccountCreation, authServer } = await import("@/lib/auth");
  const tag = randomUUID().slice(0, 8);
  const email = opts.email ?? `user-${tag}@test.example`;
  const username = opts.username ?? `user_${tag}`;
  const password = opts.password ?? `pw-${randomUUID()}`;
  const res = await asAdminAccountCreation(() =>
    authServer.api.signUpEmail({ body: { email, password, name: username, username } }),
  );

  userIds.push(res.user.id);

  return { id: res.user.id, email, username, password };
}

export async function createWorkspace(name = `Workspace ${randomUUID().slice(0, 8)}`) {
  const { rows } = await testPool.query<{ id: string; slug: string }>(
    `INSERT INTO workspaces (name) VALUES ($1) RETURNING id, slug`,
    [name],
  );

  workspaceIds.push(rows[0].id);

  return rows[0];
}

export async function addMember(workspaceId: string, userId: string, role: Role): Promise<void> {
  await testPool.query(
    `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, $3)`,
    [workspaceId, userId, role],
  );
}

// Runs fn while before sees every query first: it can hold one up by
// returning a promise, or refuse it by throwing, as if the database had. pg
// takes a callback or returns a promise.
export async function withQueryHook(
  before: (text: string, values: unknown[]) => Promise<void> | void,
  fn: () => Promise<void>,
): Promise<void> {
  const query = Client.prototype.query;
  const spy = spyOn(Client.prototype, "query").mockImplementation(function (
    this: Client,
    ...args: unknown[]
  ) {
    const send = () => Reflect.apply(query, this, args);
    let held: Promise<void> | void;

    try {
      held = before(String(args[0]), Array.isArray(args[1]) ? args[1] : []);
    } catch (err) {
      held = Promise.reject(err);
    }

    if (!held) return send();

    const callback = args.at(-1);

    if (typeof callback !== "function") return held.then(send);

    held.then(send, (err) => callback(err));
  } as typeof query);

  try {
    await fn();
  } finally {
    spy.mockRestore();
  }
}

// Runs fn while every query that adds a membership fails.
export function withFailingMembershipInserts(fn: () => Promise<void>): Promise<void> {
  return withQueryHook((text) => {
    if (text.includes("INSERT INTO workspace_members")) throw new Error("insert refused");
  }, fn);
}

// A real session's Cookie header, from a username + password sign-in.
export async function signIn(user: Pick<TestUser, "username" | "password">): Promise<string> {
  const { authServer } = await import("@/lib/auth");
  const res = await authServer.api.signInUsername({
    body: { username: user.username, password: user.password },
    returnHeaders: true,
  });

  return res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
}

// Deletes the rows this process created (users take their sessions and
// accounts with them), also after a test failed halfway.
export async function cleanup(): Promise<void> {
  actAs(null);
  const users = userIds.splice(0);
  const workspaces = workspaceIds.splice(0);

  if (users.length) await testPool.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [users]);

  if (workspaces.length) {
    await testPool.query(`DELETE FROM workspaces WHERE id = ANY($1::uuid[])`, [workspaces]);
  }
}
