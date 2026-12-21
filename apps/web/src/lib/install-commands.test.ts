/// <reference types="bun" />

import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";

import {
  AGENT_INSTALL_EXAMPLE,
  agentInstallCommand,
  shellQuote,
  PLATFORM_INSTALL_COMMAND,
} from "./install-commands";

const RAW = "https://raw.githubusercontent.com/pippinmole/limpet.sh/main/install";

describe("install commands", () => {
  test("platform command", () => {
    expect(PLATFORM_INSTALL_COMMAND).toBe(`curl -fsSL ${RAW}/platform.sh | sudo sh`);
  });
  test("host install leaves enrollment to the interactive CLI", () => {
    expect(agentInstallCommand("https://api.example.com", "1.2.3")).toBe(
      `curl -fsSL ${RAW}/agent.sh | sudo sh -s -- --install-only \\\n  --server https://api.example.com --version 1.2.3 \\\n  && sudo limpet up`,
    );
  });
  test("without a release version, the script picks the latest release", () => {
    expect(agentInstallCommand("https://api.example.com", null)).toBe(
      `curl -fsSL ${RAW}/agent.sh | sudo sh -s -- --install-only \\\n  --server https://api.example.com \\\n  && sudo limpet up`,
    );
  });
  test("agent command quotes the server", () => {
    expect(agentInstallCommand("https://a.example/?x=$(id)", "1.2.3")).toContain(
      "--server 'https://a.example/?x=$(id)' --version 1.2.3",
    );
  });
  test("shellQuote", () => {
    expect(shellQuote("https://api.example.com:8443/x")).toBe("https://api.example.com:8443/x");
    expect(shellQuote("https://a.example/?a=1&b=$(id)")).toBe("'https://a.example/?a=1&b=$(id)'");
    expect(shellQuote("it's")).toBe(`'it'\\''s'`);
    expect(shellQuote("")).toBe("''");
  });
  test("agent example prompts for enrollment", () => {
    expect(AGENT_INSTALL_EXAMPLE).toBe(
      `curl -fsSL ${RAW}/agent.sh | sudo sh -s -- --install-only --server URL && sudo limpet up`,
    );
  });
  test("both scripts exist in the repo", () => {
    for (const f of ["platform.sh", "agent.sh"]) {
      expect(existsSync(join(import.meta.dir, "../../../../install", f))).toBe(true);
    }
  });
});
