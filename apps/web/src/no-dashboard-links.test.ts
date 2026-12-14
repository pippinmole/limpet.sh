/// <reference types="bun" />

import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Pages live under /dashboard/<organization>/…. Code builds their addresses
// with orgPath on the server, and OrgLink or useOrgPath in the browser.

const files = [...new Bun.Glob("**/*.{ts,tsx}").scanSync(import.meta.dir)]
  .filter((f) => !/\.test\.tsx?$/.test(f))
  .map((f) => ({ file: f, source: readFileSync(join(import.meta.dir, f), "utf8") }));

const matching = (pattern: RegExp, list = files) =>
  list.filter(({ source }) => pattern.test(source)).map(({ file }) => file);

test("only orgPath spells out a /dashboard address", () => {
  const rest = files.filter(
    ({ file }) => !file.startsWith("app/dashboard/") && file !== "lib/organizations/path.ts",
  );

  expect(rest.length).toBeGreaterThan(100);
  expect(matching(/["'`]\/dashboard(?!\/\[org\])/, rest)).toEqual([]);
});

// A plain Link to "/hosts" would leave the organization out.
test("an organization's pages link with OrgLink", () => {
  const pages = files.filter(({ file }) => file.startsWith("app/dashboard/[org]/"));

  expect(pages.length).toBeGreaterThan(100);
  // The change-password page is nobody's: it lives outside the organization.
  expect(matching(/<Link\b(?!\s+href="\/change-password")/, pages)).toEqual([]);
});

test("so do the components they share", () => {
  const shared = files.filter(({ file }) => file.startsWith("components/"));
  const plain = matching(/from "next\/link"/, shared);

  expect(plain.filter((f) => !f.startsWith("components/home/")).sort()).toEqual([
    "components/layout/nav-user.tsx", // change-password
    "components/layout/organization-switcher.tsx", // changes organizations or opens /new
    "components/org-link.tsx",
    "components/ui/pagination.tsx", // given whole addresses by pager.tsx
  ]);
});
