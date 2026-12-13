/// <reference types="bun" />

import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

// revalidatePath takes the route's pattern ("/[org]/hosts"), not a link
// inside the organization ("/hosts"), and says nothing when no route matches.
// Every call in the app is for an organization's pages, so each one has to
// spell out a pattern under /[org] that exists.

const calls = [...new Bun.Glob("**/*.{ts,tsx}").scanSync(import.meta.dir)]
  .filter((file) => !/\.test\.tsx?$/.test(file))
  .flatMap((file) => {
    const source = readFileSync(join(import.meta.dir, file), "utf8");

    return [...source.matchAll(/\brevalidatePath\(\s*([^,)]*)/g)].map((m) => ({
      file,
      path: m[1].trim(),
    }));
  });

const isOrganizationRoute = (path: string) => {
  const route = /^"(\/\[org\](?:\/[^"]+)?)"$/.exec(path)?.[1];

  return route !== undefined && existsSync(join(import.meta.dir, "app", route));
};

test("the scan finds the calls", () => {
  expect(calls.length).toBeGreaterThan(5);
});

test("revalidatePath names a route under /[org]", () => {
  expect(calls.filter(({ path }) => !isOrganizationRoute(path))).toEqual([]);
});
