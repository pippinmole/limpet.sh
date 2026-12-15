/// <reference types="bun" />

import { join } from "node:path";
import { test, expect } from "bun:test";

import { switchPath } from "./switch-path";

test.each([
  ["/dashboard/acme", "/dashboard/client-co"],
  ["/dashboard/acme/hosts", "/dashboard/client-co/hosts"],
  ["/dashboard/acme/settings/alert-rules", "/dashboard/client-co/settings/alert-rules"],
  ["/dashboard/acme/hosts/6f1c", "/dashboard/client-co"],
  ["/dashboard/acme/hosts/6f1c/packages", "/dashboard/client-co"],
  ["/dashboard/acme/images/-/sha256:ab", "/dashboard/client-co"],
  ["/dashboard/acme/images/library/postgres", "/dashboard/client-co"],
  ["/dashboard/acme/vulnerabilities/CVE-2026-1", "/dashboard/client-co"],
  ["/dashboard/other/hosts", "/dashboard/client-co"],
  ["/acme-unrelated/hosts", "/dashboard/client-co"],
])("%s", (from, to) => expect(switchPath(from, "acme", "client-co")).toBe(to));

test("switching keeps every section without dynamic segments", () => {
  const dir = join(import.meta.dir, "../../app/dashboard/[org]");
  const sections = [...new Bun.Glob("**/page.tsx").scanSync(dir)].filter((f) => !f.includes("["));

  expect(sections).toContain("hosts/page.tsx");

  for (const f of sections) {
    const path = f.replace(/\/?page\.tsx$/, "");

    expect(switchPath("/dashboard/acme/" + path, "acme", "bravo"), f).toBe(
      path ? "/dashboard/bravo/" + path : "/dashboard/bravo",
    );
  }
});
