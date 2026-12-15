/// <reference types="bun" />

import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, expect, mock, test } from "bun:test";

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

let configured = true;
const sent: {
  to: string;
  message: { kind: string; url: string; role: string; organization: string; inviter: string };
}[] = [];

mock.module("next/cache", () => ({ revalidatePath: () => {} }));
mock.module("@/lib/email", () => ({
  emailConfigured: () => configured,
  sendAccountEmail: (to: string, message: (typeof sent)[number]["message"]) =>
    sent.push({ to, message }),
}));
const actions = await import("@/app/dashboard/[org]/settings/members/actions");

let org: Awaited<ReturnType<typeof createWorkspace>>;
let owner: TestUser;
let member: TestUser;
let adminCookie: string;
let ownerCookie: string;
let memberCookie: string;

beforeAll(async () => {
  org = await createWorkspace("Inviting");
  owner = await createUser();
  const admin = await createUser();

  member = await createUser();
  await addMember(org.id, owner.id, "owner");
  await addMember(org.id, admin.id, "admin");
  await addMember(org.id, member.id, "member");
  adminCookie = await signIn(admin);
  ownerCookie = await signIn(owner);
  memberCookie = await signIn(member);
}, 15000);
afterAll(cleanup);

const invite = (email: string, role: "owner" | "admin" | "member" = "member") =>
  actions.inviteMember(org.slug, { email, role });
const invitations = await import("@/lib/organizations/invitations");
const list = () => invitations.getInvitations(org.id);

test("admin invites members and admins, owners manage owner invitations", async () => {
  actAs(memberCookie);
  expect((await invite("any@test.example")).ok).toBeFalse();
  actAs(adminCookie);
  expect((await invite("any@test.example", "owner")).ok).toBeFalse();
  expect((await invite(owner.email.toUpperCase())).ok).toBeFalse();
  expect((await invite("invalid")).ok).toBeFalse();
  expect(sent).toHaveLength(0);

  for (const role of ["admin", "member"] as const) {
    const email = role + "@test.example";

    expect(await invite(email.toUpperCase(), role)).toEqual({ ok: true });
    const row = (await list()).find((r) => r.email === email)!;

    expect(row.role).toBe(role);
    expect(sent.at(-1)).toMatchObject({
      to: email,
      message: {
        kind: "invitation",
        organization: "Inviting",
        role,
        url: process.env.BETTER_AUTH_URL + "/invite/" + row.id,
      },
    });
  }

  actAs(ownerCookie);
  expect(await invite("any@test.example", "owner")).toEqual({ ok: true });
  const id = (await list()).find((r) => r.role === "owner")!.id;

  actAs(adminCookie);
  expect((await actions.resendInvitation(org.slug, id)).ok).toBeFalse();
  expect((await actions.cancelInvitation(org.slug, id)).ok).toBeFalse();
  expect((await invite("any@test.example")).ok).toBeFalse();
});

test("replacing an invitation changes the link; re-sending renews the same link for seven days", async () => {
  actAs(ownerCookie);
  const email = "twice@test.example";

  expect((await invite(email)).ok).toBeTrue();
  const first = sent.at(-1)!.message.url;

  expect((await invite(email, "admin")).ok).toBeTrue();
  const second = sent.at(-1)!.message.url;

  expect(second).not.toBe(first);
  const rows = (await list()).filter((r) => r.email === email);

  expect(rows).toHaveLength(1);
  const { id } = rows[0];

  await testPool.query(
    "UPDATE workspace_invitations SET expires_at=now()+interval '1 hour' WHERE id=$1",
    [id],
  );
  expect(await actions.resendInvitation(org.slug, id)).toEqual({ ok: true });
  expect(sent.at(-1)!.message.url).toBe(second);
  const expiration = new Date((await list()).find((r) => r.id === id)!.expiresAt).getTime();

  expect(Math.abs(expiration - Date.now() - 604800000)).toBeLessThan(10000);
  const other = await createWorkspace();

  await addMember(other.id, owner.id, "owner");

  for (const change of [actions.cancelInvitation, actions.resendInvitation]) {
    expect(await change(other.slug, id)).toEqual({ ok: false, error: "Invitation not found." });
  }

  expect(await actions.cancelInvitation(org.slug, id)).toEqual({ ok: true });
  expect((await actions.resendInvitation(org.slug, id)).ok).toBeFalse();
});

test("the plugin and replacement are rolled back together if the session differs from the actor", async () => {
  const { withConnection } = await import("@/lib/db");
  const { viewerForMembership } = await import("@/lib/viewer");
  const actor = await viewerForMembership(owner.id, { workspaceId: org.id });
  const email = "rollback@test.example";

  actAs(ownerCookie);
  expect((await invite(email)).ok).toBeTrue();
  const before = await list();
  const count = sent.length;

  actAs(adminCookie);
  const result = await withConnection((db) =>
    invitations.inviteMember(db, actor!, { email, role: "admin" }),
  );

  expect(result.ok).toBeFalse();
  expect(await list()).toEqual(before);
  expect(sent).toHaveLength(count);
});

test("without SMTP invitations cannot be sent or re-sent", async () => {
  actAs(ownerCookie);
  const old = sent.length;

  configured = false;

  try {
    expect((await invite("new@test.example")).ok).toBeFalse();
    expect((await actions.resendInvitation(org.slug, (await list())[0].id)).ok).toBeFalse();
    expect(sent).toHaveLength(old);
  } finally {
    configured = true;
  }
});

test("removing a member cancels pending invitations", async () => {
  actAs(ownerCookie);
  await testPool.query(
    "INSERT INTO workspace_invitations (workspace_id, email, role, inviter_id, expires_at) VALUES ($1,$2,'member',$3,now()+interval '1 day')",
    [org.id, member.email.toUpperCase(), owner.id],
  );
  expect(await actions.removeMember(org.slug, member.id)).toEqual({ ok: true });
  expect((await list()).some((r) => r.email.toLowerCase() === member.email)).toBeFalse();
});

test("even simultaneous invitations cannot overfill the last slot", async () => {
  actAs(ownerCookie);
  await testPool.query(
    "INSERT INTO workspace_invitations (workspace_id,email,role,inviter_id,expires_at) SELECT $1,n||'@test.example','member',$2,now()+interval '1 day' FROM generate_series(1,$3::int) n",
    [org.id, owner.id, 19 - (await list()).length],
  );
  const results = await Promise.all(
    Array.from({ length: 6 }, () => invite(randomUUID() + "@test.example")),
  );

  expect(results.filter((r) => r.ok)).toHaveLength(1);
  expect(await list()).toHaveLength(20);
  expect((await invite("over@test.example")).ok).toBeFalse();
  expect((await invite("1@test.example")).ok).toBeTrue();
  expect(await list()).toHaveLength(20);
}, 15000);
