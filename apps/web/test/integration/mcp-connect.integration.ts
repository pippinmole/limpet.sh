/// <reference types="bun" />
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { addMember, cleanup, createUser, createWorkspace, signIn, testPool } from "./harness";
import { type AppServer, startApp } from "./app-server";

const { authServer, mcpResourceUrl } = await import("@/lib/auth");
const resource = mcpResourceUrl();
const client_id = randomUUID();
const redirect_uri = "https://client.example/callback";
let app: AppServer;
let cookie: string;

beforeAll(async () => {
  app = await startApp();
}, 35000);
afterAll(async () => {
  await app?.stop();
  await testPool.query("DELETE FROM oauth_clients WHERE client_id=$1", [client_id]);
  await cleanup();
});

function location(res: Response) {
  expect(res.headers.get("location")).toBeTruthy();
  const url = new URL(res.headers.get("location")!, app.origin);

  expect(url.searchParams.get("error_description")).toBeNull();

  return url;
}

async function start() {
  const code_verifier = randomBytes(32).toString("base64url");
  const query = new URLSearchParams({
    client_id,
    redirect_uri,
    resource,
    response_type: "code",
    scope: "mcp:read offline_access",
    state: randomUUID(),
    code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(code_verifier).digest("base64url"),
  });
  const url = location(await app.get("/api/auth/oauth2/authorize?" + query, cookie));

  return { url, code_verifier };
}

// Submit the server-rendered form, including React's action state.
async function form(url: URL) {
  const path = url.pathname + url.search;
  const html = await (await app.get(path, cookie)).text();
  const markup = Array.from(html.matchAll(/<form\b[^>]*>([\s\S]*?)<\/form>/g)).find((match) =>
    match[1].includes('name="oauth_query"'),
  )?.[1];

  if (!markup) throw new Error("Missing OAuth form at " + url.pathname);

  const body = new FormData();

  for (const [, input] of markup.matchAll(/<input ([^>]+)>/g)) {
    const name = input.match(/name="([^"]+)"/)?.[1];

    if (name && input.includes('type="hidden"'))
      body.set(
        name,
        (input.match(/value="([^"]*)"/)?.[1] ?? "")
          .replaceAll("&quot;", '"')
          .replaceAll("&amp;", "&"),
      );
  }

  return {
    html,
    async submit(fields: Record<string, string>) {
      for (const [key, value] of Object.entries(fields)) body.set(key, value);

      return fetch(app.origin + path, {
        method: "POST",
        headers: { cookie, origin: app.origin },
        body,
        redirect: "manual",
      });
    },
  };
}

async function choose(url: URL, workspaceId: string) {
  expect(url.pathname).toBe("/oauth/organization");
  const page = await form(url);

  expect(page.html).toContain(workspaceId);

  return location(await page.submit({ workspaceId }));
}

async function allow(url: URL, name: string) {
  expect(url.pathname).toBe("/oauth/consent");
  const page = await form(url);

  expect(page.html).toContain(name);

  return location(await page.submit({ decision: "allow" }));
}

async function token(fields: Record<string, string>) {
  const res = await fetch(app.origin + "/api/auth/oauth2/token", {
    method: "POST",
    body: new URLSearchParams({ client_id, resource, ...fields }),
  });
  const data = await res.json();

  expect(data.error_description).toBeUndefined();
  expect(res.status).toBe(200);

  return data as { access_token: string; refresh_token: string };
}

function exchange(url: URL, code_verifier: string) {
  expect(url.origin + url.pathname).toBe(redirect_uri);

  return token({
    grant_type: "authorization_code",
    code: url.searchParams.get("code")!,
    redirect_uri,
    code_verifier,
  });
}

function hosts(access: string) {
  return fetch(app.origin + "/api/mcp", {
    method: "POST",
    headers: {
      authorization: "Bearer " + access,
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "list_hosts", arguments: {} },
    }),
  });
}

test("selection, concurrent consent, refresh and revocation stay with the chosen organization", async () => {
  const user = await createUser();
  const alpha = await createWorkspace("Alpha");
  const bravo = await createWorkspace("Bravo");

  await addMember(alpha.id, user.id, "owner");
  cookie = await signIn(user);
  await testPool.query(
    `INSERT INTO hosts(workspace_id,hostname) VALUES ($1,'alpha-server'),($2,'bravo-server')`,
    [alpha.id, bravo.id],
  );
  await testPool.query(
    `INSERT INTO oauth_clients(client_id,name,redirect_uris,token_endpoint_auth_method,grant_types,response_types,scopes)
 VALUES ($1,'Example', $2,'none','["authorization_code","refresh_token"]','["code"]','["mcp:read","offline_access"]')`,
    [client_id, JSON.stringify([redirect_uri])],
  );
  await testPool.query("INSERT INTO oauth_client_resources(client_id,resource_id) VALUES ($1,$2)", [
    client_id,
    resource,
  ]);
  expect((await start()).url.pathname).toBe("/oauth/consent");
  await addMember(bravo.id, user.id, "member");
  const outsider = await createWorkspace("Other");
  const invalid = await form((await start()).url);

  expect(await (await invalid.submit({ workspaceId: outsider.id })).text()).toContain(
    "Could not complete the request.",
  );
  const first = await form(await choose((await start()).url, alpha.id));

  expect(first.html).toContain("Alpha");
  const second = await start();
  const bravoPage = await choose(second.url, bravo.id);
  const stale = await first.submit({ decision: "allow" });

  expect(await stale.text()).toContain(
    "You chose a different organization in another tab. Start the connection again from your app.",
  );
  const consents = async () =>
    (
      await testPool.query("SELECT id,reference_id FROM oauth_consents WHERE client_id=$1", [
        client_id,
      ])
    ).rows;

  expect(await consents()).toHaveLength(0);
  const b = await exchange(await allow(bravoPage, "Bravo"), second.code_verifier);
  const third = await start();
  const a = await exchange(
    await allow(await choose(third.url, alpha.id), "Alpha"),
    third.code_verifier,
  );

  expect(await consents()).toHaveLength(2);
  const again = await start();

  expect((await choose(again.url, alpha.id)).origin).toBe(new URL(redirect_uri).origin);
  const refreshed = await token({ grant_type: "refresh_token", refresh_token: b.refresh_token });

  async function check(access: string, own: string, other: string) {
    const res = await hosts(access);
    const text = await res.text();

    expect(text).toContain(own);
    expect(text).not.toContain(other);
  }

  await check(a.access_token, "alpha-server", "bravo-server");
  await check(b.access_token, "bravo-server", "alpha-server");
  await check(refreshed.access_token, "bravo-server", "alpha-server");
  // Sign an otherwise identical legacy token without the organization claim.
  const payload = JSON.parse(Buffer.from(a.access_token.split(".")[1], "base64url").toString());

  expect(payload.upkeep_org).toBe(alpha.id);
  delete payload.upkeep_org;
  const legacy = await authServer.api.signJWT({ body: { payload } });
  const refused = await hosts(legacy.token);

  expect(refused.status).toBe(401);
  expect(await refused.text()).toContain("Invalid or revoked credential");
  const { revokeConsent, REVOKE_ERRORS } =
    await import("@/app/dashboard/[org]/settings/integrations/revoke");
  const { viewerForMembership } = await import("@/lib/viewer");
  const { getConnectedApps } = await import("@/lib/queries-integrations");
  const admin = await viewerForMembership(user.id, { workspaceId: alpha.id });

  if (!admin) throw new Error("Missing Alpha membership");

  const grants = await consents();
  const grantId = (id: string) => grants.find((c) => c.reference_id === id).id;

  expect((await getConnectedApps(admin)).map((c) => c.id)).toEqual([grantId(alpha.id)]);
  const db = await testPool.connect();

  try {
    expect(await revokeConsent(db, admin, grantId(bravo.id))).toEqual({
      ok: false,
      error: REVOKE_ERRORS.notFound,
    });
    expect(await revokeConsent(db, admin, grantId(alpha.id))).toEqual({ ok: true });
  } finally {
    db.release();
  }

  const remaining = await testPool.query(
    "SELECT DISTINCT reference_id FROM oauth_refresh_tokens WHERE client_id=$1",
    [client_id],
  );

  expect(remaining.rows).toEqual([{ reference_id: bravo.id }]);
  expect((await hosts(a.access_token)).status).toBe(401);
  await check(refreshed.access_token, "bravo-server", "alpha-server");
}, 30000);
