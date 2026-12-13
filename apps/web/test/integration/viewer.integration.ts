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
const { viewerForMembership, viewerForOnlyMembership } = await import("@/lib/viewer");

// A user who owns one organization and is a plain member of another.
let user: TestUser;
let first: { id: string; slug: string };
let second: { id: string; slug: string };

async function organization(name: string) {
  const { id } = await createWorkspace(name);
  const { rows } = await testPool.query<{ slug: string }>(
    `SELECT slug FROM workspaces WHERE id = $1`,
    [id],
  );

  return { id, slug: rows[0].slug };
}

beforeAll(async () => {
  user = await createUser();
  second = await organization("Second");
  first = await organization("First");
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
  const other = await organization("Other");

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
