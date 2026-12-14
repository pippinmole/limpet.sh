/// <reference types="bun" />

import { join } from "node:path";
import { test, expect } from "bun:test";

import { switchPath } from "./switch-path";

test.each([
  ["/acme", "/client-co"],
  ["/acme/hosts", "/client-co/hosts"],
  ["/acme/settings/alert-rules", "/client-co/settings/alert-rules"],
  ["/acme/hosts/6f1c", "/client-co"],
  ["/acme/hosts/6f1c/packages", "/client-co"],
  ["/acme/images/-/sha256:ab", "/client-co"],
  ["/acme/images/library/postgres", "/client-co"],
  ["/acme/vulnerabilities/CVE-2026-1", "/client-co"],
  ["/other/hosts", "/client-co"],
  ["/acme-unrelated/hosts", "/client-co"],
])("%s", (from, to) => expect(switchPath(from, "acme", "client-co")).toBe(to));

test("switching keeps every section without dynamic segments", () => {
  const dir = join(import.meta.dir, "../../app/[org]");
  const sections = [...new Bun.Glob("**/page.tsx").scanSync(dir)].filter((f) => !f.includes("["));
  expect(sections).toContain("hosts/page.tsx");
  for (const f of sections) {
    const path = f.replace(/\/?page\.tsx$/, "");
    expect(switchPath("/acme/" + path, "acme", "bravo"), f).toBe(
      path ? "/bravo/" + path : "/bravo",
    );
  }
});
