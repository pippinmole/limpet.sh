/// <reference types="bun" />

import { afterAll, beforeAll, expect, mock, test } from "bun:test";

import { actAs } from "./harness";
import { startApp, type AppServer } from "./app-server";
import {
  cleanupOrganizations,
  seedTwoOrganizations,
  snapshotOf,
  type Organization,
  type Bravo,
} from "./tenancy/fixture";

mock.module("next/cache", () => ({ revalidatePath: () => {} }));
const { mcpTools, pages, globalPages, routeHandlers, serverActions } =
  await import("./tenancy/inventory");
const { TOOL_CASES, PAGE_PARAMS, ACTION_CASES, ROUTE_CASES } = await import("./tenancy/cases");

// Account and session flows have no organization argument. Keep their exact
// locations explicit so a new entry point outside [org] still needs review.
const ACCOUNT_ACTIONS = {
  "app/account/actions.ts#updateProfile": "account",
  "app/account/actions.ts#changeEmail": "account",
  "app/account/actions.ts#deleteMyAccount": "account",
  "app/account/actions.ts#leave": "account",
  "app/forgot-password/actions.ts#forgotPassword": "account",
  "app/reset-password/actions.ts#resetPassword": "account",
  "app/verify-email/actions.ts#verifyEmail": "account",
  "app/verify-email/actions.ts#resendVerification": "account",
  "app/verify-email/actions.ts#requestMyVerification": "account",
  "app/new/actions.ts#createNewOrganization": "account",
  "app/change-password/actions.ts#changePassword": "account",
  "app/invite/[id]/actions.ts#joinOrganization": "account",
  "app/invite/[id]/actions.ts#verifyForInvitation": "account",
  "app/invite/[id]/actions.ts#signOutForInvitation": "session",
  "app/login/actions.ts#signInWithPassword": "session",
  "app/signup/actions.ts#signUp": "account",
  "app/oauth/organization/actions.ts#chooseOrganization": "OAuth",
  "app/oauth/consent/actions.ts#decideConsent": "OAuth",
  "components/layout/actions.ts#logOut": "session",
};

test("only known public and account pages live outside [org]", () => {
  expect(globalPages()).toEqual([
    "/",
    "/account",
    "/change-password",
    "/dashboard",
    "/forgot-password",
    "/invite/[id]",
    "/login",
    "/new",
    "/no-organization",
    "/oauth/consent",
    "/oauth/organization",
    "/reset-password",
    "/signup",
    "/verify-email",
  ]);
});

function uncovered() {
  const missing = (names: string[], cases: object) => names.filter((n) => !Object.hasOwn(cases, n));

  return [
    ...missing(mcpTools(), TOOL_CASES),
    ...missing(pages(), PAGE_PARAMS),
    ...missing(serverActions(), { ...ACTION_CASES, ...ACCOUNT_ACTIONS }),
    ...missing(routeHandlers(), ROUTE_CASES),
  ];
}

test("every MCP tool, page, action and route handler has a case", () => {
  expect(uncovered()).toEqual([]);
});

let app: AppServer;
let alpha: Organization;
let bravo: Bravo;

beforeAll(async () => {
  ({ alpha, bravo } = await seedTwoOrganizations());
  app = await startApp();
}, 60000);
afterAll(async () => {
  await app?.stop();
  await cleanupOrganizations();
});

async function get(path: string, cookie: string) {
  const res = await app.get(path, cookie);

  return { status: res.status, body: await res.text(), location: res.headers.get("location") };
}

function fill(page: string, slug: string, ids: Organization["ids"]) {
  const param = PAGE_PARAMS[page];
  const value = typeof param === "string" ? encodeURIComponent(ids[param]) : param?.shared;

  return "/dashboard/" + slug + (page === "/" ? "" : page.replace(/\[[^\]]+\]/, value ?? ""));
}

function hasIdParam(page: string) {
  return typeof PAGE_PARAMS[page] === "string";
}

// The integrations guide is static. The fleet vulnerability table groups
// by CVE, so assert its seeded key instead of a host label.
function expectContent(page: string, body: string, org: Organization) {
  const expected =
    page === "/settings/general"
      ? org.slug
      : page === "/settings/integrations"
        ? "Connect an AI assistant"
        : page === "/vulnerabilities"
          ? "CVE-2026-12345"
          : org.marker;

  expect(body.includes(expected), page + " should show " + expected).toBe(true);
}

test.each(pages())("page %s", async (page) => {
  const theirs = await get(fill(page, alpha.slug, alpha.ids), bravo.cookie);

  expect(theirs.status).toBe(404);
  const own = await get(fill(page, bravo.slug, alpha.ids), bravo.cookie);
  const control = await get(fill(page, alpha.slug, alpha.ids), alpha.cookie);

  expect(own.body + theirs.body).not.toContain(alpha.marker);
  expect(control.body).not.toContain(bravo.marker);

  if (page === "/settings") {
    for (const [response, org] of [
      [own, bravo],
      [control, alpha],
    ] as const) {
      expect(response.location).toBe("/dashboard/" + org.slug + "/settings/general");
      expect((await get(response.location!, org.cookie)).body).toContain(org.slug);
    }

    return;
  }

  expect(control.status).toBe(200);
  expectContent(page, control.body, alpha);

  if (page === "/settings/members") {
    expect(control.body).toContain(alpha.marker + "-invitation@test.example");
    expect(control.body.includes("Invite by email")).toBe(
      Boolean(process.env.LIMPET_SMTP_HOST?.trim()),
    );
  }

  if (page === "/hosts" || page === "/agents") {
    expect(control.body).toContain(alpha.marker + "-refused");
    expect(own.body).toContain(bravo.marker + "-refused");
  }

  if (page === "/settings/integrations/api-tokens") expect(control.body).toContain(alpha.ids.token);

  if (page === "/settings/integrations/connected-apps")
    expect(control.body).toContain(alpha.ids.consent);

  expect(own.status).toBe(hasIdParam(page) ? 404 : 200);

  if (!hasIdParam(page)) expectContent(page, own.body, bravo);
});

test.each(Object.entries(ROUTE_CASES))("handler %s", async (name, c) => {
  for (const [org, viewer, status] of [
    [alpha, alpha, c.status],
    [alpha, bravo, c.wrongOrg ?? c.status],
    [bravo, bravo, c.wrongId ?? c.status],
  ] as const) {
    const path = c.path(org, alpha);
    const res = c.post
      ? await fetch(new URL(path, (await app.get("/login")).url), {
          method: "POST",
          headers: { cookie: viewer.cookie },
          redirect: "manual",
        })
      : await app.get(path, viewer.cookie);

    expect(res.status).toBe(status);
    const body = await res.text();

    expect(body).not.toContain(viewer === alpha ? bravo.marker : alpha.marker);

    if (c.marker && status === 200)
      expect(body).toContain(name === "/api/auth/[...all]" ? viewer.owner.email : viewer.marker);
  }
});

test.each(Object.entries(ACTION_CASES))("action %s", async (name, c) => {
  actAs(bravo.cookie);
  const before = await snapshotOf(alpha);
  const localBefore = await snapshotOf(bravo);
  const run = (slug: string) =>
    c.run(slug, alpha, bravo).catch((err) => {
      if (err.name !== "ForbiddenError") throw err;

      return { ok: false, error: err.message };
    });
  const wrong = await run(alpha.slug);

  expect(await snapshotOf(alpha)).toBe(before);
  expect(wrong).toEqual(
    name === "fetchRemoteTarget"
      ? null
      : { ok: false, error: "This organization doesn't exist, or you are not in it." },
  );
  expect(await snapshotOf(bravo)).toBe(localBefore);
  const result = await run(bravo.slug);

  expect(await snapshotOf(alpha)).toBe(before);

  if (process.env.LIMPET_HOSTED === "true" && c.hostedRefusal) {
    expect(await snapshotOf(bravo)).toBe(localBefore);
    expect(result).toMatchObject({ ok: false, error: c.hostedRefusal });

    return;
  }

  if (!c.local) expect(await snapshotOf(bravo)).toBe(localBefore);

  if (c.local) {
    expect(await snapshotOf(bravo)).not.toBe(localBefore);

    if (name === "createEnrollmentToken") expect(result).toBeString();
    else if (name === "issueEnrollmentToken")
      expect(result).toMatchObject({ ok: true, token: expect.any(String) });
    else expect(result).toMatchObject({ ok: true });
  } else if (c.missing !== undefined) {
    if (c.missing === null) expect(result).toBeNull();
    else expect(result).toMatchObject(c.missing);
  } else {
    expect(result).toMatchObject({
      ok: false,
      error: expect.stringMatching(
        /not found|no longer (has this address|in this organization|connected|exists)/i,
      ),
    });
  }
});

// A blanket refusal would hide the leak too. Owners can still revoke their own members' credentials.
test.each(["revokeApiToken", "revokeConnectedApp"])("%s within Bravo", async (name) => {
  actAs(bravo.cookie);
  const before = await snapshotOf(alpha);
  const localBefore = await snapshotOf(bravo);

  expect(await ACTION_CASES[name].run(bravo.slug, bravo, bravo)).toEqual({ ok: true });
  expect(await snapshotOf(alpha)).toBe(before);
  expect(await snapshotOf(bravo)).not.toBe(localBefore);
});

test("every MCP tool stays inside the API token's organization", async () => {
  const { createApiToken } = await import("@/app/dashboard/[org]/settings/integrations/actions");
  const { appBaseUrl } = await import("@/lib/auth");

  actAs(bravo.cookie);
  const key = await createApiToken(bravo.slug, { name: "tenancy", expiry: "30" });

  if (!key.ok) throw new Error(key.error);

  const base = appBaseUrl() + "/dashboard/" + bravo.slug;

  for (const name of mcpTools()) {
    for (const args of TOOL_CASES[name](alpha)) {
      const res = await fetch(app.origin + "/api/mcp", {
        method: "POST",
        headers: {
          // A conflicting browser session must never override the token.
          ...(name === "get_workspace_summary" ? { cookie: alpha.cookie } : {}),
          authorization: "Bearer " + key.token,
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });

      expect(res.status, name).toBe(200);
      const body = await res.text();
      // The SDK can use a single SSE message for older protocol clients.
      const { result, error } = JSON.parse(body.match(/^data: (.+)$/m)?.[1] ?? body);

      expect(error, name).toBeUndefined();

      if (args.host === "web-1") {
        expect(result.isError, name).toBe(true);
        expect(body, name).toContain(bravo.marker);
        expect(body, name).not.toContain(alpha.marker);
        continue;
      }

      if (
        args.host === alpha.ids.host ||
        args.image ||
        args.cluster ||
        args.id === alpha.ids.report
      ) {
        expect(result.isError, name).toBe(true);
        continue;
      }

      expect(result.isError, name).not.toBe(true);
      expect(JSON.stringify(result), name).not.toContain(alpha.marker);

      // Some clients only give their model the structured content.
      const { notes } = result.structuredContent;
      const text: string = result.content[0].text;

      expect(Array.isArray(notes), name).toBe(true);
      expect(text.split("\n\nNotes:\n")[1] ?? "", name).toBe(
        notes.map((n: string) => `- ${n}`).join("\n"),
      );

      // Every host has gaps (no snapshots), so the list would show a leak.
      if (result.structuredContent.data_status) {
        const gaps = JSON.stringify(result.structuredContent.data_status);

        expect(gaps, name).toContain(bravo.ids.remote);

        for (const id of Object.values(alpha.ids)) expect(gaps, name).not.toContain(id);
      }

      const urls = Array.from(
        JSON.stringify(result.structuredContent).matchAll(/"dashboard_url":"([^"]+)"/g),
        (m) => m[1],
      );

      expect(urls.length, name).toBeGreaterThan(0);

      for (const url of urls) expect(url === base || url.startsWith(base + "/"), url).toBe(true);
    }
  }
}, 30000);
