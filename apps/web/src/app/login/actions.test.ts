/// <reference types="bun" />

import { APIError } from "better-auth/api";
import { beforeEach, describe, expect, mock, test } from "bun:test";

// signInWithPassword and decideConsent against a fake Better Auth. Without a
// Request, authServer.api throws an APIError on failure; with one (an MCP
// sign-in), it answers with an error Response instead. Both must reach the
// same message.
class Redirect extends Error {
  constructor(readonly url: string) {
    super(`redirect ${url}`);
  }
}

let answer: () => Promise<unknown>;
const signInEmail = mock(
  (_args: { body: { email: string; password: string; oauth_query: string }; request: Request }) =>
    answer(),
);
const signInUsername = mock(() => answer());
const oauth2Consent = mock(() => answer());

mock.module("next/headers", () => ({ headers: async () => new Headers() }));
mock.module("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Redirect(url);
  },
}));
mock.module("@/lib/db", () => ({
  pool: { query: async () => ({ rows: [{ id: "alpha" }, { id: "bravo" }] }) },
}));
mock.module("@/lib/auth", () => ({
  auth: async () => ({ session: { activeOrganizationId: "alpha" } }),
  authServer: { api: { signInUsername, signInEmail, oauth2Consent } },
}));
mock.module("@/lib/viewer", () => ({
  getAccount: async () => ({ mustChangePassword: false }),
  needsVerification: () => false,
  landingPath: async (userId: string) => `/organization-of-${userId}`,
}));

const { signInWithPassword } = await import("./actions");
const { decideConsent } = await import("../oauth/consent/actions");

const OAUTH_QUERY = "client_id=c&sig=s&exp=1";

function form(fields: Record<string, string>): FormData {
  const f = new FormData();

  for (const [k, v] of Object.entries(fields)) f.set(k, v);

  return f;
}

const thrown = (status: "UNAUTHORIZED" | "BAD_REQUEST", body: Record<string, string>) => () =>
  Promise.reject(new APIError(status, body));
const response = (status: number, body: unknown) => () =>
  Promise.resolve(Response.json(body, { status }));

async function redirectOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    if (err instanceof Redirect) return err.url;

    throw err;
  }

  throw new Error("expected a redirect");
}

beforeEach(() => {
  signInEmail.mockClear();
  signInUsername.mockClear();
  oauth2Consent.mockClear();
});

describe("signInWithPassword", () => {
  const signIn = (fields: Record<string, string>) =>
    signInWithPassword({ error: null }, form({ username: " ada ", password: "pw", ...fields }));

  test("email login normalizes the address and continues an MCP request", async () => {
    answer = response(200, { redirect: true, url: "/oauth/consent?x=1" });
    expect(
      await redirectOf(signIn({ username: " Jo@EXAMPLE.COM ", oauth_query: OAUTH_QUERY })),
    ).toBe("/oauth/consent?x=1");
    const { body, request } = signInEmail.mock.calls[0][0];

    expect(body).toEqual({ email: "jo@example.com", password: "pw", oauth_query: OAUTH_QUERY });
    expect(new URL(request.url).pathname).toBe("/api/auth/sign-in/email");
    expect(request.headers.get("accept")).toBe("application/json");
    expect(signInUsername).not.toHaveBeenCalled();
  });
  test("wrong email credentials", async () => {
    answer = thrown("UNAUTHORIZED", { code: "INVALID_EMAIL_OR_PASSWORD" });
    expect((await signIn({ username: "ada@test.example" })).error).toBe(
      "Wrong username, email or password.",
    );
  });

  test("wrong credentials, thrown", async () => {
    answer = thrown("UNAUTHORIZED", { code: "INVALID_USERNAME_OR_PASSWORD" });
    expect(await signIn({})).toEqual({
      error: "Wrong username, email or password.",
      username: "ada",
    });
  });

  test("wrong credentials during an MCP sign-in, as a Response", async () => {
    answer = response(401, { code: "INVALID_USERNAME_OR_PASSWORD" });
    expect(await signIn({ oauth_query: OAUTH_QUERY })).toEqual({
      error: "Wrong username, email or password.",
      username: "ada",
    });
  });

  test("a disabled account, as a Response", async () => {
    answer = response(403, { code: "ACCOUNT_DISABLED" });
    expect((await signIn({ oauth_query: OAUTH_QUERY })).error).toBe(
      "This account is disabled. Ask an administrator.",
    );
  });

  test("an expired sign-in link, as a Response", async () => {
    answer = response(400, { error: "invalid_signature" });
    expect((await signIn({ oauth_query: OAUTH_QUERY })).error).toBe(
      "This sign-in link has expired. Start the connection again from your app.",
    );
  });

  test("an error Response without a JSON body", async () => {
    answer = () => Promise.resolve(new Response("nope", { status: 500 }));
    expect((await signIn({ oauth_query: OAUTH_QUERY })).error).toBe(
      "Could not sign in. Please try again.",
    );
  });

  test("success without an oauth_query goes to the person's landing path", async () => {
    answer = () => Promise.resolve({ token: "t", user: { id: "ada" } });
    expect(await redirectOf(signIn({}))).toBe("/organization-of-ada");
  });

  test("success during an MCP sign-in continues the request", async () => {
    answer = response(200, { redirect: true, url: "/oauth/consent?x=1" });
    expect(await redirectOf(signIn({ oauth_query: OAUTH_QUERY }))).toBe("/oauth/consent?x=1");
  });
});

describe("decideConsent", () => {
  const decide = () =>
    decideConsent(
      { error: null },
      form({ oauth_query: OAUTH_QUERY, decision: "allow", workspaceId: "alpha" }),
    );

  test("a stale choice is refused before asking the provider", async () => {
    const result = await decideConsent(
      { error: null },
      form({ oauth_query: OAUTH_QUERY, decision: "allow", workspaceId: "bravo" }),
    );

    expect(result.error).toContain("another tab");
    expect(oauth2Consent).not.toHaveBeenCalled();
  });
  test("an expired request, thrown", async () => {
    answer = thrown("BAD_REQUEST", { error: "invalid_signature" });
    expect((await decide()).error).toBe(
      "This request has expired. Start the connection again from your app.",
    );
  });

  test("an expired request, as a Response", async () => {
    answer = response(400, { error: "invalid_signature" });
    expect((await decide()).error).toBe(
      "This request has expired. Start the connection again from your app.",
    );
  });

  test("any other refusal", async () => {
    answer = response(400, { error: "invalid_request" });
    expect((await decide()).error).toBe(
      "Could not complete the request. Start the connection again from your app.",
    );
  });

  test("allow redirects to the client", async () => {
    answer = response(200, { redirect_uri: "http://127.0.0.1:5555/cb?code=abc" });
    expect(await redirectOf(decide())).toBe("http://127.0.0.1:5555/cb?code=abc");
  });
});
