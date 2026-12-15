/// <reference types="bun" />

import { beforeEach, describe, expect, mock, test } from "bun:test";

// The viewer lookups against a fake pool: the SQL is the real module's, the
// rows are the test's. test/integration/viewer.integration.ts runs the SQL.
type MembershipRow = {
  workspace_id: string;
  slug: string;
  organization_name: string;
  role: string;
  must_change_password: boolean;
  disabled: boolean;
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
let memberships: Record<string, MembershipRow>;
let clients: { clientId: string; userId: string; id: string; name: string }[];

const query = mock(async (sql: string, params: unknown[] = []) => {
  if (sql.includes("FROM workspace_members")) {
    const m = memberships[String(params[0])];

    return { rows: m ? [m] : [] };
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
  auth: async () => null,
  authServer: { api: { verifyApiKey } },
}));

const {
  bearerApiToken,
  getMcpApiTokenViewer,
  getMcpViewer,
  viewerForMembership,
  viewerForOnlyMembership,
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

beforeEach(() => {
  memberships = { [USER]: member() };
  clients = [{ clientId: CLIENT, userId: USER, id: "client-row-id", name: "Claude Code" }];
  tokens = {
    [TOKEN]: { id: TOKEN_ID, referenceId: USER, name: "nightly", enabled: true, expiresAt: null },
  };
  verifyApiKey.mockClear();
});

describe.each([
  ["viewerForMembership", (id: string) => viewerForMembership(id, { workspaceId: WORKSPACE })],
  ["viewerForOnlyMembership", viewerForOnlyMembership],
])("%s", (_name, viewerFor) => {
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
  const claims = { sub: USER, azp: CLIENT, scope: "mcp:read offline_access" };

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
