/// <reference types="bun" />

import { beforeEach, describe, expect, mock, test } from "bun:test";

import type { Account } from "./viewer";

// The viewer lookups against a fake pool: the SQL is the real module's, the
// rows are the test's. test/integration/viewer.integration.ts runs the SQL.
type MembershipRow = {
  workspace_id: string;
  slug: string;
  organization_name: string;
  role: string;
  must_change_password: boolean;
  disabled: boolean;
  suspended?: boolean;
  email: string;
  name: string;
  username: string | null;
};

const USER = "11111111-1111-4111-8111-111111111111";
const CLIENT = "https://claude.ai/oauth/claude-code-client-metadata";
const WORKSPACE = "22222222-2222-4222-8222-222222222222";
const TOKEN = "upk_aBcDeFgHiJkLmNoPqRsTuVwXyZ";
const TOKEN_ID = "44444444-4444-4444-8444-444444444444";

// By user id; a user without one has no membership.
let tokenWorkspace: string | null;
let memberships: Record<string, MembershipRow>;
let accounts: Record<string, Account>; // enabled ones, by user id
let signedInAs: string | null;
let clients: { clientId: string; userId: string; id: string; name: string }[];

const query = mock(async (sql: string, params: unknown[] = []) => {
  // mayCreateOrganization: how many organizations the user owns. None here.
  if (sql.includes("AS owned FROM workspace_members")) return { rows: [{ owned: 0 }] };

  if (
    sql.includes("FROM workspaces w JOIN workspace_members") &&
    sql.includes("w.suspended_at IS NOT NULL")
  ) {
    const m = memberships[String(params[1])];

    return { rows: m?.suspended && m.slug === params[0] ? [m] : [] };
  }

  if (sql.includes("FROM workspace_members")) {
    const m = memberships[String(params[0])];

    if (m?.suspended && sql.includes("w.suspended_at IS NULL")) return { rows: [] };

    if (
      sql.includes("FROM api_tokens") &&
      (params[1] !== TOKEN_ID || tokenWorkspace !== m?.workspace_id)
    )
      return { rows: [] };

    return { rows: m ? [m] : [] };
  }

  if (/\bFROM users\b/.test(sql)) {
    const a = accounts[String(params[0])];

    return { rows: a ? [a] : [] };
  }

  if (sql.includes("FROM oauth_clients")) {
    return {
      rows: clients
        .filter((c) => c.clientId === params[0] && c.userId === params[1])
        .map((c) => ({ id: c.id, name: c.name })),
    };
  }

  throw new Error(`unexpected query: ${sql}`);
});

// The API key plugin's verify, as far as getMcpApiTokenViewer sees it:
// valid: false for an unknown (or revoked), disabled or expired key.
type TokenRow = {
  id: string;
  referenceId: string;
  name: string | null;
  enabled: boolean;
  expiresAt: Date | null;
};
let tokens: Record<string, TokenRow>;

const verifyApiKey = mock(async ({ body }: { body: { key: string } }) => {
  const t = tokens[body.key];

  if (!t || !t.enabled || (t.expiresAt && t.expiresAt.getTime() < Date.now())) {
    return { valid: false, error: { code: "INVALID_API_KEY" }, key: null };
  }

  return { valid: true, error: null, key: t };
});

mock.module("./db", () => ({ pool: { query } }));
mock.module("./auth", () => ({
  API_TOKEN_PREFIX: "upk_",
  auth: async () => (signedInAs ? { user: { id: signedInAs } } : null),
  authServer: { api: { verifyApiKey } },
}));

const {
  bearerApiToken,
  getAccount,
  getMcpApiTokenViewer,
  getMcpViewer,
  getViewer,
  ForbiddenError,
  landingPath,
  orRefusal,
  requireAccount,
  requireActionViewer,
  requireAdmin,
  requireOwner,
  requireViewer,
  viewerForMembership,
} = await import("./viewer");

const member = (over: Partial<MembershipRow> = {}): MembershipRow => ({
  workspace_id: WORKSPACE,
  slug: "acme",
  organization_name: "Acme",
  role: "member",
  must_change_password: false,
  disabled: false,
  email: "m@example.com",
  name: "M",
  username: "m",
  ...over,
});

const account = (over: Partial<Account> = {}): Account => ({
  userId: USER,
  email: "m@example.com",
  name: "M",
  username: "m",
  mustChangePassword: false,
  emailVerified: false,
  ...over,
});

beforeEach(() => {
  tokenWorkspace = WORKSPACE;
  memberships = { [USER]: member() };
  accounts = { [USER]: account() };
  signedInAs = USER;
  query.mockClear();
  clients = [{ clientId: CLIENT, userId: USER, id: "client-row-id", name: "Claude Code" }];
  tokens = {
    [TOKEN]: { id: TOKEN_ID, referenceId: USER, name: "nightly", enabled: true, expiresAt: null },
  };
  verifyApiKey.mockClear();
});

describe("viewerForMembership", () => {
  const viewerFor = (id: string) => viewerForMembership(id, { workspaceId: WORKSPACE });

  test("an enabled member, with the organization and the account's flags", async () => {
    expect(await viewerFor(USER)).toEqual({
      userId: USER,
      workspaceId: WORKSPACE,
      slug: "acme",
      organizationName: "Acme",
      role: "member",
      isAdmin: false,
      isOwner: false,
      email: "m@example.com",
      name: "M",
      username: "m",
      mustChangePassword: false,
    });
  });

  test.each([
    ["owner", true, true],
    ["admin", true, false],
    ["member", false, false],
  ])("%s: isAdmin %p, isOwner %p", async (role, isAdmin, isOwner) => {
    memberships[USER] = member({ role });
    expect(await viewerFor(USER)).toMatchObject({ role, isAdmin, isOwner });
  });

  test("null without a membership", async () => {
    memberships = {};
    expect(await viewerFor(USER)).toBeNull();
  });

  test("null for a disabled account", async () => {
    memberships[USER] = member({ disabled: true });
    expect(await viewerFor(USER)).toBeNull();
  });

  test("null for an unknown role", async () => {
    memberships[USER] = member({ role: "superuser" });
    expect(await viewerFor(USER)).toBeNull();
  });
});

describe("getMcpViewer", () => {
  const claims = {
    sub: USER,
    azp: CLIENT,
    upkeep_org: WORKSPACE,
    scope: "mcp:read offline_access",
  };

  test("resolves the user and the OAuth client", async () => {
    expect(await getMcpViewer(claims)).toMatchObject({
      userId: USER,
      role: "member",
      credential: {
        kind: "oauth",
        clientId: CLIENT,
        oauthClientId: "client-row-id",
        clientName: "Claude Code",
        scopes: ["mcp:read", "offline_access"],
      },
    });
  });

  test("a temporary password still resolves, flagged", async () => {
    memberships[USER] = member({ must_change_password: true });
    expect((await getMcpViewer(claims))?.mustChangePassword).toBe(true);
  });

  test("null (401) for a disabled user", async () => {
    memberships[USER] = member({ disabled: true });
    expect(await getMcpViewer(claims)).toBeNull();
  });

  test("null (401) without a membership", async () => {
    memberships = {};
    expect(await getMcpViewer(claims)).toBeNull();
  });

  test("null (401) when the consent or the client is gone", async () => {
    clients = [];
    expect(await getMcpViewer(claims)).toBeNull();
  });

  test("null for claims without a uuid subject or a client", async () => {
    expect(await getMcpViewer({ ...claims, sub: "not-a-uuid" })).toBeNull();
    expect(await getMcpViewer({ ...claims, sub: undefined })).toBeNull();
    expect(await getMcpViewer({ ...claims, upkeep_org: undefined })).toBeNull();
    expect(await getMcpViewer({ ...claims, azp: undefined })).toBeNull();
  });
});

describe("bearerApiToken", () => {
  const req = (authorization?: string) =>
    new Request("http://localhost/api/mcp", {
      method: "POST",
      headers: authorization ? { authorization } : {},
    });

  test("an upk_ bearer credential is an API token", () => {
    expect(bearerApiToken(req(`Bearer ${TOKEN}`))).toBe(TOKEN);
    expect(bearerApiToken(req(`bearer ${TOKEN}`))).toBe(TOKEN);
  });

  test("any other bearer credential goes to OAuth (null)", () => {
    expect(bearerApiToken(req("Bearer eyJhbGciOiJFZERTQSJ9.e30.sig"))).toBeNull();
    expect(bearerApiToken(req(`Basic ${TOKEN}`))).toBeNull();
    expect(bearerApiToken(req(`Bearer x${TOKEN}`))).toBeNull();
    expect(bearerApiToken(req())).toBeNull();
  });
});

describe("getMcpApiTokenViewer", () => {
  test("resolves the token's user, with the token as the credential", async () => {
    expect(await getMcpApiTokenViewer(TOKEN)).toMatchObject({
      userId: USER,
      role: "member",
      credential: {
        kind: "api_token",
        clientId: TOKEN_ID,
        apiTokenId: TOKEN_ID,
        clientName: "nightly",
        scopes: ["mcp:read"],
      },
    });
    expect(verifyApiKey).toHaveBeenCalledWith({ body: { key: TOKEN } });
  });

  test("a token cannot fall back to another membership", async () => {
    for (tokenWorkspace of [null, USER]) expect(await getMcpApiTokenViewer(TOKEN)).toBeNull();
  });

  test("a never-expiring token and one expiring later both resolve", async () => {
    expect(await getMcpApiTokenViewer(TOKEN)).not.toBeNull();
    tokens[TOKEN].expiresAt = new Date(Date.now() + 86_400_000);
    expect(await getMcpApiTokenViewer(TOKEN)).not.toBeNull();
  });

  test("null (401) for an expired token", async () => {
    tokens[TOKEN].expiresAt = new Date(Date.now() - 1000);
    expect(await getMcpApiTokenViewer(TOKEN)).toBeNull();
  });

  test("null (401) for a revoked (deleted) or unknown token", async () => {
    tokens = {};
    expect(await getMcpApiTokenViewer(TOKEN)).toBeNull();
  });

  test("null (401) for a disabled token", async () => {
    tokens[TOKEN].enabled = false;
    expect(await getMcpApiTokenViewer(TOKEN)).toBeNull();
  });

  test("null (401) when the token's user is disabled or gone", async () => {
    memberships[USER] = member({ disabled: true });
    expect(await getMcpApiTokenViewer(TOKEN)).toBeNull();
    memberships = {};
    expect(await getMcpApiTokenViewer(TOKEN)).toBeNull();
  });

  test("a temporary password still resolves, flagged", async () => {
    memberships[USER] = member({ must_change_password: true });
    expect((await getMcpApiTokenViewer(TOKEN))?.mustChangePassword).toBe(true);
  });

  test("the role comes from the membership on every call", async () => {
    memberships[USER] = member({ role: "admin" });
    expect((await getMcpApiTokenViewer(TOKEN))?.isAdmin).toBe(true);
  });
});

// What redirect() and notFound() throw: the address, or "not found".
async function outcome(run: Promise<unknown>): Promise<unknown> {
  try {
    return await run;
  } catch (err) {
    const digest = String((err as { digest?: string }).digest);

    if (digest === "NEXT_HTTP_ERROR_FALLBACK;404") return "not found";

    if (digest.startsWith("NEXT_REDIRECT;")) return digest.split(";")[2];

    throw err;
  }
}

describe("getAccount", () => {
  test("the signed-in person, without any membership", async () => {
    memberships = {};
    expect(await getAccount()).toEqual(account());
  });

  test("null signed out, or when the account is disabled or gone", async () => {
    signedInAs = null;
    expect(await getAccount()).toBeNull();
    signedInAs = USER;
    accounts = {};
    expect(await getAccount()).toBeNull();
  });
});

describe("getViewer", () => {
  test("looks the organization up by slug and person", async () => {
    expect(await getViewer("acme")).toMatchObject({ userId: USER, slug: "acme" });
    expect(query.mock.lastCall?.[1]).toEqual([USER, "acme"]);
  });

  test("null signed out and without a membership", async () => {
    memberships = {};
    expect(await getViewer("acme")).toBeNull();
    signedInAs = null;
    expect(await getViewer("acme")).toBeNull();
  });

  test("an address that can't be an organization's asks the database nothing", async () => {
    expect(await getViewer("Not_A_Slug")).toBeNull();
    expect(await getViewer("login")).toBeNull();
    expect(query).not.toHaveBeenCalled();
  });
});

describe("requireViewer", () => {
  test("the viewer, for a member", async () => {
    expect(await outcome(requireViewer("acme"))).toMatchObject({ userId: USER, slug: "acme" });
  });

  test("an impossible address is not found, even signed out", async () => {
    signedInAs = null;
    expect(await outcome(requireViewer("Not_A_Slug"))).toBe("not found");
  });

  test("signed out goes to sign-in, whatever the organization", async () => {
    signedInAs = null;
    expect(await outcome(requireViewer("acme"))).toBe("/login");
    expect(await outcome(requireViewer("no-such-org"))).toBe("/login");
  });

  test("a temporary password comes before membership", async () => {
    accounts[USER] = account({ mustChangePassword: true });
    memberships = {};
    expect(await outcome(requireViewer("acme"))).toBe("/change-password");
  });

  test("only a member sees a suspension notice for the requested organization", async () => {
    memberships[USER] = member({ suspended: true });
    expect(await outcome(requireViewer("acme"))).toBe("/account?suspended=acme");
    expect(await outcome(requireViewer("other"))).toBe("not found");
    expect(await getMcpApiTokenViewer(TOKEN)).toBeNull();
    await expect(requireActionViewer("acme")).rejects.toThrow(ForbiddenError);
  });

  test("no membership is not found", async () => {
    memberships = {};
    expect(await outcome(requireViewer("acme"))).toBe("not found");
  });
});

// What a server action's caller can send as the organization.
const NOT_ORGANIZATIONS: unknown[] = [
  undefined,
  null,
  42,
  "",
  "Not_A_Slug",
  "login",
  "x".repeat(10_000),
  ["acme"],
  { slug: "acme" },
  { toString: () => "acme", length: 4 },
];

describe.each([
  ["requireActionViewer", requireActionViewer, ["owner", "admin", "member"]],
  ["requireAdmin", requireAdmin, ["owner", "admin"]],
  ["requireOwner", requireOwner, ["owner"]],
])("%s", (_name, gate, allowed) => {
  const refusal = (slug: unknown) =>
    gate(slug as string).then(
      () => null,
      (err: unknown) => (err instanceof ForbiddenError ? err.message : Promise.reject(err)),
    );
  const NOT_IN_IT = "This organization doesn't exist, or you are not in it.";

  test.each(["owner", "admin", "member"])("the role decides: %s", async (role) => {
    memberships[USER] = member({ role });

    if (!allowed.includes(role)) return expect(await refusal("acme")).toMatch(/^Only /);

    expect(await gate("acme")).toMatchObject({ userId: USER, slug: "acme", role });
    expect(query.mock.lastCall?.[1]).toEqual([USER, "acme"]);
  });

  test("signed out, or a temporary password, comes first", async () => {
    memberships = {};
    accounts[USER] = account({ mustChangePassword: true });
    expect(await refusal("acme")).toBe("Choose a new password first.");
    expect(await refusal(42)).toBe("Choose a new password first.");
    signedInAs = null;
    expect(await refusal("acme")).toBe("You are not signed in.");
    expect(await refusal(42)).toBe("You are not signed in.");
  });

  test("no membership", async () => {
    memberships = {};
    expect(await refusal("acme")).toBe(NOT_IN_IT);
  });

  test("anything that can't be an organization's address reaches no query", async () => {
    memberships[USER] = member({ role: "owner" });

    for (const slug of NOT_ORGANIZATIONS) expect(await refusal(slug)).toBe(NOT_IN_IT);

    for (const [, params] of query.mock.calls) expect(params).toEqual([USER]);
  });
});

describe("orRefusal", () => {
  test("a refusal becomes a result, any other error stays one", async () => {
    expect(await orRefusal(requireAdmin("acme"))).toEqual({
      ok: false,
      error: expect.stringMatching(/^Only /),
    });
    expect(await orRefusal(requireActionViewer("acme"))).toMatchObject({ userId: USER });
    await expect(orRefusal(Promise.reject(new Error("boom")))).rejects.toThrow("boom");
  });
});

describe("requireAccount", () => {
  test("the account, or a redirect", async () => {
    memberships = {};
    expect(await outcome(requireAccount())).toEqual(account());
    accounts[USER] = account({ mustChangePassword: true });
    expect(await outcome(requireAccount())).toBe("/change-password");
    signedInAs = null;
    expect(await outcome(requireAccount())).toBe("/login");
  });
});

describe("landingPath", () => {
  test("the organization's home, or the page for people in none", async () => {
    expect(await landingPath(USER)).toBe("/dashboard/acme");
    memberships = {};
    expect(await landingPath(USER)).toBe("/no-organization");
  });
});
