/// <reference types="bun" />
import { afterEach, expect, mock, test } from "bun:test";
import type { AccountEmail } from "@limpet/emails";
import { actAs, cleanup, createUser, signIn, testPool } from "./harness";
import { startApp } from "./app-server";

let enabled = true;
const sent: { to: string; message: AccountEmail }[] = [];

mock.module("@/lib/email", () => ({
  emailConfigured: () => enabled,
  sendAccountEmail: (to: string, message: AccountEmail) => sent.push({ to, message }),
}));
const { auth, authServer, appBaseUrl } = await import("@/lib/auth");
const { forgotPassword } = await import("@/app/forgot-password/actions");
const { resetPassword } = await import("@/app/reset-password/actions");
const { resendVerification, verifyEmail } = await import("@/app/verify-email/actions");
const { signInWithPassword } = await import("@/app/login/actions");

function form(fields: Record<string, string>) {
  const data = new FormData();

  for (const [key, value] of Object.entries(fields)) data.set(key, value);

  return data;
}

function link(kind: "verify-email" | "reset-password", email: string) {
  const mail = sent.at(-1);

  if (mail?.to !== email || mail.message.kind !== kind) throw new Error("Missing account link");

  const url = new URL(mail.message.url);

  expect(url.origin).toBe(new URL(appBaseUrl()).origin);
  expect(url.pathname).toBe("/" + kind);

  return url.searchParams.get("token")!;
}

const forgot = (email: string) => forgotPassword(null, form({ email }));
const newPassword = "a brand new password";
const reset = (token: string) => resetPassword(null, form({ token, newPassword }));

afterEach(async () => {
  for (const mail of sent) {
    if (mail.message.kind === "reset-password")
      await testPool.query("DELETE FROM verifications WHERE identifier=$1", [
        "reset-password:" + new URL(mail.message.url).searchParams.get("token"),
      ]);
  }

  sent.length = 0;
  enabled = true;
  await cleanup();
});

test("known and unknown reset requests agree, only a real account receives a one-use link", async () => {
  const user = await createUser();
  const cookies = [await signIn(user), await signIn(user)];

  await testPool.query("UPDATE users SET must_change_password=true WHERE id=$1", [user.id]);
  const unknown = await forgot("nobody-" + user.email);

  expect(sent.length).toBe(0);
  expect(await forgot(user.email.toUpperCase())).toEqual(unknown);
  const token = link("reset-password", user.email);
  const { rows } = await testPool.query(
    "SELECT extract(epoch from expires_at-now())::int AS ttl FROM verifications WHERE identifier=$1",
    ["reset-password:" + token],
  );

  expect(rows[0].ttl).toBeWithin(3580, 3601);
  expect((await reset(token)).ok).toBe(true);
  expect((await reset(token)).ok).toBe(false);
  expect(sent.length).toBe(2);
  expect(sent[1]).toEqual({
    to: user.email,
    message: { kind: "password-changed", resetUrl: appBaseUrl() + "/forgot-password" },
  });

  for (const cookie of cookies) {
    actAs(cookie);
    expect(await auth()).toBeNull();
  }

  expect(
    (await testPool.query("SELECT must_change_password FROM users WHERE id=$1", [user.id])).rows[0]
      .must_change_password,
  ).toBe(false);
  await expect(signIn(user)).rejects.toThrow();
  expect(await signIn({ ...user, password: newPassword })).toBeTruthy();
}, 15000);

test("expired, invalid and disabled accounts", async () => {
  const user = await createUser();

  await forgot(user.email);
  const token = link("reset-password", user.email);

  await testPool.query(
    "UPDATE verifications SET expires_at=now()-interval '1 hour' WHERE identifier=$1",
    ["reset-password:" + token],
  );
  expect((await reset(token)).ok).toBe(false);
  expect((await reset("invalid")).ok).toBe(false);
  await testPool.query("UPDATE users SET disabled_at=now() WHERE id=$1", [user.id]);
  await forgot(user.email);
  expect((await reset(link("reset-password", user.email))).ok).toBe(true);
  await expect(signIn({ ...user, password: newPassword })).rejects.toThrow("disabled");
});

test("unverified users can sign in by username or email, then verify exactly once", async () => {
  const user = await createUser();

  for (const username of [user.username, user.email, user.email.toUpperCase()]) {
    await expect(
      signInWithPassword({ error: null }, form({ username, password: user.password })),
    ).rejects.toThrow("NEXT_REDIRECT");
  }

  actAs(await signIn(user));
  await resendVerification();
  const token = link("verify-email", user.email);

  expect(await verifyEmail(token)).toBe("verified");
  expect((await auth())?.user.emailVerified).toBe(true);
  expect(await verifyEmail(token)).toBe("already");
  expect(await verifyEmail("invalid")).toBe("invalid");
  const { createEmailVerificationToken } = await import("better-auth/api");
  const expired = await createEmailVerificationToken(
    (await authServer.$context).secret,
    user.email,
    undefined,
    -60,
  );

  expect(await verifyEmail(expired)).toBe("invalid");
}, 15000);

test("without SMTP, login hides reset and public recovery APIs are closed", async () => {
  enabled = false;
  expect((await forgot("any@test.example")).ok).toBe(false);
  const app = await startApp({ LIMPET_SMTP_HOST: "" });

  try {
    expect(await (await app.get("/login")).text()).not.toContain("/forgot-password");
    expect(await (await app.get("/forgot-password")).text()).toContain("administrator");

    for (const endpoint of [
      "request-password-reset",
      "reset-password",
      "send-verification-email",
    ]) {
      const response = await fetch(app.origin + "/api/auth/" + endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });

      expect(response.status).toBe(404);
    }

    expect((await app.get("/api/auth/verify-email?token=bad")).status).toBe(404);
  } finally {
    await app.stop();
  }
}, 35000);

test("the built reset form delivers via SMTP and ignores the browser origin for links", async () => {
  const user = await createUser();
  const { startSmtp } = await import("./smtp");
  const smtp = await startSmtp();

  try {
    const app = await startApp(smtp.env);

    try {
      expect(await (await app.get("/login")).text()).toContain("/forgot-password");

      async function request(email: string) {
        const path = "/forgot-password";
        const html = await (await app.get(path)).text();
        const data = form({ email });

        for (const [, input] of html.matchAll(/<input ([^>]+)>/g)) {
          const name = input.match(/name="([^"]+)"/)?.[1];

          if (name && input.includes('type="hidden"'))
            data.set(
              name,
              (input.match(/value="([^"]*)"/)?.[1] ?? "")
                .replaceAll("&quot;", '"')
                .replaceAll("&amp;", "&"),
            );
        }

        const response = await fetch(app.origin + path, {
          method: "POST",
          headers: { origin: app.origin },
          body: data,
        });

        expect(response.status).toBe(200);
        expect((await response.text()).includes("If there is an account")).toBe(true);
      }

      await request("unknown-" + user.email);
      await request(user.email);
      const mail = await smtp.nextMessage();

      expect(mail.includes("To: " + user.email)).toBe(true);
      expect(mail.includes(appBaseUrl() + "/reset-password?token=")).toBe(true);
      await testPool.query(
        "DELETE FROM verifications WHERE value=$1 AND identifier LIKE 'reset-password:%'",
        [user.id],
      );
    } finally {
      await app.stop();
    }
  } finally {
    smtp.stop();
  }
}, 35000);
