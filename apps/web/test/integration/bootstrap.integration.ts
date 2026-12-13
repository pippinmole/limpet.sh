/// <reference types="bun" />

import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";

import { testPool, withFailingMembershipInserts } from "./harness";

// Loaded after the harness, which sets DATABASE_URL and mocks next/headers.
const { authServer } = await import("@/lib/auth");

// The public sign-up on a fresh install: no accounts, and the workspace the
// migrations seeded.
const EMAILS = ["first@bootstrap.example", "second@bootstrap.example"];
const [FIRST, SECOND] = EMAILS;

const signUp = (email: string) => {
  const username = email.split("@")[0];

  return authServer.api.signUpEmail({
    body: { email, password: "bootstrap-password", name: username, username },
  });
};

async function memberships(): Promise<{ email: string; workspaceId: string; role: string }[]> {
  const { rows } = await testPool.query(
    `SELECT u.email, m.workspace_id AS "workspaceId", m.role
       FROM users u LEFT JOIN workspace_members m ON m.user_id = u.id
      ORDER BY u.email`,
  );

  return rows;
}

const deleteAccounts = () =>
  testPool.query(`DELETE FROM users WHERE email = ANY($1::text[])`, [EMAILS]);

let seeded: string;

beforeAll(async () => {
  const users = await testPool.query<{ n: number }>(`SELECT count(*)::int AS n FROM users`);

  if (users.rows[0].n > 0) {
    throw new Error(
      `bootstrap tests need an empty users table, but SW_TEST_DATABASE_URL has ${users.rows[0].n} user(s). ` +
        "Use a freshly migrated database, or delete the users left in it.",
    );
  }

  const workspaces = await testPool.query<{ id: string }>(
    `SELECT id FROM workspaces ORDER BY created_at, id LIMIT 1`,
  );

  if (!workspaces.rows[0])
    throw new Error("bootstrap tests need the workspace the migrations seed");

  seeded = workspaces.rows[0].id;
});

afterEach(deleteAccounts);
afterAll(deleteAccounts);

test("the first account owns the seeded workspace, and sign-up then closes", async () => {
  await signUp(FIRST);
  expect(await memberships()).toEqual([{ email: FIRST, workspaceId: seeded, role: "owner" }]);

  await expect(signUp(SECOND)).rejects.toMatchObject({ body: { code: "SIGN_UP_CLOSED" } });
  expect(await memberships()).toHaveLength(1);
});

test("two first sign-ups at once leave exactly one owner", async () => {
  for (let i = 0; i < 10; i++) {
    await Promise.allSettled([signUp(FIRST), signUp(SECOND)]);
    const rows = await memberships();

    expect(rows.filter((r) => r.role === "owner")).toHaveLength(1);

    // Whoever else got in is a member, never an account without a role.
    for (const r of rows) {
      expect(r.workspaceId).toBe(seeded);
      expect(["owner", "member"]).toContain(r.role);
    }

    await deleteAccounts();
  }
}, 30_000);

test("a first sign-up that can't get its membership leaves no account", async () => {
  // Otherwise sign-up would be closed with nobody able to sign in.
  await withFailingMembershipInserts(async () => {
    await expect(signUp(FIRST)).rejects.toThrow("insert refused");
  });
  expect(await memberships()).toEqual([]);
});
