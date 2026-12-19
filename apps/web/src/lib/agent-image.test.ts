/// <reference types="bun" />

import { readFileSync } from "fs";
import { join } from "path";
import { describe, expect, test } from "bun:test";

import { DEFAULT_AGENT_IMAGE, resolveAgentImage } from "./agent-image";

describe("agent image pin", () => {
  test("is an exact pippinmole release, never :latest", () => {
    expect(DEFAULT_AGENT_IMAGE).toMatch(
      /^ghcr\.io\/pippinmole\/limpet-agent:\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/,
    );
  });

  test("LIMPET_AGENT_IMAGE overrides it; unset or blank keeps the default", () => {
    expect(resolveAgentImage({})).toBe(DEFAULT_AGENT_IMAGE);
    expect(resolveAgentImage({ LIMPET_AGENT_IMAGE: "  " })).toBe(DEFAULT_AGENT_IMAGE);
    expect(resolveAgentImage({ LIMPET_AGENT_IMAGE: "reg.example/limpet-agent:1.2.3" })).toBe(
      "reg.example/limpet-agent:1.2.3",
    );
  });

  test("the compose example pins the same image", () => {
    const compose = readFileSync(
      join(import.meta.dir, "../../../../agent/docker-compose.example.yml"),
      "utf8",
    );

    expect(compose).toContain(`image: ${DEFAULT_AGENT_IMAGE}\n`);
  });
});
