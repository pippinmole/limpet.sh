/// <reference types="bun" />

import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { AGENT_VERSION } from "./agent-image";
import {
  AGENT_ACCESS_URL,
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
  test("agent command pins the dashboard release and quotes the server", () => {
    expect(agentInstallCommand("https://a.example/?x=$(id)")).toContain(
      `--server 'https://a.example/?x=$(id)' --version ${AGENT_VERSION}`,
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
