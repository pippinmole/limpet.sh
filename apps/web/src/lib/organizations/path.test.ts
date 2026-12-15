/// <reference types="bun" />

import { describe, expect, test } from "bun:test";

import { orgPath } from "./path";

describe("orgPath", () => {
  test("puts the slug first", () => {
    expect(orgPath("acme", "/hosts?q=a")).toBe("/dashboard/acme/hosts?q=a");
    expect(orgPath("acme", "/hosts/123#top")).toBe("/dashboard/acme/hosts/123#top");
  });

  test("no path is the organization's home", () => {
    expect(orgPath("acme")).toBe("/dashboard/acme");
    expect(orgPath("acme", "")).toBe("/dashboard/acme");
    expect(orgPath("acme", "/")).toBe("/dashboard/acme");
  });

  test("a query alone stays on the home", () => {
    expect(orgPath("acme", "?q=a")).toBe("/dashboard/acme?q=a");
  });
});
