/// <reference types="bun" />

import { describe, expect, test } from "bun:test";

import { orgPath } from "./path";

describe("orgPath", () => {
  test("puts the slug first", () => {
    expect(orgPath("acme", "/hosts?q=a")).toBe("/acme/hosts?q=a");
    expect(orgPath("acme", "/hosts/123#top")).toBe("/acme/hosts/123#top");
  });

  test("no path is the organization's home", () => {
    expect(orgPath("acme")).toBe("/acme");
    expect(orgPath("acme", "")).toBe("/acme");
    expect(orgPath("acme", "/")).toBe("/acme");
  });

  test("a query alone stays on the home", () => {
    expect(orgPath("acme", "?q=a")).toBe("/acme?q=a");
  });
});
