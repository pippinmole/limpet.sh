/// <reference types="bun" />

import { describe, expect, test } from "bun:test";

import { releaseVersion, resolveAgentImage } from "./agent-image";

describe("agent version", () => {
  test("a release image names its own version", () => {
    for (const v of ["1.2.3", "1.2.3-rc.1"]) {
      expect(releaseVersion({ LIMPET_BUILD_VERSION: v })).toBe(v);
      expect(resolveAgentImage({ LIMPET_BUILD_VERSION: v })).toBe(
        `ghcr.io/pippinmole/limpet-agent:${v}`,
      );
    }
  });

  test("a build from source never names a version, which may not be published", () => {
    for (const v of [undefined, "", "dev", "ci-0a1b2c", "1.2", "1.2.3 --token x"]) {
      expect(releaseVersion({ LIMPET_BUILD_VERSION: v })).toBeNull();
      expect(resolveAgentImage({ LIMPET_BUILD_VERSION: v })).toBe(
        "ghcr.io/pippinmole/limpet-agent:latest",
      );
    }
  });

  test("LIMPET_AGENT_IMAGE overrides the image; blank keeps the default", () => {
    const env = { LIMPET_BUILD_VERSION: "1.2.3" };

    expect(resolveAgentImage({ ...env, LIMPET_AGENT_IMAGE: "  " })).toBe(resolveAgentImage(env));
    expect(resolveAgentImage({ ...env, LIMPET_AGENT_IMAGE: "reg.example/limpet-agent:9" })).toBe(
      "reg.example/limpet-agent:9",
    );
  });
});
