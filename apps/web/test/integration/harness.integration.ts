/// <reference types="bun" />

import { afterAll, expect, test } from "bun:test";

import { actAs, cleanup, createUser, signIn } from "./harness";

// Loaded after the harness, which sets DATABASE_URL and mocks next/headers.
const { auth } = await import("@/lib/auth");

afterAll(cleanup);

test("a real session resolves to its user", async () => {
  const user = await createUser();

  actAs(await signIn(user));
  expect((await auth())?.user?.id).toBe(user.id);
  actAs(null);
  expect(await auth()).toBeNull();
});
