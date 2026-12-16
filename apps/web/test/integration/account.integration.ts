/// <reference types="bun" />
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
  type TestUser,
} from "./harness";
import { startApp } from "./app-server";

let configured = true;
const mail: { to: string; message: AccountEmail }[] = [];

mock.module("@/lib/email", () => ({
  emailConfigured: () => configured,
  sendAccountEmail: (to: string, message: AccountEmail) => mail.push({ to, message }),
}));
mock.module("next/cache", () => ({ refresh: () => {} }));
const { updateProfile, changeEmail, deleteMyAccount, leave } =
  await import("@/app/account/actions");
const { verifyEmail } = await import("@/app/verify-email/actions");
const { changePassword } = await import("@/app/change-password/actions");
const { deleteOwnAccount } = await import("@/lib/organizations/accounts");
const { withConnection } = await import("@/lib/db");
const { requireAccount } = await import("@/lib/viewer");

function form(fields: Record<string, string>) {
  const data = new FormData();

  for (const [name, value] of Object.entries(fields)) data.set(name, value);

  return data;
}

async function as(user: TestUser) {
  actAs(await signIn(user));

  return requireAccount();
}

async function profile(user: TestUser) {
  const { rows } = await testPool.query("SELECT email,email_verified,name FROM users WHERE id=$1", [
    user.id,
  ]);

  return rows[0];
}

const change = (email: string, password: string) => changeEmail(null, form({ email, password }));

function token() {
  const message = mail.at(-1)?.message;

  if (message?.kind !== "verify-email") throw new Error("Missing confirmation");

  return new URL(message.url).searchParams.get("token")!;
}

afterEach(async () => {
  configured = true;

  for (const { message, to } of mail)
    if (message.kind === "verify-email")
      await testPool.query(
        "DELETE FROM verifications WHERE identifier LIKE 'change-email:%' AND value LIKE '%' || $1 || '%'",
        [to],
      );

  mail.length = 0;
  await cleanup();
});

for (const verified of [true, false]) {
  test(
    "with SMTP a change requires the new address, original account and password (verified=" +
      verified +
      ")",
    async () => {
      const user = await createUser(),
        other = await createUser();
      const email = "new-" + user.email;

      await testPool.query("UPDATE users SET email_verified=$2 WHERE id=$1", [user.id, verified]);
      const cookie = await signIn(user);

      actAs(cookie);
      expect((await change(email, "wrong")).ok).toBe(false);
      expect((await change(other.email, user.password)).ok).toBe(false);
      expect(mail.length).toBe(0);
      expect((await change(email.toUpperCase(), user.password)).ok).toBe(true);
      expect(mail[0].to).toBe(email);
      expect((await profile(user)).email).toBe(user.email);
      const link = token();

      await as(other);
      expect(await verifyEmail(link)).toBe("invalid");
      actAs(cookie);
      expect(await verifyEmail(link)).toBe("verified");
      expect(await verifyEmail(link)).toBe("invalid");
      expect(await profile(user)).toMatchObject({ email, email_verified: true });
      expect(mail.length).toBe(2);
      expect(mail[1]).toEqual({
        to: user.email,
        message: { kind: "email-changed", newEmail: email },
      });
    },
    15000,
  );
}

test("expired and stale links never replace a new address", async () => {
  const user = await createUser();

  await as(user);
  await change("new-" + user.email, user.password);
  const expired = token();

  await testPool.query(
    "UPDATE verifications SET expires_at=now()-interval '1 day' WHERE identifier LIKE 'change-email:%' AND identifier LIKE $1",
    ["change-email:" + user.id + ":%"],
  );
  expect(await verifyEmail(expired)).toBe("invalid");
  await change("new-" + user.email, user.password);
  const stale = token();

  configured = false;
  const email = "other-" + user.email;

  expect((await change(email.toUpperCase(), user.password)).ok).toBe(true);
  configured = true;
  expect(await verifyEmail(stale)).toBe("invalid");
  expect(await profile(user)).toMatchObject({ email, email_verified: false });
}, 15000);
test("without SMTP an address changes immediately and loses verification", async () => {
  const user = await createUser();

  await testPool.query("UPDATE users SET email_verified=true WHERE id=$1", [user.id]);
  await as(user);
  configured = false;
  const email = "new-" + user.email;

  expect((await change(email.toUpperCase(), user.password)).ok).toBe(true);
  expect(await profile(user)).toMatchObject({ email, email_verified: false });
  expect(mail.length).toBe(0);
});
test("self-service password changes send a notice", async () => {
  const user = await createUser();

  await as(user);
  const newPassword = "new-password";

  await expect(
    changePassword(
      { error: null },
      form({ currentPassword: user.password, newPassword, confirmPassword: newPassword }),
    ),
  ).rejects.toThrow("NEXT_REDIRECT");
  expect(mail[0].to).toBe(user.email);
  expect(mail[0].message.kind).toBe("password-changed");
});
test("names every organization left without an enabled owner", async () => {
  const user = await createUser(),
    other = await createUser();

  await as(user);
  await testPool.query("UPDATE users SET disabled_at=now() WHERE id=$1", [other.id]);

  for (const name of ["Acme", "Bravo"]) {
    const org = await createWorkspace(name);

    await addMember(org.id, user.id, "owner");
    await addMember(org.id, other.id, "owner");
  }

  const result = await deleteMyAccount(null, form({ password: user.password }));

  expect(result.solelyOwned).toEqual(["Acme", "Bravo"]);
  expect(await profile(user)).toBeDefined();
});
test("two owners deleting at once cannot both succeed", async () => {
  const org = await createWorkspace();
  const accounts = [];

  for (let i = 0; i < 2; i++) {
    const user = await createUser();

    await addMember(org.id, user.id, "owner");
    accounts.push(await as(user));
  }

  const results = await Promise.all(
    accounts.map((account) => withConnection((db) => deleteOwnAccount(db, account))),
  );

  expect(results.filter((r) => r.ok).length).toBe(1);
});
test("deletes only your account and credentials while keeping agents", async () => {
  const user = await createUser(),
    other = await createUser();
  const org = await createWorkspace();

  await addMember(org.id, user.id, "member");
  await addMember(org.id, other.id, "owner");
  await as(user);
  await testPool.query("INSERT INTO agents(workspace_id,name,enrolled_by) VALUES($1,'agent',$2)", [
    org.id,
    user.id,
  ]);
  await connectApps(user, org.id);
  expect((await deleteMyAccount(null, form({ password: "wrong" }))).ok).toBe(false);
  await expect(
    deleteMyAccount(null, form({ password: user.password, userId: other.id })),
  ).rejects.toThrow("NEXT_REDIRECT");
  expect(await profile(user)).toBeUndefined();
  expect(await profile(other)).toBeDefined();

  for (const table of [
    "accounts",
    "sessions",
    "workspace_members",
    "oauth_consents",
    "oauth_access_tokens",
    "oauth_refresh_tokens",
    "api_tokens",
  ]) {
    expect(
      (await testPool.query("SELECT 1 FROM " + table + " WHERE user_id=$1", [user.id])).rowCount,
    ).toBe(0);
  }

  expect(
    (await testPool.query("SELECT enrolled_by FROM agents WHERE workspace_id=$1", [org.id])).rows,
  ).toEqual([{ enrolled_by: null }]);
}, 15000);
test("no membership needed for profile changes, direct mutation endpoints closed", async () => {
  const user = await createUser(),
    org = await createWorkspace();
  const cookie = await signIn(user);

  actAs(cookie);
  expect((await leave(null, form({ slug: org.slug }))).ok).toBe(false);
  await addMember(org.id, user.id, "member");
  await expect(leave(null, form({ slug: org.slug }))).rejects.toThrow("NEXT_REDIRECT");
  expect((await updateProfile(null, form({ name: " Jo " }))).ok).toBe(true);
  expect((await profile(user)).name).toBe("Jo");
  const app = await startApp({ LIMPET_SMTP_HOST: "" });

  try {
    expect((await app.get("/account", cookie)).status).toBe(200);
    expect((await app.get("/account")).status).toBe(307);

    for (const endpoint of ["change-email", "delete-user", "update-user", "change-password"]) {
      const response = await fetch(app.origin + "/api/auth/" + endpoint, {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: "{}",
      });

      expect(response.status).toBe(404);
    }
  } finally {
    await app.stop();
  }

  await expect(deleteMyAccount(null, form({ password: user.password }))).rejects.toThrow(
    "NEXT_REDIRECT",
  );
}, 35000);

// Connects an app (consent, access and refresh token) and creates an API token.
async function connectApps(user: TestUser, org: string): Promise<void> {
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

test("the page sits in the last-used organization's dashboard, or alone in none", async () => {
  const user = await createUser(),
    first = await createWorkspace(),
    second = await createWorkspace();
  const cookie = await signIn(user);
  const lastUsed = async () =>
    (await testPool.query("SELECT last_workspace_id FROM users WHERE id=$1", [user.id])).rows[0]
      .last_workspace_id;
  const app = await startApp({ LIMPET_SMTP_HOST: "" });

  try {
    const page = async () => {
      const response = await app.get("/account", cookie);

      expect(response.status).toBe(200);

      return response.text();
    };

    let html = await page();

    expect(html).not.toContain('data-sidebar="sidebar"');
    expect(html).toContain("Your account");

    await addMember(first.id, user.id, "member");
    await addMember(second.id, user.id, "owner");
    await testPool.query("UPDATE users SET last_workspace_id=$2 WHERE id=$1", [user.id, second.id]);
    html = await page();
    expect(html).toContain('data-sidebar="sidebar"');
    expect(html).toContain(`href="/dashboard/${second.slug}/hosts"`);
    expect(html).not.toContain(`href="/dashboard/${first.slug}/hosts"`);
    expect(html).not.toContain('data-active="true"');
    await testPool.query("UPDATE users SET last_workspace_id=NULL WHERE id=$1", [user.id]);
    html = await page();
    expect(html).toContain(`href="/dashboard/${first.slug}/hosts"`);
    await Bun.sleep(200); // anything run after the response
    expect(await lastUsed()).toBeNull();

    await testPool.query("UPDATE users SET must_change_password=true WHERE id=$1", [user.id]);
    const response = await app.get("/account", cookie);

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toContain("/change-password");
  } finally {
    await app.stop();
  }
}, 35000);
