/// <reference types="bun" />

import { afterEach, beforeEach, expect, mock, test } from "bun:test";

import { MEMBER_ERRORS } from "@/lib/organizations/member-input";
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

// The server actions around lib/organizations: who is signed in, what the
// form sent, and which function runs. The rules themselves are in
// members.integration.ts.

mock.module("next/cache", () => ({ revalidatePath: () => {} }));

// Loaded after the harness, which sets DATABASE_URL and mocks next/headers.
const {
  addExistingMember,
  createMember,
  deleteMemberAccount,
  removeMember,
  resetMemberPassword,
  setMemberDisabled,
  setMemberRole,
} = await import("@/app/dashboard/[org]/settings/members/actions");
const { pool } = await import("@/lib/db");

const NEW_DOMAIN = "actions.example";
const newMember = () => ({
  username: "new_member",
  email: `new-member@${NEW_DOMAIN}`,
  name: "New Member",
  role: "member",
  password: "temporary-password",
});

let workspace: { id: string; slug: string };

beforeEach(async () => {
  workspace = await createWorkspace();
});
afterEach(async () => {
  await testPool.query(`DELETE FROM users WHERE email LIKE '%@' || $1`, [NEW_DOMAIN]);
  await cleanup();
});

async function person(role: Role): Promise<TestUser> {
  const user = await createUser();

  await addMember(workspace.id, user.id, role);

  return user;
}

async function state(user: TestUser) {
  const { rows } = await testPool.query(
    `SELECT u.id, m.role, u.disabled_at IS NOT NULL AS disabled, u.must_change_password
       FROM users u LEFT JOIN workspace_members m ON m.user_id = u.id
      WHERE u.id = $1`,
    [user.id],
  );

  return rows[0];
}

const unchanged = { role: "admin", disabled: false, must_change_password: false };
const CHANGES: [string, (id: string) => Promise<{ ok: boolean }>, object | undefined][] = [
  ["role", (id) => setMemberRole(workspace.slug, id, "member"), { ...unchanged, role: "member" }],
  [
    "password",
    (id) => resetMemberPassword(workspace.slug, id, "another-password"),
    { ...unchanged, must_change_password: true },
  ],
  [
    "disable",
    (id) => setMemberDisabled(workspace.slug, id, true),
    { ...unchanged, disabled: true },
  ],
  ["remove", (id) => removeMember(workspace.slug, id), { ...unchanged, role: null }],
  ["delete", (id) => deleteMemberAccount(workspace.slug, id), undefined],
];

test.each(CHANGES)("does what it says for an administrator: %s", async (_name, change, after) => {
  const target = await person("admin");

  actAs(await signIn(await person("admin")));
  expect(await change(target.id)).toEqual({ ok: true });
  expect(await state(target)).toEqual(after && { id: target.id, ...after });
});

test.each(CHANGES)("is refused for a member and when signed out: %s", async (_name, change) => {
  const target = await person("admin");
  const before = await state(target);

  actAs(await signIn(await person("member")));
  expect(await change(target.id)).toMatchObject({ ok: false });
  actAs(null);
  expect(await change(target.id)).toMatchObject({ ok: false });
  expect(await state(target)).toEqual(before);
});

test("an administrator deletes no owner's account, nor one used where they run nothing", async () => {
  const elsewhere = (await createWorkspace()).id;
  const [owner, shared, outsider] = [
    await person("owner"),
    await person("member"),
    await createUser(),
  ];

  await addMember(elsewhere, shared.id, "member");
  await addMember(elsewhere, outsider.id, "member");
  actAs(await signIn(await person("admin")));

  for (const [user, error] of [
    [owner, MEMBER_ERRORS.ownerOnly],
    [shared, MEMBER_ERRORS.sharedAccount],
    [outsider, MEMBER_ERRORS.notFound],
  ] as const) {
    expect(await deleteMemberAccount(workspace.slug, user.id)).toEqual({ ok: false, error });
    expect(await state(user)).toMatchObject({ id: user.id });
  }
});

test("only administrators add accounts, new or existing", async () => {
  const existing = await createUser();

  actAs(await signIn(await person("member")));
  expect(await createMember(workspace.slug, newMember())).toMatchObject({ ok: false });
  expect(await addExistingMember(workspace.slug, existing.username, "member")).toMatchObject({
    ok: false,
  });
  actAs(await signIn(await person("owner")));
  expect(await createMember(workspace.slug, newMember())).toEqual({ ok: true });
  expect(await addExistingMember(workspace.slug, existing.username, "member")).toEqual({
    ok: true,
  });
  expect(await state(existing)).toMatchObject({ role: "member" });
});

test("a problem with a field names the field", async () => {
  const taken = await createUser();
  const target = await person("member");

  actAs(await signIn(await person("admin")));
  const error = "An account with that email already exists.";

  expect(await createMember(workspace.slug, { ...newMember(), email: taken.email })).toEqual({
    ok: false,
    error,
    fieldErrors: { email: error },
  });
  expect(
    await createMember(workspace.slug, { ...newMember(), username: taken.username }),
  ).toMatchObject({
    fieldErrors: { username: "That username is taken." },
  });
  expect(await createMember(workspace.slug, { ...newMember(), role: "superuser" })).toMatchObject({
    fieldErrors: { role: "Pick a role." },
  });
  expect(await resetMemberPassword(workspace.slug, target.id, "short")).toMatchObject({
    fieldErrors: { password: "Use at least 8 characters." },
  });
});

// Better Auth signs the account up on a connection of its own. An action
// that held one meanwhile would need two, so a few at once could use up the
// pool (lib/db.ts) and wait for each other forever.
test("creating an account needs only one connection at a time", async () => {
  actAs(await signIn(await person("admin")));
  const others = await Promise.all(
    Array.from({ length: pool.options.max - 1 }, () => pool.connect()),
  );

  try {
    expect(await createMember(workspace.slug, newMember())).toEqual({ ok: true });
  } finally {
    for (const client of others) client.release();
  }
});
