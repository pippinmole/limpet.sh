/// <reference types="bun" />

import { afterEach, beforeEach, expect, mock, test } from "bun:test";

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
  withFailingMembershipInserts,
} from "./harness";

mock.module("next/cache", () => ({ revalidatePath: () => {} }));

// Loaded after the harness, which sets DATABASE_URL and mocks next/headers.
const { createMember, removeMember, resetMemberPassword, setMemberDisabled, setMemberRole } =
  await import("@/app/dashboard/settings/members/actions");
const { getMembers } = await import("@/lib/queries-members");

const NEW_EMAIL = "new-member@actions.example";
const NEW_MEMBER = {
  username: "new_member",
  email: NEW_EMAIL,
  name: "New Member",
  role: "member",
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

// What the account looks like, to show that a refused action changed nothing.
async function state(user: TestUser) {
  const { rows } = await testPool.query(
    `SELECT m.role, u.disabled_at, u.must_change_password, a.password
       FROM users u
       JOIN workspace_members m ON m.user_id = u.id
       JOIN accounts a ON a.user_id = u.id
      WHERE u.id = $1`,
    [user.id],
  );

  return rows;
}

const CHANGES: [string, (id: string) => Promise<{ ok: boolean }>][] = [
  ["role", (id) => setMemberRole(id, "member")],
  ["password", (id) => resetMemberPassword(id, "another-password")],
  ["disable", (id) => setMemberDisabled(id, true)],
  ["remove", removeMember],
];

test.each(CHANGES)("an admin can't change an owner: %s", async (_name, change) => {
  const owner = await person("owner");
  const before = await state(owner);

  actAs(await signIn(await person("admin")));
  expect(await change(owner.id)).toMatchObject({ ok: false });
  expect(await state(owner)).toEqual(before);
});

test.each(CHANGES)("a member can't change anyone: %s", async (_name, change) => {
  const target = await person("member");
  const before = await state(target);

  actAs(await signIn(await person("member")));
  expect(await change(target.id)).toMatchObject({ ok: false });
  expect(await state(target)).toEqual(before);
});

test.each(CHANGES)("nobody outside the organization can be changed: %s", async (_name, change) => {
  const outsider = await person("member", (await createWorkspace()).id);
  const before = await state(outsider);

  actAs(await signIn(await person("owner")));
  expect(await change(outsider.id)).toMatchObject({ ok: false });
  expect(await state(outsider)).toEqual(before);
});

test.each(CHANGES)("an owner can change another owner: %s", async (_name, change) => {
  const other = await person("owner");
  const before = await state(other);

  actAs(await signIn(await person("owner")));
  expect(await change(other.id)).toEqual({ ok: true });
  expect(await state(other)).not.toEqual(before);
});

test("only an owner can make someone an owner", async () => {
  const target = await person("member");

  actAs(await signIn(await person("admin")));
  expect(await setMemberRole(target.id, "owner")).toMatchObject({ ok: false });
  expect(await setMemberRole(target.id, "admin")).toEqual({ ok: true });
  expect(await state(target)).toMatchObject([{ role: "admin" }]);
  actAs(await signIn(await person("owner")));
  expect(await setMemberRole(target.id, "owner")).toEqual({ ok: true });
  expect(await state(target)).toMatchObject([{ role: "owner" }]);
});

test("two owners acting on each other at once leave an enabled owner", async () => {
  const [a, b] = [await person("owner"), await person("owner")];
  const [asA, asB] = [await signIn(a), await signIn(b)];

  const enabledOwners = async () => {
    const { rows } = await testPool.query<{ n: number }>(
      `SELECT count(*)::int AS n
         FROM workspace_members m JOIN users u ON u.id = m.user_id
        WHERE m.workspace_id = $1 AND m.role = 'owner' AND u.disabled_at IS NULL`,
      [workspace.id],
    );

    return rows[0].n;
  };

  for (let i = 0; i < 5; i++) {
    actAs(asA);
    const first = setMemberRole(b.id, "member");

    actAs(asB);
    const second = setMemberRole(a.id, "member");

    await Promise.all([first, second]);
    expect(await enabledOwners()).toBe(1);
    await testPool.query(`UPDATE workspace_members SET role = 'owner' WHERE workspace_id = $1`, [
      workspace.id,
    ]);
  }
});

test("a created account joins the admin's organization with a temporary password", async () => {
  actAs(await signIn(await person("admin")));
  expect(await createMember({ ...NEW_MEMBER, role: "admin" })).toEqual({ ok: true });
  const { rows } = await testPool.query(
    `SELECT m.workspace_id, m.role, u.must_change_password
       FROM users u JOIN workspace_members m ON m.user_id = u.id WHERE u.email = $1`,
    [NEW_EMAIL],
  );

  expect(rows).toEqual([{ workspace_id: workspace.id, role: "admin", must_change_password: true }]);
});

test("an admin can't create an owner", async () => {
  actAs(await signIn(await person("admin")));
  expect(await createMember({ ...NEW_MEMBER, role: "owner" })).toMatchObject({ ok: false });
  const { rows } = await testPool.query(`SELECT 1 FROM users WHERE email = $1`, [NEW_EMAIL]);

  expect(rows).toEqual([]);
});

test("creating an account with an email in use says so and changes nothing", async () => {
  const taken = await person("member", (await createWorkspace()).id);
  const before = await state(taken);

  actAs(await signIn(await person("admin")));
  const res = await createMember({ ...NEW_MEMBER, email: taken.email });

  expect(res).toMatchObject({
    ok: false,
    fieldErrors: { email: "An account with that email already exists." },
  });
  expect(await state(taken)).toEqual(before);
});

test("a failed membership leaves no account", async () => {
  actAs(await signIn(await person("admin")));
  await withFailingMembershipInserts(async () => {
    await expect(createMember(NEW_MEMBER)).rejects.toThrow("insert refused");
  });
  const { rows } = await testPool.query(`SELECT 1 FROM users WHERE email = $1`, [NEW_EMAIL]);

  expect(rows).toEqual([]);
});

test("the list has the organization's own members and their roles there", async () => {
  const owner = await person("owner");

  await person("member", (await createWorkspace()).id);
  expect(await getMembers(workspace.id)).toMatchObject([{ id: owner.id, role: "owner" }]);
});
