/// <reference types="bun" />

import { afterAll, beforeAll, expect, test } from "bun:test";

import {
  addMember,
  cleanup,
  createUser,
  createWorkspace,
  testPool,
  type TestUser,
} from "./harness";

// Loaded after the harness, which sets DATABASE_URL and mocks next/headers.
const { landingPath, rememberOrganization, viewerForMembership, viewerForOnlyMembership } =
  await import("@/lib/viewer");

// A user who owns one organization and is a plain member of another.
let user: TestUser;
let first: { id: string; slug: string };
let second: { id: string; slug: string };

beforeAll(async () => {
  user = await createUser();
  second = await createWorkspace("Second");
  first = await createWorkspace("First");
  await addMember(first.id, user.id, "owner");
  await addMember(second.id, user.id, "member");
});
afterAll(cleanup);

test("the role is the one in the organization asked for", async () => {
  const owner = {
    userId: user.id,
    workspaceId: first.id,
    slug: first.slug,
    organizationName: "First",
    role: "owner",
    isAdmin: true,
    isOwner: true,
    email: user.email,
    name: user.username,
    username: user.username,
    mustChangePassword: false,
  } as const;

  expect(await viewerForMembership(user.id, { slug: first.slug })).toEqual(owner);
  expect(await viewerForMembership(user.id, { workspaceId: first.id })).toEqual(owner);
  expect(await viewerForMembership(user.id, { slug: second.slug })).toMatchObject({
    workspaceId: second.id,
    role: "member",
    isAdmin: false,
    isOwner: false,
  });
});

test("null for an organization the user isn't in", async () => {
  const other = await createWorkspace("Other");

  expect(await viewerForMembership(user.id, { slug: other.slug })).toBeNull();
  expect(await viewerForMembership(user.id, { workspaceId: other.id })).toBeNull();
  expect(await viewerForMembership(user.id, { slug: "no-such-organization" })).toBeNull();
});

test("the only membership is the oldest one, not the oldest organization's", async () => {
  expect((await viewerForOnlyMembership(user.id))?.workspaceId).toBe(first.id);
  expect(await viewerForOnlyMembership((await createUser()).id)).toBeNull();
});

test("null for a disabled account", async () => {
  const disabled = await createUser();

  await addMember(first.id, disabled.id, "owner");
  await testPool.query(`UPDATE users SET disabled_at = now() WHERE id = $1`, [disabled.id]);
  expect(await viewerForMembership(disabled.id, { workspaceId: first.id })).toBeNull();
  expect(await viewerForOnlyMembership(disabled.id)).toBeNull();
});

test("landing: the last-used organization, else the oldest membership, else none", async () => {
  const person = await createUser();
  const lands = () => landingPath(person.id);
  const use = (org: { id: string }) =>
    rememberOrganization({ userId: person.id, workspaceId: org.id });

  expect(await lands()).toBe("/no-organization");

  await addMember(second.id, person.id, "member");
  await addMember(first.id, person.id, "member");
  expect(await lands()).toBe(`/dashboard/${second.slug}`);
  await use(first);
  expect(await lands()).toBe(`/dashboard/${first.slug}`);

  // removed from the one used last
  await testPool.query(`DELETE FROM workspace_members WHERE user_id = $1 AND workspace_id = $2`, [
    person.id,
    first.id,
  ]);
  expect(await lands()).toBe(`/dashboard/${second.slug}`);
});

test("deleting the last-used organization keeps the account", async () => {
  const person = await createUser();
  const gone = await createWorkspace("Gone");

  await rememberOrganization({ userId: person.id, workspaceId: gone.id });
  await testPool.query(`DELETE FROM workspaces WHERE id = $1`, [gone.id]);
  const { rows } = await testPool.query(`SELECT last_workspace_id FROM users WHERE id = $1`, [
    person.id,
  ]);

  expect(rows).toEqual([{ last_workspace_id: null }]);
});

test("remembering the same organization again writes nothing", async () => {
  const person = await createUser();
  const version = async () =>
    (await testPool.query(`SELECT xmin::text AS v FROM users WHERE id = $1`, [person.id])).rows[0]
      .v;
  const before = await version();

  await rememberOrganization({ userId: person.id, workspaceId: first.id });
  const written = await version();

  expect(written).not.toBe(before);
  await rememberOrganization({ userId: person.id, workspaceId: first.id });
  expect(await version()).toBe(written);
});
