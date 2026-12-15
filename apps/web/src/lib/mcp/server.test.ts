/// <reference types="bun" />

import { expect, mock, test } from "bun:test";

import { BASE, testViewer } from "./test-utils";

mock.module("@/lib/auth", () => ({ appBaseUrl: () => BASE }));

const { toolContext } = await import("./server");

test("dashboard links lead into the viewer's organization", () => {
  const { dashboardUrl } = toolContext({ ...testViewer, slug: "globex" });

  expect(dashboardUrl("/hosts/h1")).toBe(`${BASE}/dashboard/globex/hosts/h1`);
  expect(dashboardUrl("/")).toBe(`${BASE}/dashboard/globex`);
});
