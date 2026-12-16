import { afterEach, expect, mock, test } from "bun:test";
import type { AccountEmail } from "@limpet/emails";
import {
  actAs,
  addMember,
  cleanup,
  createUser,
  createWorkspace,
  signIn,
  testPool,
} from "./harness";

const mail: AccountEmail[] = [];

mock.module("@/lib/email", () => ({
  sendAccountEmail: (_to: string, message: AccountEmail) => mail.push(message),
  emailConfigured: () => true,
}));
const { createOrganization } = await import("@/lib/organizations/manage");
const { requireAccount, requireActionViewer, viewerForMembership } = await import("@/lib/viewer");
const { withConnection } = await import("@/lib/db");
const { signUp } = await import("@/app/signup/actions");
const { verifyEmail } = await import("@/app/verify-email/actions");

const emails: string[] = [];
const slugs: string[] = [];

afterEach(async () => {
  delete process.env.LIMPET_HOSTED;
  await testPool.query("DELETE FROM users WHERE email = ANY($1)", [emails.splice(0)]);
  await testPool.query("DELETE FROM workspaces WHERE slug = ANY($1)", [slugs.splice(0)]);
  mail.length = 0;
  await cleanup();
});

function signUpForm(email: string) {
  const form = new FormData();

  form.set("email", email);
  form.set("password", "a safe fixture password");

  return form;
}

test("hosted sign-ups receive mail without creating a seeded membership or disclosing duplicates", async () => {
  const email = `new-${crypto.randomUUID()}@test.example`;

  emails.push(email);
  process.env.LIMPET_HOSTED = "true";
  const response = await signUp({ error: null }, signUpForm(email));

  expect(response.error).toBeNull();
  expect(mail[0]?.kind).toBe("verify-email");
  const signup = await testPool.query(
    "SELECT id, email_verified, open_signup_at FROM users WHERE email=$1",
    [email],
  );

  expect(signup.rowCount).toBe(1);
  expect(signup.rows[0].open_signup_at).toBeInstanceOf(Date);
  expect(signup.rows[0].email_verified).toBe(false);
  expect(
    (await testPool.query("SELECT 1 FROM workspace_members WHERE user_id=$1", [signup.rows[0].id]))
      .rowCount,
  ).toBe(0);
  expect(await signUp({ error: null }, signUpForm(email))).toEqual(response);
  expect(mail[1]?.kind).toBe("reset-password");
  const message = mail[0];

  if (message.kind !== "verify-email") throw new Error("Missing link");

  expect(await verifyEmail(new URL(message.url).searchParams.get("token")!)).toBe("verified");
  expect(
    (await testPool.query("SELECT email_verified FROM users WHERE email=$1", [email])).rows,
  ).toEqual([{ email_verified: true }]);
});

test("hosted gates revoke access for an existing unverified session", async () => {
  const user = await createUser();
  const workspace = await createWorkspace();

  await addMember(workspace.id, user.id, "owner");
  actAs(await signIn(user));
  process.env.LIMPET_HOSTED = "true";
  await expect(requireAccount()).rejects.toThrow("NEXT_REDIRECT");
  await expect(requireActionViewer(workspace.slug)).rejects.toThrow(/verify/i);
  expect(await viewerForMembership(user.id, { slug: workspace.slug })).toBeNull();
});

test("hosted organization creation counts ownership atomically and applies the server limit", async () => {
  const user = await createUser();
  const existing = await createWorkspace();

  await addMember(existing.id, user.id, "member");
  await testPool.query("UPDATE users SET email_verified=true WHERE id=$1", [user.id]);
  const account = {
    userId: user.id,
    email: user.email,
    username: user.username,
    name: user.username,
    mustChangePassword: false,
    emailVerified: true,
  };

  process.env.LIMPET_HOSTED = "true";
  const options = Array.from({ length: 4 }, () => {
    const slug = "test-" + crypto.randomUUID().slice(0, 12);

    slugs.push(slug);

    return { slug, name: slug };
  });
  const results = await Promise.all(
    options.map((input) => withConnection((db) => createOrganization(db, account, input))),
  );

  expect(results.filter((r) => r.ok)).toHaveLength(3);
  expect(
    (await testPool.query("SELECT host_limit FROM workspaces WHERE slug=ANY($1)", [slugs])).rows,
  ).toEqual(Array.from({ length: 3 }, () => ({ host_limit: 5 })));
  expect(
    (await testPool.query("SELECT host_limit FROM workspaces WHERE id=$1", [existing.id])).rows,
  ).toEqual([{ host_limit: null }]);
});

test("hosted owner promotion and invitation acceptance enforce the same ownership limit", async () => {
  const actor = await createUser();
  const user = await createUser();

  await testPool.query("UPDATE users SET email_verified=true WHERE id=ANY($1::uuid[])", [
    [actor.id, user.id],
  ]);
  const orgs = await Promise.all(Array.from({ length: 13 }, () => createWorkspace()));

  for (const [index, workspace] of orgs.entries())
    await addMember(workspace.id, user.id, index < 3 ? "owner" : "member");

  const managing = orgs[3];
  const invited = await createWorkspace();

  await addMember(managing.id, actor.id, "owner");
  await addMember(invited.id, actor.id, "owner");
  const invitation = await testPool.query(
    "INSERT INTO workspace_invitations (workspace_id,email,role,inviter_id,expires_at) VALUES ($1,$2,'owner',$3,now()+interval '1 day') RETURNING id",
    [invited.id, user.email, actor.id],
  );
  const { changeRole, addExistingAccount } = await import("@/lib/organizations/membership");
  const { acceptInvitation } = await import("@/lib/organizations/invitations");
  const { resetPassword, setAccountDisabled, deleteAccount, createAccount } =
    await import("@/lib/organizations/accounts");

  process.env.LIMPET_HOSTED = "true";
  const viewer = (await viewerForMembership(actor.id, { slug: managing.slug }))!;
  const account = {
    userId: user.id,
    email: user.email,
    username: user.username,
    name: user.username,
    mustChangePassword: false,
    emailVerified: true,
  };

  await withConnection(async (db) => {
    expect((await changeRole(db, viewer, user.id, "owner")).ok).toBe(false);
    expect(await acceptInvitation(db, account, invitation.rows[0].id)).toEqual({
      ok: false,
      reason: "owner_limit",
    });
    expect((await addExistingAccount(db, viewer, user.email, "member")).ok).toBe(false);
    expect((await resetPassword(db, viewer, user.id, "another password")).ok).toBe(false);
    expect((await setAccountDisabled(db, viewer, user.id, true)).ok).toBe(false);
    expect((await deleteAccount(db, viewer, user.id)).ok).toBe(false);
    expect(
      (
        await createAccount(db, viewer, {
          username: "another",
          email: "another@test.example",
          name: "Another",
          password: "another password",
          role: "member",
        })
      ).ok,
    ).toBe(false);
  });
  expect(
    (
      await testPool.query("SELECT status FROM workspace_invitations WHERE id=$1", [
        invitation.rows[0].id,
      ])
    ).rows,
  ).toEqual([{ status: "pending" }]);
});

test("hosted accepts email credentials and declines username credentials", async () => {
  const user = await createUser();

  process.env.LIMPET_HOSTED = "true";
  const { authServer } = await import("@/lib/auth");

  await expect(signIn(user)).rejects.toThrow("Sign in with your email address");
  const result = await authServer.api.signInEmail({
    body: { email: user.email, password: user.password },
  });

  expect(result.user.id).toBe(user.id);
});

test("the built hosted app requires configuration and verifies existing sessions before dashboard access", async () => {
  const { startApp } = await import("./app-server");

  await expect(
    startApp({
      LIMPET_HOSTED: "true",
      LIMPET_SMTP_HOST: "",
      LIMPET_TRUSTED_PROXIES: "",
      LIMPET_SECRETS_KEY: "",
    }),
  ).rejects.toThrow("The app exited");
  const user = await createUser();
  const workspace = await createWorkspace();
  const existing = await signIn(user);

  await addMember(workspace.id, user.id, "owner");
  const app = await startApp({
    LIMPET_HOSTED: "true",
    LIMPET_SMTP_HOST: "127.0.0.1",
    LIMPET_SMTP_FROM: "test@test.example",
    LIMPET_SMTP_SECURITY: "none",
    LIMPET_TRUSTED_PROXIES: "127.0.0.1",
    LIMPET_SECRETS_KEY: Buffer.alloc(32, 42).toString("base64"),
  });

  try {
    for (const path of ["/signup", "/login"]) {
      const markup = await (await app.get(path)).text();

      expect(markup).toContain('type="email"');
      expect(markup).not.toContain("Username");
    }

    for (const path of ["/account", "/new", "/dashboard/hosts", "/dashboard/" + workspace.slug]) {
      expect((await app.get(path, existing)).headers.get("location")).toBe("/verify-email");
    }

    const response = await fetch(app.origin + "/api/auth/sign-up/email", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Test",
        email: "ignored@test.example",
        password: "random password",
      }),
    });

    expect(response.status).toBe(404);
    await testPool.query("UPDATE users SET email_verified=true WHERE id=$1", [user.id]);
    expect((await app.get("/dashboard/" + workspace.slug, existing)).status).toBe(200);
  } finally {
    await app.stop();
  }
}, 20000);
