/// <reference types="bun" />

import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";

import { testPool, withFailingMembershipInserts, withQueryHook } from "./harness";

// Loaded after the harness, which sets DATABASE_URL and mocks next/headers.
const { authServer } = await import("@/lib/auth");

// The public sign-up on a fresh install: no accounts, and the workspace the
// migrations seeded.
// Each fresh-install simulation needs its own addresses. Deleting the
// accounts deliberately leaves the persistent attempt counters intact.
function freshEmails() {
  const domain = "@" + crypto.randomUUID() + ".example";

  return ["first" + domain, "second" + domain];
}

let [FIRST, SECOND] = freshEmails();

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

// Holds up everyone who arrives until two have.
function gate() {
  const open = Promise.withResolvers<void>();
  let arrived = 0;
  const g = {
    beforeOpening: async () => {},
    arrive(): Promise<void> {
      if (++arrived === 2) g.beforeOpening().then(open.resolve, open.reject);

      return open.promise;
    },
  };

  return g;
}

async function deleteAccounts() {
  await testPool.query(`DELETE FROM users WHERE email = ANY($1::text[])`, [[FIRST, SECOND]]);
  [FIRST, SECOND] = freshEmails();
}

let seeded: string;

beforeAll(async () => {
  const users = await testPool.query<{ n: number }>(`SELECT count(*)::int AS n FROM users`);

  if (users.rows[0].n > 0) {
    throw new Error(
      `bootstrap tests need an empty users table, but LIMPET_TEST_DATABASE_URL has ${users.rows[0].n} user(s). ` +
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

test("the newer of two first sign-ups is the owner when the older one fails", async () => {
  // Both pass the sign-up check before either account exists, and neither
  // joins before both do.
  const created = gate();
  const joining = gate();
  const olderMayJoin = Promise.withResolvers<void>();
  let older: string | undefined;

  await withQueryHook(
    (text, values) => {
      if (text.startsWith('insert into "users"')) return created.arrive();

      if (text.includes("FROM users WHERE id = $1 FOR KEY SHARE")) {
        return joining
          .arrive()
          .then(() => (values[0] === older ? olderMayJoin.promise : undefined));
      }

      if (text.includes("INSERT INTO workspace_members") && values[1] === older) {
        throw new Error("insert refused");
      }
    },
    async () => {
      joining.beforeOpening = async () => {
        const { rows } = await testPool.query<{ id: string }>(
          `UPDATE users SET created_at = created_at - interval '1 minute' WHERE email = $1 RETURNING id`,
          [FIRST],
        );

        older = rows[0].id;
      };

      const first = signUp(FIRST);

      first.catch(() => {}); // looked at below
      await signUp(SECOND);
      olderMayJoin.resolve();
      await expect(first).rejects.toThrow("insert refused");
    },
  );
  expect(await memberships()).toEqual([{ email: SECOND, workspaceId: seeded, role: "owner" }]);
});

test("a first sign-up that can't get its membership leaves no account", async () => {
  // Otherwise sign-up would be closed with nobody able to sign in.
  await withFailingMembershipInserts(async () => {
    await expect(signUp(FIRST)).rejects.toThrow("insert refused");
  });
  expect(await memberships()).toEqual([]);
});

test("a clean-up that fails too doesn't hide why the sign-up failed", async () => {
  const logged = spyOn(console, "error").mockImplementation(() => {});

  try {
    await withQueryHook(
      (text) => {
        if (text.includes("INSERT INTO workspace_members")) throw new Error("insert refused");

        if (text.startsWith("DELETE FROM users")) throw new Error("delete refused");
      },
      async () => {
        await expect(signUp(FIRST)).rejects.toThrow("insert refused");
      },
    );
    const { rows } = await testPool.query(`SELECT id FROM users WHERE email = $1`, [FIRST]);

    expect(logged).toHaveBeenCalledWith(
      expect.stringContaining("could not delete"),
      rows[0].id,
      expect.objectContaining({ message: "delete refused" }),
    );
  } finally {
    logged.mockRestore();
  }
});
