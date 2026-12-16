import { randomUUID } from "node:crypto";
import { afterAll, expect, test, mock } from "bun:test";
import { Pool } from "pg";
import { testPool, createUser, cleanup } from "./harness";

const sent: string[] = [];

mock.module("@/lib/email", () => ({
  emailConfigured: () => true,
  sendAccountEmail: (email: string) => sent.push(email),
}));
const { hit, attempt } = await import("@/lib/throttle");
const { authServer, appBaseUrl } = await import("@/lib/auth");
const { forgotPassword } = await import("@/app/forgot-password/actions");
const { signInWithPassword } = await import("@/app/login/actions");

afterAll(cleanup);

test("one atomic counter across processes resets after its window", async () => {
  const other = new Pool({ connectionString: process.env.LIMPET_TEST_DATABASE_URL });
  const key = randomUUID();

  try {
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) => hit(i % 2 ? testPool : other, key, 5, 60)),
    );

    expect(results.filter((x) => x.ok)).toHaveLength(5);
    expect(results.every((x) => x.ok || x.retryAfter > 0)).toBeTrue();
    await testPool.query(
      "UPDATE throttles SET window_start=now()-interval '1 minute' WHERE key=$1",
      [key],
    );
    expect((await hit(testPool, key, 5, 60)).ok).toBeTrue();
  } finally {
    await other.end();
  }
});

test("sign-in action and auth HTTP endpoint share the same counter", async () => {
  const email = randomUUID() + "@test.example";

  for (let i = 0; i < 50; i++) expect(await attempt(testPool, "signin", email)).toBeTrue();

  const form = new FormData();

  form.set("username", email.toUpperCase());
  form.set("password", "anything");
  expect((await signInWithPassword({ error: null }, form)).error).toContain("Too many attempts");
  const response = await authServer.handler(
    new Request(appBaseUrl() + "/api/auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password: "anything" }),
    }),
  );

  expect(response.status).toBe(429);
  expect(
    (await testPool.query("SELECT 1 FROM throttles WHERE key LIKE $1", ["%" + email + "%"])).rows,
  ).toHaveLength(0);
});
test("reset responses are identical when throttled", async () => {
  const { email } = await createUser();
  const form = new FormData();

  form.set("email", email);
  const result = await forgotPassword(null, form);

  for (let i = 0; i < 3; i++) expect(await forgotPassword(null, form)).toEqual(result);

  expect(sent).toEqual([email, email, email]);
});
