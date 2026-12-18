import { CopyButton } from "@limpet/ui/components/chatcn/copy-button";
import { Kbd } from "@limpet/ui/components/chatcn/kbd";

import {
  AGENT_ACCESS_URL,
  AGENT_INSTALL_EXAMPLE,
  PLATFORM_INSTALL_COMMAND,
} from "@/lib/install-commands";

const steps = [
  {
    title: "Install the platform",
    body: "One box runs the dashboard, API, worker and Postgres in Docker. The script generates the secrets, asks for your public URL, then starts everything. Put your reverse proxy in front of ports 8080 and 3000.",
    command: PLATFORM_INSTALL_COMMAND,
  },
  {
    title: "Install your limpets",
    body: (
      <>
        Put a limpet (agent) on each server you want to monitor. Limpets → Install a limpet gives
        you an install command. Paste the separate token at the hidden prompt. A limpet runs as a
        systemd service, only reads and opens no ports.{" "}
        <a href={AGENT_ACCESS_URL} className="underline underline-offset-4">
          See what it can access
        </a>
        .
      </>
    ),
    command: AGENT_INSTALL_EXAMPLE,
  },
  {
    title: "Ask Claude what to fix (soon)",
    body: "Connect Claude Code to the read-only MCP server, run /mcp to sign in, then ask for your top vulnerabilities.",
    command: "claude mcp add --transport http limpet https://limpet.example.com/api/mcp",
  },
];

export function Cli({ hosted }: { hosted: boolean }) {
  return (
    <section id="cli" aria-labelledby="cli-heading" className="scroll-mt-14 bg-chatcn-bg-subtle">
      <div className="mx-auto max-w-6xl px-4 py-24 sm:px-6">
        <div className="max-w-2xl">
          <h2
            id="cli-heading"
            className="chatcn-text-40 font-semibold tracking-tight text-chatcn-fg"
          >
            {hosted ? "Run limpet.sh on your own server" : "Up and running from the terminal"}
          </h2>
          <p className="mt-3 chatcn-text-16 text-chatcn-fg-muted">
            Three commands from an empty box to a ranked patch list. The platform ships as signed
            images on GitHub Container Registry; each limpet (agent) is a single binary. Press{" "}
            <Kbd>⌘</Kbd> <Kbd>K</Kbd> in the dashboard to jump anywhere.
          </p>
        </div>

        <ol className="mt-12 grid grid-cols-1 gap-4 md:grid-cols-3">
          {steps.map((step, i) => (
            <li
              key={step.title}
              className="flex flex-col gap-4 rounded-chatcn-xl border border-chatcn-border bg-chatcn-card gloss p-6 shadow-chatcn-md"
            >
              <div className="flex items-start gap-3">
                <span
                  aria-hidden="true"
                  className="grid size-7 shrink-0 place-items-center rounded-full bg-chatcn-fill chatcn-text-13 font-medium text-chatcn-fg tabular-nums"
                >
                  {i + 1}
                </span>
                <div>
                  <h3 className="chatcn-text-16 font-medium text-chatcn-fg">{step.title}</h3>
                  <p className="mt-1 chatcn-text-14 text-chatcn-fg-muted">{step.body}</p>
                </div>
              </div>
              <div className="mt-auto flex items-start gap-2 rounded-chatcn-lg border border-chatcn-border bg-chatcn-surface py-1 ps-3 pe-1">
                <span
                  aria-hidden="true"
                  className="py-1.5 font-mono chatcn-text-13 text-chatcn-fg-subtle"
                >
                  $
                </span>
                <code className="min-w-0 flex-1 py-1.5 font-mono chatcn-text-13 wrap-anywhere text-chatcn-fg">
                  {step.command}
                </code>
                <CopyButton value={step.command} label={`Copy: ${step.command}`} />
              </div>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
