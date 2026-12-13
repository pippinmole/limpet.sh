import { InfoIcon } from "@upkeep/ui/lib/chatcn-icons";
import type { Metadata } from "next";

import { CopyButton } from "@upkeep/ui/components/chatcn/copy-button";
import { OrgLink } from "@/components/org-link";
import { API_TOKEN_PREFIX, appBaseUrl } from "@/lib/auth";
import { requireViewer } from "@/lib/viewer";

import { API_TOKENS_URL, CONNECTED_APPS_URL } from "./links";

export const metadata: Metadata = { title: "Integrations" };

const linkClass = "text-chatcn-fg font-medium underline underline-offset-4";

function Command({ command }: { command: string }) {
  return (
    <div className="relative mt-2">
      <pre className="bg-chatcn-fill text-chatcn-fg overflow-x-auto rounded-md border p-3 pr-12 text-xs">
        {command}
      </pre>
      <CopyButton className="absolute top-2 right-2" value={command} />
    </div>
  );
}

// Connect: how to add this install to Claude Code (docs/MCP.md#stories),
// with a browser sign-in, or with an API token for headless use. The URL is
// BETTER_AUTH_URL, the address users sign in at, so the commands are right
// for this install as it stands.
export default async function ConnectPage({ params }: { params: Promise<{ org: string }> }) {
  await requireViewer((await params).org);
  const url = `${appBaseUrl()}/api/mcp`;
  const command = `claude mcp add --transport http upkeep ${url}`;
  const headless = `${command} --header "Authorization: Bearer ${API_TOKEN_PREFIX}…"`;

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <section className="flex flex-col gap-3">
        <h3 className="text-sm font-semibold">Connect Claude Code</h3>
        <ol className="text-chatcn-fg-muted flex list-decimal flex-col gap-3 pl-5 text-sm">
          <li className="pl-1">
            <span>Add this install as an MCP server:</span>
            <Command command={command} />
          </li>
          <li className="pl-1">
            In Claude Code, run <code className="text-chatcn-fg">/mcp</code>, pick{" "}
            <code className="text-chatcn-fg">upkeep</code> and choose{" "}
            <span className="text-chatcn-fg font-medium">Authenticate</span>.
          </li>
          <li className="pl-1">
            Your browser opens on upkeep.sh. Sign in if asked, check what Claude Code will be able
            to do, and choose <span className="text-chatcn-fg font-medium">Allow</span>.
          </li>
          <li className="pl-1">
            Back in Claude Code, ask something like &ldquo;summarize my upkeep.sh workspace&rdquo;.
          </li>
        </ol>
        <p className="text-chatcn-fg-muted text-sm">
          Claude Code reads the workspace with your permissions and can&apos;t change anything. It
          then appears under{" "}
          <OrgLink href={CONNECTED_APPS_URL} className={linkClass}>
            Connected apps
          </OrgLink>
          , where you can revoke it.
        </p>
      </section>

      <section className="flex flex-col gap-3">
        <h3 className="text-sm font-semibold">Without a browser</h3>
        <p className="text-chatcn-fg-muted text-sm">
          For <code className="text-chatcn-fg">claude -p</code> in cron or CI, the Agent SDK, or a
          machine without a browser: create a token under{" "}
          <OrgLink href={API_TOKENS_URL} className={linkClass}>
            API tokens
          </OrgLink>{" "}
          and pass it as a header instead of signing in:
        </p>
        <Command command={headless} />
        <p className="text-chatcn-fg-muted text-sm">
          Replace <code className="text-chatcn-fg">{API_TOKEN_PREFIX}…</code> with the token. It
          reads the workspace with your permissions until it expires or you revoke it.
        </p>
      </section>

      <div className="border-info/40 bg-info/10 flex gap-3 rounded-lg border px-4 py-3 text-sm">
        <InfoIcon className="text-info-fg mt-0.5 size-4 shrink-0" aria-hidden />
        <p>
          Signing in needs outbound HTTPS to <code>claude.ai</code>: this install fetches Claude
          Code&apos;s client metadata from there (and again about once an hour). An install that
          can&apos;t reach the internet can connect Claude Code with an API token instead.
        </p>
      </div>
    </div>
  );
}
