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

const domain = "@" + randomUUID() + ".example";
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
  expect((await invite("any" + domain)).ok).toBeFalse();
  actAs(adminCookie);
  expect((await invite("any" + domain, "owner")).ok).toBeFalse();
  expect((await invite(owner.email.toUpperCase())).ok).toBeFalse();
  expect((await invite("invalid")).ok).toBeFalse();
  expect(sent).toHaveLength(0);

  for (const role of ["admin", "member"] as const) {
    const email = role + domain;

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
  expect(await invite("any" + domain, "owner")).toEqual({ ok: true });
  const id = (await list()).find((r) => r.role === "owner")!.id;

  actAs(adminCookie);
  expect((await actions.resendInvitation(org.slug, id)).ok).toBeFalse();
  expect((await actions.cancelInvitation(org.slug, id)).ok).toBeFalse();
  expect((await invite("any" + domain)).ok).toBeFalse();
});

test("replacing an invitation changes the link; re-sending renews the same link for seven days", async () => {
  actAs(ownerCookie);
  const email = randomUUID() + "@test.example";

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
  expect(await actions.resendInvitation(org.slug, id)).toMatchObject({
    ok: false,
    error: expect.stringContaining("Too many attempts"),
  });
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
  const email = "rollback" + domain;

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
    "INSERT INTO workspace_invitations (workspace_id,email,role,inviter_id,expires_at) SELECT $1,n||$4::text,'member',$2,now()+interval '1 day' FROM generate_series(1,$3::int) n",
    [org.id, owner.id, 19 - (await list()).length, domain],
  );
  const results = await Promise.all(
    Array.from({ length: 6 }, () => invite(randomUUID() + "@test.example")),
  );

  expect(results.filter((r) => r.ok)).toHaveLength(1);
  expect(await list()).toHaveLength(20);
  expect((await invite("over@test.example")).ok).toBeFalse();
  expect((await invite("1" + domain)).ok).toBeTrue();
  expect(await list()).toHaveLength(20);
  const expired = await seedInvitation("expired@test.example");

  await testPool.query(
    "UPDATE workspace_invitations SET expires_at=now()-interval '1 day' WHERE id=$1",
    [expired],
  );
  expect((await actions.resendInvitation(org.slug, expired)).ok).toBeFalse();
  expect(
    (await actions.resendInvitation(org.slug, (await list()).find((r) => r.id !== expired)!.id)).ok,
  ).toBeTrue();
}, 15000);

async function seedInvitation(email: string, role = "admin") {
  const { rows } = await testPool.query<{ id: string }>(
    `INSERT INTO workspace_invitations (workspace_id,email,role,inviter_id,expires_at)
      VALUES ($1,$2,$3,$4,now()+interval '1 day') RETURNING id`,
    [org.id, email, role, owner.id],
  );

  return rows[0].id;
}

const { getAccount } = await import("@/lib/viewer");
const { withConnection } = await import("@/lib/db");

async function accept(id: string) {
  const account = await getAccount();

  return withConnection((db) => invitations.acceptInvitation(db, account!, id));
}

async function roles(userId: string) {
  const { rows } = await testPool.query(
    "SELECT workspace_id,role FROM workspace_members WHERE user_id=$1",
    [userId],
  );

  return rows;
}

test("matching, verified email required at acceptance; only one simultaneous attempt joins", async () => {
  const invitee = await createUser();
  const id = await seedInvitation(invitee.email.toUpperCase());

  actAs(ownerCookie);
  expect(await accept(id)).toEqual({ ok: false, reason: "wrong_address" });
  actAs(await signIn(invitee));
  expect(await accept(id)).toEqual({ ok: false, reason: "unverified" });
  expect(await roles(invitee.id)).toEqual([]);
  await testPool.query("UPDATE users SET email_verified=true WHERE id=$1", [invitee.id]);
  const pair = await Promise.all([accept(id), accept(id)]);

  expect(pair.filter((r) => r.ok)).toEqual([{ ok: true, slug: org.slug }]);
  expect(await roles(invitee.id)).toEqual([{ workspace_id: org.id, role: "admin" }]);
  expect(await accept(id)).toEqual({ ok: false, reason: "not_found" });
});

test("an existing member keeps their role, and an expired invitation cannot be used", async () => {
  const invitee = await createUser();

  await addMember(org.id, invitee.id, "member");
  await testPool.query("UPDATE users SET email_verified=true WHERE id=$1", [invitee.id]);
  actAs(await signIn(invitee));
  const id = await seedInvitation(invitee.email, "owner");

  expect(await accept(id)).toEqual({ ok: true, slug: org.slug });
  expect(await roles(invitee.id)).toEqual([{ workspace_id: org.id, role: "member" }]);
  const expired = await seedInvitation(invitee.email);

  await testPool.query(
    "UPDATE workspace_invitations SET expires_at=now()-interval '1 hour' WHERE id=$1",
    [expired],
  );
  expect(await accept(expired)).toEqual({ ok: false, reason: "expired" });
});

test("a closed sign-up allows only the invitation address and gives no memberships or verification", async () => {
  actAs(null);
  const { signUp } = await import("@/app/signup/actions");
  const tag = randomUUID().slice(0, 8);
  const username = "invited_" + tag;
  const email = username + "@test.example";
  const id = await seedInvitation(email.toUpperCase());
  const next = "/invite/" + id;
  const password = "invitation-password";
  const form = new FormData();

  form.set("username", username);
  form.set("password", password);
  form.set("next", next);
  form.set("email", "wrong-" + email);

  try {
    expect((await signUp({ error: null }, form)).error).toBeTruthy();
    form.set("email", email);
    await expect(signUp({ error: null }, form)).rejects.toMatchObject({
      digest: expect.stringContaining(";" + next + ";"),
    });
    const { rows } = await testPool.query(
      "SELECT id,email,email_verified FROM users WHERE username=$1",
      [username],
    );

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ email, email_verified: false });
    expect(await roles(rows[0].id)).toEqual([]);
    const { signInWithPassword } = await import("@/app/login/actions");

    await expect(signInWithPassword({ error: null }, form)).rejects.toMatchObject({
      digest: expect.stringContaining(";" + next + ";"),
    });
  } finally {
    await testPool.query("DELETE FROM users WHERE username=$1", [username]);
  }
});

test("a wrong account sees no address and can sign out; invalid links all give the same result", async () => {
  const { startApp } = await import("./app-server");
  const app = await startApp();

  try {
    const email = "private-" + randomUUID() + "@test.example";
    const id = await seedInvitation(email);
    const path = "/invite/" + id;
    const before = await list();
    const wrong = await (await app.get(path, ownerCookie)).text();

    expect(wrong).toContain("This invitation was sent to a different address.");
    expect(wrong).toContain("Sign out");
    expect(wrong).not.toContain(email);
    expect(await list()).toEqual(before);
    const signedOut = await (await app.get(path)).text();

    expect(signedOut).toContain("/login?next=");
    expect(signedOut).toContain("/signup?next=");
    expect(signedOut).not.toContain(email);
    const invalid = [randomUUID(), "bad-id"];

    for (const state of ["expired", "accepted", "canceled"]) {
      const invalidId = await seedInvitation(email);

      await testPool.query(
        state === "expired"
          ? "UPDATE workspace_invitations SET expires_at=now()-interval '1 hour' WHERE id=$1"
          : "UPDATE workspace_invitations SET status=$2 WHERE id=$1",
        state === "expired" ? [invalidId] : [invalidId, state],
      );
      invalid.push(invalidId);
    }

    for (const invalidId of invalid) {
      expect(await (await app.get("/invite/" + invalidId, ownerCookie)).text()).toContain(
        "This invitation is no longer valid.",
      );
    }
  } finally {
    await app.stop();
  }
}, 30000);

test("unverified recipients request a verification link returning to the invitation", async () => {
  const user = await createUser();
  const id = await seedInvitation(user.email);
  const cookie = await signIn(user);

  actAs(cookie);
  const { verifyForInvitation, joinOrganization } = await import("@/app/invite/[id]/actions");

  await expect(verifyForInvitation(id)).rejects.toMatchObject({
    digest: expect.stringContaining("/invite/" + id),
  });
  const mail = sent.at(-1)!;

  expect(mail.to).toBe(user.email);
  expect(mail.message.kind).toBe("verify-email");
  const link = new URL(mail.message.url);

  expect(link.pathname).toBe("/verify-email");
  expect(link.searchParams.get("next")).toBe("/invite/" + id);
  expect(await roles(user.id)).toEqual([]);
  const { startApp } = await import("./app-server");
  const app = await startApp({
    LIMPET_SMTP_HOST: "127.0.0.1",
    LIMPET_SMTP_FROM: "test@test.example",
  });

  try {
    const path = "/invite/" + id;

    expect(await (await app.get(path, cookie)).text()).toContain("Send verification email");
    const verified = await app.get(link.pathname + link.search, cookie);

    expect(verified.headers.get("location")).toBe(path);
    expect(await (await app.get(path, cookie)).text()).toContain("Accept invitation");
    await expect(joinOrganization(id)).rejects.toMatchObject({
      digest: expect.stringContaining(";/dashboard/" + org.slug + ";"),
    });
    expect(await roles(user.id)).toEqual([{ workspace_id: org.id, role: "admin" }]);
  } finally {
    await app.stop();
  }
}, 30000);
