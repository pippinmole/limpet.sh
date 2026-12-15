/// <reference types="bun" />

import { afterAll, expect, mock, spyOn, test } from "bun:test";

// A database that answers every query with no rows: enough for Better Auth
// to initialize, and these requests must be refused before they reach it.
const query = async () => ({ rows: [], rowCount: 0, command: "SELECT" });

mock.module("./db", () => ({
  pool: { query, connect: async () => ({ query, release: () => {} }) },
}));

// Read when ./auth loads: the MCP plugin refuses to start without a URL.
process.env.BETTER_AUTH_URL ??= "http://localhost:3000";
process.env.BETTER_AUTH_SECRET ??= "unit-test-secret-not-for-production";

// Better Auth logs, from loading on, that the fake database has no tables. A
// request it doesn't refuse first rejects with that, which fails the test.
const log = spyOn(console, "error").mockImplementation(() => {});

afterAll(() => log.mockRestore());

// The query string gives this file the real module even when another test
// file in the same run has replaced ./auth with a mock.
const { appBaseUrl, authServer, organizationPlugin } = (await import(
  `./auth.ts?${import.meta.file}`
)) as typeof import("./auth");

// Every rule about organizations lives in our own server actions, so the
// plugin's endpoints must all be off (docs/MEMBERS.md#enforcement).
test("no organization endpoint is reachable over HTTP", async () => {
  // addMember has no path: Better Auth never serves it. A path parameter is
  // filled in, since disabledPaths compares whole paths literally.
  const paths = Object.values(organizationPlugin.endpoints)
    .map((e) => (e as { path?: string }).path)
    .filter((path) => path !== undefined)
    .map((path) => path.replace(/:\w+/g, "x"));

  expect(paths.length).toBeGreaterThan(15);

  for (const path of paths) {
    for (const method of ["GET", "POST"]) {
      const res = await authServer.handler(
        new Request(`${appBaseUrl()}/api/auth${path}`, { method }),
      );

      expect([path, method, res.status]).toEqual([path, method, 404]);
    }
  }
});
