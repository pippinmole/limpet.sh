/// <reference types="bun" />

import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import {
  AGENT_ACCESS_URL,
  AGENT_INSTALL_EXAMPLE,
  agentInstallCommand,
  shellQuote,
  PLATFORM_INSTALL_COMMAND,
} from "./install-commands";

const RAW = "https://raw.githubusercontent.com/pippinmole/upkeep.sh/main/install";

describe("install commands", () => {
  test("platform command", () => {
    expect(PLATFORM_INSTALL_COMMAND).toBe(`curl -fsSL ${RAW}/platform.sh | sudo sh`);
  });
  test("agent command", () => {
    expect(agentInstallCommand("https://api.example.com", "-tok_1", "1.2.3")).toBe(
      `curl -fsSL ${RAW}/agent.sh | sudo \\\n  UPKEEP_SERVER=https://api.example.com \\\n  UPKEEP_TOKEN=-tok_1 \\\n  UPKEEP_VERSION=1.2.3 \\\n  sh`,
    );
  });
  test("agent command pins the dashboard's release by default", () => {
    expect(agentInstallCommand("https://a.example", "t")).toMatch(
      /UPKEEP_VERSION=\d+\.\d+\.\d+\S* \\\n {2}sh$/,
    );
  });
  test("shellQuote", () => {
    expect(shellQuote("https://api.example.com:8443/x")).toBe("https://api.example.com:8443/x");
    expect(shellQuote("https://a.example/?a=1&b=$(id)")).toBe("'https://a.example/?a=1&b=$(id)'");
    expect(shellQuote("it's")).toBe(`'it'\\''s'`);
    expect(shellQuote("")).toBe("''");
  });
  test("agent example ends in the token placeholder", () => {
    expect(AGENT_INSTALL_EXAMPLE).toBe(
      `curl -fsSL ${RAW}/agent.sh | sudo UPKEEP_SERVER=URL UPKEEP_TOKEN=… sh`,
    );
  });
  test("the README has the section AGENT_ACCESS_URL links to", () => {
    expect(AGENT_ACCESS_URL).toEndWith("#on-the-host");
    const readme = readFileSync(join(import.meta.dir, "../../../../README.md"), "utf8");

    expect(readme).toMatch(/^### On the host\r?$/m);
  });
  test("both scripts exist in the repo", () => {
    for (const f of ["platform.sh", "agent.sh"]) {
      expect(existsSync(join(import.meta.dir, "../../../../install", f))).toBe(true);
    }
  });
});
