/// <reference types="bun" />

import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";

import type { Role } from "@/lib/roles";

import {
  addMember,
  cleanup,
  createUser,
  createWorkspace,
  signIn,
  testPool,
  type TestUser,
} from "./harness";

// Loaded after the harness, which sets DATABASE_URL and mocks next/headers.
const { pool } = await import("@/lib/db");
const { viewerForMembership } = await import("@/lib/viewer");
const { getAccountsWithoutOrganization, getMembers } = await import("@/lib/queries-members");
const {
  addExistingAccount,
  assertEnabledOwnerRemains,
  changeRole,
  LastOwnerError,
  leaveOrganization,
  removeMember,
} = await import("@/lib/organizations/membership");
const { createAccount, deleteAccount, mayManageAccount, resetPassword, setAccountDisabled } =
  await import("@/lib/organizations/accounts");
const { MEMBER_ERRORS } = await import("@/lib/organizations/member-input");

type Db = Parameters<typeof changeRole>[0];
type Viewer = Parameters<typeof changeRole>[1];
type Result = Awaited<ReturnType<typeof changeRole>>;

const OK = { ok: true } as const;
const refused = (error: string) => ({ ok: false, error }) as const;

const NEW_EMAIL = "new-account@members.example";
const NEW_ACCOUNT = {
  username: "new_account",
  email: NEW_EMAIL,
  name: "New Account",
  role: "member" as Role,
  password: "temporary-password",
};

let workspace: { id: string };

beforeEach(async () => {
  workspace = await createWorkspace();
});
afterEach(async () => {
  await testPool.query(`DELETE FROM users WHERE email = $1`, [NEW_EMAIL]);
  await cleanup();
});

async function person(role: Role, workspaceId = workspace.id): Promise<TestUser> {
  const user = await createUser();

  await addMember(workspaceId, user.id, role);

  return user;
}

async function viewer(user: TestUser, workspaceId = workspace.id): Promise<Viewer> {
  const v = await viewerForMembership(user.id, { workspaceId });

  if (!v) throw new Error("no such viewer");

  return v;
}

// Each call gets a connection of its own, as in the server actions.
async function run<T>(fn: (db: Db) => Promise<T>): Promise<T> {
  const client = await pool.connect();

  try {
    return await fn(client);
  } finally {
    client.release();
  }
}

// What the account looks like, to show that a refused action changed nothing.
async function state(user: { id: string }) {
  const { rows } = await testPool.query(
    `SELECT u.disabled_at, u.must_change_password, a.password,
            (SELECT count(*)::int FROM sessions s WHERE s.user_id = u.id) AS sessions,
            (SELECT json_agg(json_build_array(m.workspace_id, m.role) ORDER BY m.workspace_id)
               FROM workspace_members m WHERE m.user_id = u.id) AS memberships
       FROM users u JOIN accounts a ON a.user_id = u.id
      WHERE u.id = $1`,
    [user.id],
  );

  return rows[0];
}

async function roleOf(user: TestUser, workspaceId = workspace.id): Promise<Role | undefined> {
  const { rows } = await testPool.query<{ role: Role }>(
    `SELECT role FROM workspace_members WHERE user_id = $1 AND workspace_id = $2`,
    [user.id, workspaceId],
  );

  return rows[0]?.role;
}

async function disable(user: TestUser): Promise<void> {
  await testPool.query(`UPDATE users SET disabled_at = now() WHERE id = $1`, [user.id]);
}

// Connects an app (consent, access and refresh token) and creates an API token.
async function connectApps(user: TestUser, org = workspace.id): Promise<void> {
  const client = `https://client.example/${user.id}`;

  await testPool.query(
    `INSERT INTO oauth_clients (client_id, user_id, redirect_uris) VALUES ($1, $2, '[]') ON CONFLICT (client_id) DO NOTHING`,
    [client, user.id],
  );
  await testPool.query(
    `INSERT INTO oauth_consents (client_id, user_id, reference_id, scopes) VALUES ($1, $2, $3, '["mcp:read"]')`,
    [client, user.id, org],
  );
  const { rows } = await testPool.query<{ id: string }>(
    `INSERT INTO oauth_refresh_tokens (token, client_id, user_id, scopes, expires_at, reference_id)
     VALUES ($1, $2, $3, '["mcp:read"]', now() + interval '1 day', $4) RETURNING id`,
    [`refresh-${org}-${user.id}`, client, user.id, org],
  );

  await testPool.query(
    `INSERT INTO oauth_access_tokens (token, client_id, user_id, refresh_id, scopes, expires_at, reference_id)
     VALUES ($1, $2, $3, $4, '["mcp:read"]', now() + interval '1 hour', $5)`,
    [`access-${org}-${user.id}`, client, user.id, rows[0].id, org],
  );
  await testPool.query(
    `INSERT INTO api_tokens (name, key, user_id, workspace_id) VALUES ('ci', $1, $2, $3)`,
    [`hash-${org}-${user.id}`, user.id, org],
  );
}

async function credentials(user: TestUser, org = workspace.id) {
  const { rows } = await testPool.query(
    `SELECT (SELECT count(*)::int FROM oauth_consents WHERE user_id = $1 AND reference_id = $2::uuid::text) AS consents,
            (SELECT count(*)::int FROM oauth_access_tokens WHERE user_id = $1 AND reference_id = $2::uuid::text) AS access,
            (SELECT count(*)::int FROM oauth_refresh_tokens WHERE user_id = $1 AND reference_id = $2::uuid::text) AS refresh,
            (SELECT count(*)::int FROM api_tokens WHERE user_id = $1 AND workspace_id = $2) AS api`,
    [user.id, org],
  );

  return rows[0];
}

const ALL_CREDENTIALS = { consents: 1, access: 1, refresh: 1, api: 1 };
const NO_CREDENTIALS = { consents: 0, access: 0, refresh: 0, api: 0 };

async function invite(
  email: string,
  inviter: TestUser,
  workspaceId = workspace.id,
  status = "pending",
) {
  await testPool.query(
    `INSERT INTO workspace_invitations (workspace_id, email, role, status, inviter_id, expires_at)
     VALUES ($1, $2, 'member', $3, $4, now() + interval '7 days')`,
    [workspaceId, email, status, inviter.id],
  );
}

async function invitations(workspaceId = workspace.id) {
  const { rows } = await testPool.query<{ email: string; status: string }>(
    `SELECT email, status FROM workspace_invitations WHERE workspace_id = $1 ORDER BY status`,
    [workspaceId],
  );

  return rows;
}

// Waits until a query of another connection is waiting for a lock.
async function untilBlocked(): Promise<void> {
  for (let i = 0; i < 200; i++) {
    const { rows } = await testPool.query(
      `SELECT 1 FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`,
    );

    if (rows.length) return;

    await Bun.sleep(10);
  }

  throw new Error("nothing is waiting for a lock");
}

const MEMBER_CHANGES: [string, (db: Db, actor: Viewer, id: string) => Promise<Result>][] = [
  ["role", (db, actor, id) => changeRole(db, actor, id, "member")],
  ["remove", removeMember],
];
const ACCOUNT_CHANGES: [string, (db: Db, actor: Viewer, id: string) => Promise<Result>][] = [
  ["reset", (db, actor, id) => resetPassword(db, actor, id, "another-password")],
  ["disable", (db, actor, id) => setAccountDisabled(db, actor, id, true)],
  ["delete", deleteAccount],
];
const CHANGES = [...MEMBER_CHANGES, ...ACCOUNT_CHANGES];

describe("who may change whom", () => {
  test.each(CHANGES)("an admin can't change an owner: %s", async (_name, change) => {
    const owner = await person("owner");

    await signIn(owner);
    const before = await state(owner);
    const admin = await viewer(await person("admin"));

    expect(await run((db) => change(db, admin, owner.id))).toEqual(
      refused(MEMBER_ERRORS.ownerOnly),
    );
    expect(await state(owner)).toEqual(before);
  });

  test.each(CHANGES)("an owner can change another owner: %s", async (_name, change) => {
    const other = await person("owner");
    const before = await state(other);
    const owner = await viewer(await person("owner"));

    expect(await run((db) => change(db, owner, other.id))).toEqual(OK);
    expect(await state(other)).not.toEqual(before);
  });

  test.each(CHANGES)("an admin can change a member: %s", async (_name, change) => {
    await person("owner");
    const other = await person("admin");
    const before = await state(other);
    const admin = await viewer(await person("admin"));

    expect(await run((db) => change(db, admin, other.id))).toEqual(OK);
    expect(await state(other)).not.toEqual(before);
  });

  test.each(CHANGES)("nobody changes themselves: %s", async (_name, change) => {
    await person("owner");
    const [owner, admin] = [await person("owner"), await person("admin")];
    const before = [await state(owner), await state(admin)];
    const [asOwner, asAdmin] = [await viewer(owner), await viewer(admin)];

    expect(await run((db) => change(db, asOwner, owner.id))).toEqual(
      refused(MEMBER_ERRORS.selfOwner),
    );
    expect(await run((db) => change(db, asAdmin, admin.id))).toEqual(refused(MEMBER_ERRORS.self));
    expect([await state(owner), await state(admin)]).toEqual(before);
  });

  // Also when the actor runs the target's organization: the id is looked up
  // together with the organization the actor is looking at.
  test.each(CHANGES)("only people in this organization: %s", async (_name, change) => {
    const elsewhere = (await createWorkspace()).id;
    const outsider = await person("member", elsewhere);
    const before = await state(outsider);
    const owner = await person("owner");

    await addMember(elsewhere, owner.id, "owner");
    const actor = await viewer(owner);

    for (const id of [outsider.id, crypto.randomUUID(), "not-a-uuid"]) {
      expect(await run((db) => change(db, actor, id))).toEqual(refused(MEMBER_ERRORS.notFound));
    }

    expect(await state(outsider)).toEqual(before);
  });

  test.each(CHANGES)("a stale viewer has no power left: %s", async (_name, change) => {
    await person("owner");
    const target = await person("member");
    const before = await state(target);
    const [demoted, disabled, removed] = [
      await person("admin"),
      await person("owner"),
      await person("owner"),
    ];
    const viewers = [await viewer(demoted), await viewer(disabled), await viewer(removed)];

    await testPool.query(`UPDATE workspace_members SET role = 'member' WHERE user_id = $1`, [
      demoted.id,
    ]);
    await disable(disabled);
    await testPool.query(`DELETE FROM workspace_members WHERE user_id = $1`, [removed.id]);

    for (const actor of viewers) {
      expect(await run((db) => change(db, actor, target.id))).toEqual(
        refused("Only administrators can make changes."),
      );
    }

    expect(await state(target)).toEqual(before);
  });

  test("only an owner can make someone an owner", async () => {
    const target = await person("member");
    const [admin, owner] = [
      await viewer(await person("admin")),
      await viewer(await person("owner")),
    ];

    expect(await run((db) => changeRole(db, admin, target.id, "owner"))).toEqual(
      refused(MEMBER_ERRORS.ownerOnly),
    );
    expect(await roleOf(target)).toBe("member");
    expect(await run((db) => changeRole(db, admin, target.id, "admin"))).toEqual(OK);
    expect(await roleOf(target)).toBe("admin");
    expect(await run((db) => changeRole(db, owner, target.id, "owner"))).toEqual(OK);
    expect(await roleOf(target)).toBe("owner");
  });

  test("a role change applies to this organization only", async () => {
    const elsewhere = (await createWorkspace()).id;
    const target = await person("member");

    await addMember(elsewhere, target.id, "member");
    const owner = await viewer(await person("owner"));

    expect(await run((db) => changeRole(db, owner, target.id, "admin"))).toEqual(OK);
    expect([await roleOf(target), await roleOf(target, elsewhere)]).toEqual(["admin", "member"]);
  });
});

describe("the last owner", () => {
  async function alone(withDisabledOwner: boolean): Promise<TestUser> {
    const owner = await person("owner");

    if (withDisabledOwner) await disable(await person("owner"));

    return owner;
  }

  test.each([false, true])("can't leave (a disabled second owner: %p)", async (second) => {
    const owner = await alone(second);

    await connectApps(owner);
    const asOwner = await viewer(owner);

    expect(await run((db) => leaveOrganization(db, asOwner))).toEqual(
      refused(MEMBER_ERRORS.lastOwner),
    );
    expect(await roleOf(owner)).toBe("owner");
    expect(await credentials(owner)).toEqual(ALL_CREDENTIALS);
  });

  test.each([false, true])(
    "can't step down or be disabled (a disabled second owner: %p)",
    async (second) => {
      const owner = await alone(second);
      const before = await state(owner);
      const [asOwner, asAdmin] = [await viewer(owner), await viewer(await person("admin"))];

      for (const actor of [asOwner, asAdmin]) {
        for (const [, change] of CHANGES) {
          expect(await run((db) => change(db, actor, owner.id))).toMatchObject({ ok: false });
        }
      }

      expect(await state(owner)).toEqual(before);
    },
  );

  test("assertEnabledOwnerRemains checks every organization given", async () => {
    const other = (await createWorkspace()).id;

    await person("owner");
    const second = await person("owner", other);
    const both = [workspace.id, other];

    await run((db) => assertEnabledOwnerRemains(db, both));
    await disable(second);
    await expect(run((db) => assertEnabledOwnerRemains(db, both))).rejects.toBeInstanceOf(
      LastOwnerError,
    );
    await run((db) => assertEnabledOwnerRemains(db, [workspace.id]));
  });

  test("two owners demoting each other at once: exactly one succeeds", async () => {
    const [a, b] = [await person("owner"), await person("owner")];
    const [asA, asB] = [await viewer(a), await viewer(b)];

    for (let i = 0; i < 20; i++) {
      const results = await Promise.all([
        run((db) => changeRole(db, asA, b.id, "member")),
        run((db) => changeRole(db, asB, a.id, "member")),
      ]);

      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect([await roleOf(a), await roleOf(b)].sort()).toEqual(["member", "owner"]);
      await testPool.query(`UPDATE workspace_members SET role = 'owner' WHERE workspace_id = $1`, [
        workspace.id,
      ]);
    }
  });

  // They lock different user rows, so only the organization's row keeps
  // them apart.
  test("two owners leaving at once: exactly one succeeds", async () => {
    const [a, b] = [await person("owner"), await person("owner")];
    const [asA, asB] = [await viewer(a), await viewer(b)];

    for (let i = 0; i < 20; i++) {
      const results = await Promise.all([
        run((db) => leaveOrganization(db, asA)),
        run((db) => leaveOrganization(db, asB)),
      ]);

      expect(results.filter((r) => r.ok)).toHaveLength(1);
      const left = results[0].ok ? a : b;

      expect(await roleOf(left)).toBeUndefined();
      await addMember(workspace.id, left.id, "owner");
    }
  });
});

describe("mayManageAccount", () => {
  const may = (actor: TestUser, target: { id: string }) =>
    run((db) => mayManageAccount(db, actor.id, target.id));

  test("needs the actor to run every organization the target is in", async () => {
    const elsewhere = (await createWorkspace()).id;
    const actor = await person("admin");
    const target = await person("member");

    expect(await may(actor, target)).toBe(true);
    await addMember(elsewhere, target.id, "member");
    expect(await may(actor, target)).toBe(false);
    await addMember(elsewhere, actor.id, "member");
    expect(await may(actor, target)).toBe(false);
    await testPool.query(
      `UPDATE workspace_members SET role = 'admin' WHERE user_id = $1 AND workspace_id = $2`,
      [actor.id, elsewhere],
    );
    expect(await may(actor, target)).toBe(true);
  });

  test("is false for an owner of an organization the actor only administers", async () => {
    const elsewhere = (await createWorkspace()).id;
    const actor = await person("owner");
    const target = await person("member");

    await addMember(elsewhere, actor.id, "admin");
    await addMember(elsewhere, target.id, "owner");
    expect(await may(actor, target)).toBe(false);
    await testPool.query(
      `UPDATE workspace_members SET role = 'owner' WHERE user_id = $1 AND workspace_id = $2`,
      [actor.id, elsewhere],
    );
    expect(await may(actor, target)).toBe(true);
  });

  test("needs an owner for an account in no organization", async () => {
    const target = await createUser();

    expect(await may(await person("owner"), target)).toBe(true);
    expect(await may(await person("admin"), target)).toBe(false);
    expect(await may(await createUser(), target)).toBe(false);
  });

  test("is false for yourself, a disabled actor and an unknown account", async () => {
    const [actor, target] = [await person("owner"), await person("member")];

    expect(await may(actor, actor)).toBe(false);
    expect(await may(actor, { id: crypto.randomUUID() })).toBe(false);
    await disable(actor);
    expect(await may(actor, target)).toBe(false);
  });
});

describe("accounts", () => {
  test.each(ACCOUNT_CHANGES)(
    "an account also used in an organization the actor doesn't run is left alone: %s",
    async (_name, change) => {
      const target = await person("member");

      await addMember((await createWorkspace()).id, target.id, "member");
      await signIn(target);
      const before = await state(target);

      expect(before.sessions).toBe(1);
      const owner = await viewer(await person("owner"));

      expect(await run((db) => change(db, owner, target.id))).toEqual(
        refused(MEMBER_ERRORS.sharedAccount),
      );
      expect(await state(target)).toEqual(before);
    },
  );

  // The target's organizations are only known once their row is locked.
  test("an organization joined while the reset waits counts", async () => {
    const elsewhere = (await createWorkspace()).id;
    const target = await person("member");
    const owner = await viewer(await person("owner"));
    const joining = await testPool.connect();

    try {
      await joining.query("BEGIN");
      await joining.query(
        `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'member')`,
        [elsewhere, target.id],
      );
      const reset = run((db) => resetPassword(db, owner, target.id, "another-password"));

      await untilBlocked();
      await joining.query("COMMIT");
      expect(await reset).toEqual(refused(MEMBER_ERRORS.sharedAccount));
    } finally {
      joining.release();
    }
  });

  test("a reset sets a temporary password and signs them out", async () => {
    const target = await person("member");

    await signIn(target);
    const owner = await viewer(await person("owner"));

    expect(await run((db) => resetPassword(db, owner, target.id, "another-password"))).toEqual(OK);
    expect(await state(target)).toMatchObject({ must_change_password: true, sessions: 0 });
    await expect(signIn(target)).rejects.toThrow();
    expect(await signIn({ ...target, password: "another-password" })).not.toBe("");
  });

  test("disabling signs them out until they're enabled again", async () => {
    const target = await person("member");

    await signIn(target);
    const owner = await viewer(await person("owner"));

    expect(await run((db) => setAccountDisabled(db, owner, target.id, true))).toEqual(OK);
    expect(await state(target)).toMatchObject({ disabled_at: expect.any(Date), sessions: 0 });
    await expect(signIn(target)).rejects.toThrow("This account is disabled.");
    expect(await run((db) => setAccountDisabled(db, owner, target.id, false))).toEqual(OK);
    expect(await signIn(target)).not.toBe("");
  });

  test.each(ACCOUNT_CHANGES)(
    "only an owner acts on an account in no organization: %s",
    async (_name, change) => {
      const target = await createUser();
      const before = await state(target);
      // Owning another organization doesn't count while acting in this one.
      const admin = await person("admin");

      await addMember((await createWorkspace()).id, admin.id, "owner");
      const [asAdmin, asOwner] = [await viewer(admin), await viewer(await person("owner"))];

      expect(await run((db) => change(db, asAdmin, target.id))).toEqual(
        refused(MEMBER_ERRORS.noOrganization),
      );
      expect(await state(target)).toEqual(before);
      expect(await run((db) => change(db, asOwner, target.id))).toEqual(OK);
      expect(await state(target)).not.toEqual(before);
    },
  );
});

describe("creating an account", () => {
  const created = async () => {
    const { rows } = await testPool.query(
      `SELECT m.workspace_id, m.role, u.must_change_password
         FROM users u LEFT JOIN workspace_members m ON m.user_id = u.id WHERE u.email = $1`,
      [NEW_EMAIL],
    );

    return rows;
  };

  // db, except that queries containing one of the fragments fail.
  const refusing = (db: Db, ...fragments: string[]): Db => ({
    query: (text, values) => {
      const fragment = fragments.find((f) => text.includes(f));

      return fragment ? Promise.reject(new Error(`refused: ${fragment}`)) : db.query(text, values);
    },
  });

  test("adds it to the actor's organization with a temporary password", async () => {
    const admin = await viewer(await person("admin"));

    expect(await run((db) => createAccount(db, admin, { ...NEW_ACCOUNT, role: "admin" }))).toEqual(
      OK,
    );
    expect(await created()).toEqual([
      { workspace_id: workspace.id, role: "admin", must_change_password: true },
    ]);
  });

  test("an admin can't create an owner", async () => {
    const admin = await viewer(await person("admin"));

    expect(await run((db) => createAccount(db, admin, { ...NEW_ACCOUNT, role: "owner" }))).toEqual(
      refused(MEMBER_ERRORS.ownerOnly),
    );
    expect(await created()).toEqual([]);
  });

  test("a stale viewer leaves no account", async () => {
    const admin = await person("admin");
    const stale = await viewer(admin);

    await disable(admin);
    expect(await run((db) => createAccount(db, stale, NEW_ACCOUNT))).toMatchObject({ ok: false });
    expect(await created()).toEqual([]);
  });

  test("a failed membership leaves no account", async () => {
    const admin = await viewer(await person("admin"));
    const insert = "INSERT INTO workspace_members";

    await expect(
      run((db) => createAccount(refusing(db, insert), admin, NEW_ACCOUNT)),
    ).rejects.toThrow(`refused: ${insert}`);
    expect(await created()).toEqual([]);
  });

  test("if undoing fails too, that's logged and the first error surfaces", async () => {
    const admin = await viewer(await person("admin"));
    const insert = "INSERT INTO workspace_members";
    const log = spyOn(console, "error").mockImplementation(() => {});

    try {
      await expect(
        run((db) => createAccount(refusing(db, insert, "DELETE FROM users"), admin, NEW_ACCOUNT)),
      ).rejects.toThrow(`refused: ${insert}`);
      expect(log).toHaveBeenCalledTimes(1);
      expect(log.mock.calls[0].at(-1)).toMatchObject({ message: "refused: DELETE FROM users" });
    } finally {
      log.mockRestore();
    }
  });
});

describe("losing a membership", () => {
  const ENDINGS: [string, (db: Db, target: TestUser) => Promise<Result>][] = [
    [
      "removed",
      async (db, target) => removeMember(db, await viewer(await person("owner")), target.id),
    ],
    ["left", async (db, target) => leaveOrganization(db, await viewer(target))],
  ];

  test.each(ENDINGS)("keeps the account, ends its connections: %s", async (_name, end) => {
    const elsewhere = (await createWorkspace()).id;
    const [target, bystander] = [await person("member"), await person("owner")];

    await addMember(elsewhere, target.id, "member");
    await connectApps(target);
    await connectApps(target, elsewhere);
    await connectApps(bystander);
    const before = await state(target);

    expect(await run((db) => end(db, target))).toEqual(OK);
    expect(await state(target)).toEqual({ ...before, memberships: [[elsewhere, "member"]] });
    expect(await credentials(target, elsewhere)).toEqual(ALL_CREDENTIALS);
    expect(await credentials(target)).toEqual(NO_CREDENTIALS);
    expect(await credentials(bystander)).toEqual(ALL_CREDENTIALS);
  });

  test.each(ENDINGS)("cancels their pending invitations here: %s", async (_name, end) => {
    const elsewhere = (await createWorkspace()).id;
    const [target, inviter] = [await person("member"), await person("owner")];

    await invite(target.email.toUpperCase(), inviter);
    await invite(target.email, inviter, workspace.id, "accepted");
    await invite("someone-else@test.example", inviter);
    await invite(target.email, inviter, elsewhere);
    expect(await run((db) => end(db, target))).toEqual(OK);
    expect(await invitations()).toEqual([
      { email: target.email, status: "accepted" },
      { email: "someone-else@test.example", status: "pending" },
    ]);
    expect(await invitations(elsewhere)).toHaveLength(1);
  });

  test("someone who already left can't leave again", async () => {
    await person("owner");
    const member = await viewer(await person("member"));

    expect(await run((db) => leaveOrganization(db, member))).toEqual(OK);
    expect(await run((db) => leaveOrganization(db, member))).toEqual(
      refused(MEMBER_ERRORS.notAMember),
    );
  });
});

describe("adding an existing account", () => {
  test.each([
    ["username", (u: TestUser) => u.username],
    ["username in another case", (u: TestUser) => ` ${u.username.toUpperCase()} `],
    ["email in another case", (u: TestUser) => u.email.toUpperCase()],
  ])("by %s creates only a membership", async (_name, login) => {
    const target = await createUser();

    await signIn(target);
    const before = await state(target);
    const owner = await viewer(await person("owner"));
    const users = async () =>
      (await testPool.query(`SELECT count(*)::int AS n FROM users`)).rows[0].n;
    const count = await users();

    expect(await run((db) => addExistingAccount(db, owner, login(target), "admin"))).toEqual(OK);
    expect(await state(target)).toEqual({ ...before, memberships: [[workspace.id, "admin"]] });
    expect(await users()).toBe(count);
  });

  test("an unknown login and an existing member are refused", async () => {
    const owner = await viewer(await person("owner"));
    const member = await person("member");

    for (const login of ["nobody@test.example", "nobody_here", ""]) {
      expect(await run((db) => addExistingAccount(db, owner, login, "member"))).toEqual(
        refused(MEMBER_ERRORS.unknownLogin),
      );
    }

    expect(await run((db) => addExistingAccount(db, owner, member.username, "admin"))).toEqual(
      refused(MEMBER_ERRORS.alreadyMember),
    );
    expect(await roleOf(member)).toBe("member");
  });

  test("an admin adds people from other organizations, but no owners", async () => {
    const target = await person("owner", (await createWorkspace()).id);
    const admin = await viewer(await person("admin"));

    expect(await run((db) => addExistingAccount(db, admin, target.username, "owner"))).toEqual(
      refused(MEMBER_ERRORS.ownerOnly),
    );
    expect(await roleOf(target)).toBeUndefined();
    expect(await run((db) => addExistingAccount(db, admin, target.username, "member"))).toEqual(OK);
    expect(await roleOf(target)).toBe("member");
  });

  test("only an owner adds an account in no organization", async () => {
    const target = await createUser();
    const [admin, owner] = [
      await viewer(await person("admin")),
      await viewer(await person("owner")),
    ];

    expect(await run((db) => addExistingAccount(db, admin, target.username, "member"))).toEqual(
      refused(MEMBER_ERRORS.noOrganization),
    );
    expect(await roleOf(target)).toBeUndefined();
    expect(await run((db) => addExistingAccount(db, owner, target.username, "owner"))).toEqual(OK);
    expect(await roleOf(target)).toBe("owner");
  });

  test("a stale viewer adds nobody", async () => {
    const [admin, target] = [await person("admin"), await createUser()];
    const stale = await viewer(admin);

    await testPool.query(`DELETE FROM workspace_members WHERE user_id = $1`, [admin.id]);

    for (const login of [target.username, "nobody_here"]) {
      expect(await run((db) => addExistingAccount(db, stale, login, "member"))).toEqual(
        refused("Only administrators can make changes."),
      );
    }

    expect(await roleOf(target)).toBeUndefined();
  });
});

test("the lists: this organization's members, and accounts in none", async () => {
  const owner = await person("owner");
  const elsewhere = await person("member", (await createWorkspace()).id);
  const stray = await createUser();

  expect(await getMembers(workspace.id)).toMatchObject([{ id: owner.id, role: "owner" }]);
  const ids = (await getAccountsWithoutOrganization()).map((a) => a.id);

  expect(ids).toContain(stray.id);
  expect(ids).not.toContain(owner.id);
  expect(ids).not.toContain(elsewhere.id);
});
