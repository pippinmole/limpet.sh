/// <reference types="bun" />

import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

// revalidatePath takes the route's pattern ("/dashboard/[org]/hosts"), not a link
// inside the organization ("/hosts"), and says nothing when no route matches.
// refreshOrganization makes the app's only call, and has to spell out a
// pattern under /dashboard/[org] that exists.

const mentions = [...new Bun.Glob("**/*.{ts,tsx}").scanSync(import.meta.dir)]
  .filter((file) => !/\.test\.tsx?$/.test(file))
  .map((file) => ({ file, source: readFileSync(join(import.meta.dir, file), "utf8") }))
  .filter(({ source }) => source.includes("revalidatePath"));

const paths = (source: string) =>
  [...source.matchAll(/\brevalidatePath\(\s*([^,)]*)/g)].map((m) => m[1].trim());

const isOrganizationRoute = (path: string) => {
  const route = /^"(\/dashboard\/\[org\](?:\/[^"]+)?)"$/.exec(path)?.[1];

  return route !== undefined && existsSync(join(import.meta.dir, "app", route));
};

test("only refreshOrganization calls revalidatePath, with a route under /dashboard/[org]", () => {
  expect(mentions.map(({ file }) => file)).toEqual(["lib/organizations/refresh.ts"]);
  const calls = paths(mentions[0].source);

  expect(calls).toHaveLength(1);
  expect(mentions[0].source).toContain('revalidatePath("/dashboard/[org]", "layout")');
  expect(calls.filter((path) => !isOrganizationRoute(path))).toEqual([]);
});

describe("the check", () => {
  test.each([`"/dashboard/[org]"`, `"/dashboard/[org]/settings/integrations"`])(
    "accepts %s",
    (path) => {
      expect(paths(`revalidatePath(${path}, "layout")`)).toEqual([path]);
      expect(isOrganizationRoute(path)).toBe(true);
    },
  );
  test.each([
    `"/hosts"`,
    `"/dashboard/[org]/nowhere"`,
    `"/dashboard/acme/hosts"`,
    "path",
    "`/${org}`",
  ])("rejects %s", (path) => {
    expect(paths(`revalidatePath(${path}, "layout")`)).toEqual([path]);
    expect(isOrganizationRoute(path)).toBe(false);
  });
});
