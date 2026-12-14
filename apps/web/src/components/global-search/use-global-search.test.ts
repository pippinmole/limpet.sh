/// <reference types="bun" />

import { test, expect } from "bun:test";

import { emptyGroups } from "@/lib/search/map";

import { searchState } from "./use-global-search";

test("only keep previous results while searching the same organization", () => {
  const data = { query: "web", groups: emptyGroups() };
  const answer = { org: "acme", q: "web", data, error: false };

  expect(searchState("acme", "web-2", answer)).toEqual({ data, loading: true, error: false });
  expect(searchState("bravo", "web", answer)).toEqual({ data: null, loading: true, error: false });
  expect(searchState("bravo", "db", answer)).toEqual({ data: null, loading: true, error: false });
});
