/// <reference types="bun" />
import { expect, test } from "bun:test";
import { safeNext } from "./safe-next";

test("keeps local paths, queries and fragments", () => {
  for (const path of ["/", "/invite/123", "/acme/hosts?page=3#servers"])
    expect(safeNext(path)).toBe(path);
});

test("rejects external, ambiguous and non-string redirects", () => {
  for (const value of [
    null,
    {},
    ["/"],
    "",
    "relative",
    "//evil.test",
    "/\\evil.test",
    "https://evil.test",
    "javascript:alert(1)",
    "/\n/evil.test",
    "/a/..//evil.test",
    "/%2fexample.com",
    "/%5cevil.test",
    "//localhost",
  ])
    expect(safeNext(value)).toBeNull();
});
