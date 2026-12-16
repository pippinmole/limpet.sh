/// <reference types="bun" />

import { describe, expect, test } from "bun:test";

import { isHostInstall } from "@/lib/queries-docker";

describe("isHostInstall", () => {
  test("true when the agent runs on the host", () => {
    expect(
      isHostInstall({
        host_mount: {
          status: "skipped",
          reason: "agent runs on the host (LIMPET_HOST_ROOT=/)",
        },
      }),
    ).toBe(true);
  });
  test("false for a container agent, a remote target and no status", () => {
    expect(isHostInstall({ host_mount: { status: "ok" } })).toBe(false);
    expect(
      isHostInstall({
        host_mount: {
          status: "skipped",
          reason: "only meaningful for the local host",
        },
      }),
    ).toBe(false);
    expect(isHostInstall(null)).toBe(false);
  });
});
