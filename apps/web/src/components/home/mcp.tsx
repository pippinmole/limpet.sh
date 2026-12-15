import { buttonVariants } from "@upkeep/ui/components/chatcn/button";
import { CopyButton } from "@upkeep/ui/components/chatcn/copy-button";
import { ArrowRightIcon, EyeIcon, HistoryIcon, KeyRoundIcon } from "@upkeep/ui/lib/chatcn-icons";
import { AgentSession } from "@/components/home/agent-session";
import { AgentStack } from "@/components/home/agent-stack";
import { AsciiField } from "@/components/home/ascii-field";

const CONNECT_COMMAND = "claude mcp add --transport http upkeep https://upkeep.example.com/api/mcp";

const promises = [
  {
    icon: EyeIcon,
    text: "Read-only. Nothing an AI client calls changes data.",
  },
  { icon: KeyRoundIcon, text: "Signed in as you with OAuth, or an API token." },
  { icon: HistoryIcon, text: "Every call is logged for 90 days." },
];

export function Mcp() {
  return (
    <div className="relative isolate overflow-hidden">
      <AsciiField className="absolute inset-0 -z-10 text-chatcn-fg" />
      <section
        id="mcp"
        aria-labelledby="mcp-heading"
        className="mx-auto flex max-w-6xl scroll-mt-14 flex-col gap-12 px-4 py-24 sm:px-6"
      >
        {/* Copy above, session below at full width so its lines never wrap on desktop. */}
        <div className="grid grid-cols-1 items-end gap-6 lg:grid-cols-2 lg:gap-12">
          <div className="flex flex-col items-start gap-6">
            <span className="rounded-full border border-chatcn-blue-border bg-chatcn-blue-bg px-2 py-0.5 chatcn-text-12 font-medium text-chatcn-blue">
              Coming soon
            </span>
            <div>
              <h2
                id="mcp-heading"
                className="chatcn-text-40 font-semibold tracking-tight text-balance text-chatcn-fg"
              >
                Ask your servers what to fix
              </h2>
              <p className="mt-3 chatcn-text-16 text-pretty text-chatcn-fg-muted">
                Connect Claude Code, Codex or any MCP client to upkeep.sh. It answers from your real
                hosts, images and findings, then patches with its own tools while you approve each
                step.
              </p>
              <div className="mt-5 flex items-center gap-3">
                <AgentStack size="md" ringClassName="ring-chatcn-bg" />
                <span className="chatcn-text-13 text-chatcn-fg-subtle">
                  and any other MCP client
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-col items-start gap-6">
            <ul className="flex flex-col gap-2">
              {promises.map(({ icon: Icon, text }) => (
                <li
                  key={text}
                  className="flex items-center gap-2 chatcn-text-14 text-chatcn-fg-muted"
                >
                  <Icon aria-hidden="true" className="size-4 shrink-0 text-chatcn-fg-subtle" />
                  {text}
                </li>
              ))}
            </ul>

            <div className="flex w-full items-center gap-2 rounded-chatcn-lg border border-chatcn-border bg-chatcn-surface py-1 ps-3 pe-1">
              <span aria-hidden="true" className="font-mono chatcn-text-13 text-chatcn-fg-subtle">
                $
              </span>
              <code className="min-w-0 flex-1 truncate font-mono chatcn-text-13 text-chatcn-fg">
                {CONNECT_COMMAND}
              </code>
              <CopyButton value={CONNECT_COMMAND} label="Copy the connect command" />
            </div>

            <a
              href="https://github.com/pippinmole/upkeep.sh/blob/main/docs/MCP.md"
              className={buttonVariants({ variant: "outline", size: "md" })}
            >
              See how it works
              <ArrowRightIcon aria-hidden="true" />
            </a>
          </div>
        </div>

        <AgentSession />
      </section>
    </div>
  );
}
