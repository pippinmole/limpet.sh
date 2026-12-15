import { afterEach, expect, mock, test } from "bun:test";
import type { AccountEmail } from "@upkeep/emails";
import { actAs, addMember, cleanup, createUser, createWorkspace, signIn, testPool } from "./harness";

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
  delete process.env.SW_HOSTED;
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
  process.env.SW_HOSTED = "true";
  const response = await signUp({ error: null }, signUpForm(email));
  expect(response.error).toBeNull();
  expect(mail[0]?.kind).toBe("verify-email");
  const signup = await testPool.query("SELECT id, email_verified, open_signup_at FROM users WHERE email=$1", [email]);
  expect(signup.rowCount).toBe(1);
  expect(signup.rows[0].open_signup_at).toBeInstanceOf(Date);
  expect(signup.rows[0].email_verified).toBe(false);
  expect((await testPool.query("SELECT 1 FROM workspace_members WHERE user_id=$1", [signup.rows[0].id])).rowCount).toBe(0);
  expect(await signUp({ error: null }, signUpForm(email))).toEqual(response);
  expect(mail[1]?.kind).toBe("reset-password");
  const message = mail[0];
  if (message.kind !== "verify-email") throw new Error("Missing link");
  expect(await verifyEmail(new URL(message.url).searchParams.get("token")!)).toBe("verified");
  expect((await testPool.query("SELECT email_verified FROM users WHERE email=$1", [email])).rows).toEqual([{email_verified:true}]);
});

test("hosted gates revoke access for an existing unverified session", async () => {
  const user = await createUser();
  const workspace = await createWorkspace();
  await addMember(workspace.id, user.id, "owner");
  actAs(await signIn(user));
  process.env.SW_HOSTED = "true";
  await expect(requireAccount()).rejects.toThrow("NEXT_REDIRECT");
  await expect(requireActionViewer(workspace.slug)).rejects.toThrow(/verify/i);
  expect(await viewerForMembership(user.id, { slug: workspace.slug })).toBeNull();
});

test("hosted organization creation counts ownership atomically and applies the server limit", async () => {
  const user = await createUser();
  const existing = await createWorkspace();
  await addMember(existing.id, user.id, "member");
  await testPool.query("UPDATE users SET email_verified=true WHERE id=$1", [user.id]);
  const account = { userId: user.id, email: user.email, username: user.username, name: user.username, mustChangePassword: false, emailVerified: true };
  process.env.SW_HOSTED = "true";
  const options = Array.from({ length: 4 }, () => {
    const slug = "test-" + crypto.randomUUID().slice(0, 12);
    slugs.push(slug);
    return { slug, name: slug };
  });
  const results = await Promise.all(options.map((input) => withConnection((db) => createOrganization(db, account, input))));
  expect(results.filter((r) => r.ok)).toHaveLength(3);
  expect((await testPool.query("SELECT host_limit FROM workspaces WHERE slug=ANY($1)", [slugs])).rows).toEqual(Array.from({length:3},()=>({host_limit:5})));
  expect((await testPool.query("SELECT host_limit FROM workspaces WHERE id=$1", [existing.id])).rows).toEqual([{host_limit:null}]);
});
