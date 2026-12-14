/// <reference types="bun" />

import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { join } from "node:path";

import { startApp, type AppServer } from "./app-server";
import {
  addMember,
  cleanup,
  createUser,
  createWorkspace,
  signIn,
  testPool,
  type TestUser,
} from "./harness";

// Addresses as a browser sees them, against the built app.

let app: AppServer;
let user: TestUser;
let cookie: string;
let first: { id: string; slug: string }; // the user's oldest membership
let second: { id: string; slug: string };
let foreign: { id: string; slug: string }; // a real organization they aren't in

// As long as the harness's slugs: React splits its output by size, so a slug
// of another length gives another page, whoever asks.
const MADE_UP = "org-000000000000";

// starting the server can take longer than bun's 5 s default
beforeAll(async () => {
  user = await createUser();
  first = await createWorkspace("Northwind");
  second = await createWorkspace("Acme");
  foreign = await createWorkspace();
  await addMember(first.id, user.id, "owner");
  await addMember(second.id, user.id, "member");
  cookie = await signIn(user);
  app = await startApp();
}, 60_000);

afterAll(async () => {
  await app?.stop();
  await cleanup();
});

test("the switcher lists only this person's memberships, sorted by name", async () => {
  const { getOrganizationsFor } = await import("@/lib/queries-organizations");
  expect(await getOrganizationsFor(user.id)).toEqual([
    { name: "Acme", slug: second.slug, role: "member" },
    { name: "Northwind", slug: first.slug, role: "owner" },
  ]);
  const path = "/" + first.slug + "/hosts";
  const html = await (await app.get(path, cookie)).text();
  expect(html).toContain("Switch organization, current organization Northwind");
  expect(html).not.toContain(foreign.slug);
  const member = await signedIn({ member: true });
  const single = await (await app.get(path, member.cookie)).text();
  expect(single).toContain("Northwind");
  expect(single).not.toContain("Switch organization, current organization");
  expect(single).not.toContain(second.slug);
});

async function setLast(userId: string, workspaceId: string | null) {
  await testPool.query(`UPDATE users SET last_workspace_id = $2 WHERE id = $1`, [
    userId,
    workspaceId,
  ]);
}

async function lastOrganization(userId: string): Promise<string | null> {
  const { rows } = await testPool.query<{ id: string | null }>(
    `SELECT last_workspace_id AS id FROM users WHERE id = $1`,
    [userId],
  );
  return rows[0].id;
}

beforeEach(() => setLast(user.id, null));

async function signedIn(opts: { temporary?: boolean; member?: boolean } = {}) {
  const u = await createUser();
  if (opts.member) await addMember(first.id, u.id, "member");
  const c = await signIn(u);
  if (opts.temporary) {
    await testPool.query(`UPDATE users SET must_change_password = true WHERE id = $1`, [u.id]);
  }
  return { ...u, cookie: c };
}

// Where a request is sent, or the status of one that isn't. Every address
// must be relative: behind a proxy the app doesn't know its public host.
async function locationOf(path: string, as: string | null = cookie): Promise<string | number> {
  const res = await app.get(path, as);
  await res.body?.cancel();
  return res.headers.get("location") ?? res.status;
}

// Follows redirects to the last address.
async function arrivesAt(path: string, as: string | null = cookie): Promise<string> {
  let at = path;
  for (let hops = 0; hops < 6; hops++) {
    const next = await locationOf(at, as);
    if (typeof next === "number") {
      expect(next).toBe(200);
      return at;
    }
    expect(next).toMatch(/^\/(?!\/)/);
    at = next;
  }
  throw new Error(`redirect loop from ${path}, last at ${at}`);
}

// All of an answer that could tell two addresses apart. Left out is what
// differs between any two requests for the same one: the slug asked for, the
// date, and Next's request id.
async function pageOf(path: string, slug: string, as: string) {
  const res = await app.get(path, as);
  const body = (await res.text())
    .replaceAll(slug, "SLUG")
    .replaceAll(/\\"b\\":\\"[\w-]+\\"/g, "REQUEST");
  const headers = [...res.headers].filter(([name]) => name !== "date");
  return { status: res.status, headers, body };
}

// Every page and route handler under app/[org], with an id filled in.
const APP = join(import.meta.dir, "../../src/app");
const addresses = [...new Bun.Glob("\\[org\\]/**/{page.tsx,route.ts}").scanSync(APP)]
  .map((file) =>
    file
      .replace(/\/?(page\.tsx|route\.ts)$/, "")
      .replace("[org]", "")
      .replaceAll(/\[[^\]]+\]/g, randomUUID()),
  )
  .sort();

describe("signed out", () => {
  test("an organization's pages go to sign-in", async () => {
    expect(await locationOf(`/${first.slug}/hosts`, null)).toBe("/login");
    expect(await locationOf(`/${MADE_UP}/hosts`, null)).toBe("/login");
  });

  test("so do old addresses and the no-organization page", async () => {
    expect(await locationOf("/dashboard/hosts?q=a", null)).toBe("/login");
    expect(await locationOf("/no-organization", null)).toBe("/login");
    expect(await locationOf("/", null)).toBe(200);
  });
});

describe("on a temporary password", () => {
  test("everything goes to the change-password page", async () => {
    const { cookie: as } = await signedIn({ temporary: true, member: true });
    for (const path of [`/${first.slug}/hosts`, "/dashboard/hosts", "/no-organization"]) {
      expect(await locationOf(path, as)).toBe("/change-password");
    }
    expect(await arrivesAt("/", as)).toBe("/change-password");
  });

  test("also without an organization", async () => {
    const { cookie: as } = await signedIn({ temporary: true });
    expect(await arrivesAt("/", as)).toBe("/change-password");
  });
});

describe("access", () => {
  test("a member gets every page that needs no id", async () => {
    for (const path of addresses.filter((a) => !/[0-9a-f]{8}-/.test(a))) {
      const at = await arrivesAt(`/${first.slug}${path}`);
      expect(at.startsWith(`/${first.slug}`)).toBe(true);
    }
  }, 60_000);

  test("the sidebar links stay in the organization asked for", async () => {
    const html = await (await app.get(`/${second.slug}/hosts`, cookie)).text();
    expect(html).toContain(`href="/${second.slug}/vulnerabilities"`);
    expect(html).toContain(`href="/${second.slug}"`);
    expect(html).not.toContain(`/${first.slug}`);
    expect(html).not.toContain('"/dashboard');
  });

  test("someone else's organization and a made-up one are the same 404", async () => {
    expect(addresses.length).toBeGreaterThan(30);
    for (const path of addresses) {
      const real = await pageOf(`/${foreign.slug}${path}`, foreign.slug, cookie);
      const madeUp = await pageOf(`/${MADE_UP}${path}`, MADE_UP, cookie);
      expect({ path, status: real.status }).toEqual({ path, status: 404 });
      expect(real).toEqual(madeUp);
    }
  }, 60_000);

  test("an address that can't be an organization is a 404 for anyone", async () => {
    expect(await locationOf("/Not_A_Slug/hosts", null)).toBe(404);
    expect(await locationOf("/oauth/hosts")).toBe(404);
  });

  test("search answers for the organization asked for, and 404 for any other", async () => {
    const search = (org: string, as: string | null = cookie) =>
      app.get(`/api/search?org=${org}&q=abc`, as);
    expect((await search(first.slug)).status).toBe(200);
    expect((await search(first.slug, null)).status).toBe(401);
    const real = await search(foreign.slug);
    const madeUp = await search(MADE_UP);
    const missing = await app.get("/api/search?q=abc", cookie);
    expect([real.status, madeUp.status, missing.status]).toEqual([404, 404, 404]);
    const body = await real.text();
    expect(await madeUp.text()).toBe(body);
    expect(await missing.text()).toBe(body);
  });
});

describe("the last-used organization", () => {
  test("is the one whose page was opened last", async () => {
    await (await app.get(`/${second.slug}/hosts`, cookie)).text();
    const deadline = Date.now() + 2000; // written after the response
    while ((await lastOrganization(user.id)) !== second.id && Date.now() < deadline) {
      await Bun.sleep(20);
    }
    expect(await lastOrganization(user.id)).toBe(second.id);
    expect(await arrivesAt("/")).toBe(`/${second.slug}`);
  });

  test("isn't changed by an organization the person can't open", async () => {
    await setLast(user.id, second.id);
    await (await app.get(`/${foreign.slug}`, cookie)).text();
    await Bun.sleep(200);
    expect(await lastOrganization(user.id)).toBe(second.id);
  });

  test("without one, the oldest membership", async () => {
    expect(await locationOf("/dashboard")).toBe(`/${first.slug}`);
    expect(await locationOf("/no-organization")).toBe(`/${first.slug}`);
  });

  test("one the person was removed from is skipped", async () => {
    await setLast(user.id, foreign.id);
    expect(await locationOf("/")).toBe(`/${first.slug}`);
    expect(await locationOf("/dashboard/hosts")).toBe(`/${first.slug}/hosts`);
  });
});

describe("old addresses", () => {
  beforeEach(() => setLast(user.id, second.id));

  test("go to the same page, keeping the query, for now", async () => {
    const res = await app.get("/dashboard/hosts?q=a+b&sort=-risk", cookie);
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(`/${second.slug}/hosts?q=a+b&sort=-risk`);
    expect(res.headers.get("cache-control")).toContain("no-store");
  });

  test("the query and the path arrive as they were sent", async () => {
    for (const rest of [
      "?kind=image&v=CVE-2026-1&x=%2F%26+%E2%9C%93&x=&y=",
      "/packages/libstdc%2B%2B6?q=a+b",
      "/images/ghcr.io/acme/app%3Alatest",
      "/images/-/sha256%3Aabc?tab=packages",
    ]) {
      expect(await locationOf(`/dashboard${rest}`)).toBe(`/${second.slug}${rest}`);
    }
  });

  // Next re-encodes the query before a route handler sees it: the spelling can
  // change, the values can't.
  test("a query spelled differently arrives with the same values", async () => {
    const sent = "q=a%20b&x=1&y&x=2&z=%2B%25&path=p";
    const to = new URL(String(await locationOf(`/dashboard/hosts?${sent}`)), "http://app.test/");
    const values = (query: URLSearchParams) =>
      [...new Set(query.keys())].map((key) => [key, query.getAll(key)]);
    expect(values(to.searchParams)).toEqual(values(new URLSearchParams(sent)));
  });

  test("renamed pages still arrive", async () => {
    const id = randomUUID();
    const to = (path: string) => `/${second.slug}${path}`;
    const follow = async (path: string) => {
      const hop = await locationOf(path);
      return typeof hop === "string" ? locationOf(hop) : hop;
    };
    expect(await follow(`/dashboard/settings/notifications/reports/${id}`)).toBe(
      to(`/reports/schedules/${id}`),
    );
    expect(await arrivesAt("/dashboard/settings/notifications")).toBe(to("/settings/channels"));
    expect(await arrivesAt("/dashboard/reports/schedules")).toBe(to("/reports"));
    expect(await arrivesAt("/dashboard/notifications/channels")).toBe(to("/settings/channels"));
    expect(await arrivesAt("/dashboard/notifications/log?state=failed")).toBe(
      to("/alerts/log?state=failed"),
    );
    expect(await arrivesAt("/dashboard/notifications")).toBe(to("/alerts"));
  });

  test("never lead to another host", async () => {
    for (const path of [
      "/dashboard//evil.example",
      "/dashboard/%2F%2Fevil.example",
      "/dashboard/%5Cevil.example",
      "/dashboard/%2e%2e//evil.example",
      "/dashboard/x/%2e%2e/%2e%2e//evil.example",
      "/dashboard/https://evil.example",
    ]) {
      let at = path;
      for (let hops = 0; hops < 4; hops++) {
        const next = await locationOf(at);
        if (typeof next === "number") break;
        const to = new URL(next, "http://app.test/");
        expect({ path, host: to.host }).toEqual({ path, host: "app.test" });
        at = to.pathname + to.search;
      }
    }
  });
});

describe("in no organization", () => {
  test("every way in ends at the page that says so, with a way out", async () => {
    const { cookie: as } = await signedIn();
    for (const path of ["/", "/dashboard", "/dashboard/hosts?q=a"]) {
      expect(await arrivesAt(path, as)).toBe("/no-organization");
    }
    const html = await (await app.get("/no-organization", as)).text();
    expect(html).toContain("Ask an owner");
    expect(html).toContain("Log out");
    expect((await app.get(`/${first.slug}`, as)).status).toBe(404);
  });

  test("the password can still be changed", async () => {
    const { cookie: as } = await signedIn();
    expect(await locationOf("/change-password", as)).toBe(200);
  });
});
