"use client";

import { CopyButton } from "@limpet/ui/components/chatcn/copy-button";
import Image from "next/image";
import { useState } from "react";

import { OrgLink } from "@/components/org-link";
import { cn } from "@/lib/utils";

import { CreateTokenButton } from "./api-tokens/create-token-dialog";
import { API_TOKENS_URL, CONNECTED_APPS_URL } from "./links";

// @lobehub/icons-static-svg 1.107.0 (MIT, see public/brand/mcp/LICENSE)
// except OpenCode, whose two-tone mark comes from opencode.ai.
const clients = [
  { name: "Claude Code", icon: "claude-color" },
  { name: "Codex", icon: "codex-color" },
  { name: "Cursor", icon: "cursor" },
  { name: "OpenCode", icon: "opencode" },
  { name: "Other", icon: "mcp" },
] as const;

type Client = (typeof clients)[number]["name"];

const linkClass = "text-chatcn-fg font-medium underline underline-offset-4";

function Snippet({ value, label }: { value: string; label: string }) {
  return (
    <div className="bg-chatcn-fill text-chatcn-fg mt-2 flex items-start gap-1 rounded-lg border p-1.5">
      <pre className="min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere] p-1.5 text-xs">
        {value}
      </pre>
      <CopyButton label={label} value={value} className="shrink-0" />
    </div>
  );
}

function TokenSetup({ client, url }: { client: Client; url: string }) {
  const cursor = client === "Cursor";
  const config = cursor
    ? { mcpServers: { limpet: { url, headers: { Authorization: "Bearer ${env:LIMPET_TOKEN}" } } } }
    : {
        mcp: {
          limpet: {
            type: "remote",
            url,
            oauth: false,
            headers: { Authorization: "Bearer {env:LIMPET_TOKEN}" },
          },
        },
      };

  return (
    <>
      <li>
        Create a token for {client === "Other" ? "your client" : client} and copy it when prompted.{" "}
        {client !== "Other" && (
          <>
            Set <code>LIMPET_TOKEN</code> in the environment where you launch {client}.
          </>
        )}
        <div className="mt-3">
          <CreateTokenButton mcpUrl={url} />
        </div>
      </li>
      {client === "Other" ? (
        <li>
          Add a Streamable HTTP server named <code>limpet</code> with this URL.
          <Snippet label="Copy server URL" value={url} />
          <p className="mt-3">
            Paste the token into the bearer token field. If your client takes headers, replace{" "}
            <code>&lt;token&gt;</code> below with your token.
          </p>
          <Snippet label="Copy header template" value="Authorization: Bearer <token>" />
        </li>
      ) : client === "Codex" || client === "Claude Code" ? (
        <li>
          Run this command in your terminal, then start a new {client} session.
          <Snippet
            label="Copy command"
            value={
              client === "Codex"
                ? `codex mcp add limpet --url ${url} --bearer-token-env-var LIMPET_TOKEN`
                : `claude mcp add --transport http limpet ${url} --header "Authorization: Bearer $LIMPET_TOKEN"`
            }
          />
          {client === "Claude Code" && (
            <p className="mt-2 text-xs">
              Claude Code saves the expanded token in its local configuration.
            </p>
          )}
        </li>
      ) : (
        <li>
          Add this to{" "}
          <code>{cursor ? "~/.cursor/mcp.json" : "~/.config/opencode/opencode.json"}</code> and
          restart {client}. If you already have a <code>{cursor ? "mcpServers" : "mcp"}</code>{" "}
          section, add only the <code>limpet</code> entry inside it.
          <Snippet label="Copy configuration" value={JSON.stringify(config, null, 2)} />
        </li>
      )}
    </>
  );
}

export function ConnectClient({ url }: { url: string }) {
  const [client, setClient] = useState<Client>("Claude Code");
  const [token, setToken] = useState(false);
  const browser = client === "Claude Code" && !token;

  return (
    <section className="flex w-full max-w-3xl min-w-0 flex-col gap-4 text-sm">
      <h3 className="font-semibold">Connect an AI assistant</h3>
      <div role="group" aria-label="MCP client" className="flex flex-wrap gap-2">
        {clients.map(({ name, icon }) => (
          <button
            type="button"
            key={name}
            aria-pressed={client === name}
            onClick={() => {
              if (name === client) return;

              setClient(name);
              setToken(false);
            }}
            className={cn(
              "flex items-center gap-2 rounded-lg border px-3 py-2 font-medium transition-colors",
              client === name ? "border-chatcn-blue bg-chatcn-blue-bg" : "hover:bg-chatcn-fill",
            )}
          >
            <Image
              alt=""
              width={20}
              height={20}
              src={`/brand/mcp/${icon}.svg`}
              className={cn("size-5", (name === "Cursor" || name === "Other") && "dark:invert")}
            />
            {name}
          </button>
        ))}
      </div>
      <div
        key={client}
        className="text-chatcn-fg-muted flex min-w-0 flex-col gap-4 [&_code]:text-chatcn-fg"
      >
        <ol className="flex list-decimal flex-col gap-4 pl-5 marker:font-medium marker:text-chatcn-fg [&>li]:pl-1">
          {browser ? (
            <>
              <li>
                Add limpet.sh as an MCP server in your terminal.
                <Snippet
                  label="Copy command"
                  value={`claude mcp add --transport http limpet ${url}`}
                />
              </li>
              <li>
                In Claude Code, run <code>/mcp</code>, select <code>limpet</code> and choose{" "}
                <strong>Authenticate</strong>. In your browser, confirm the organization and choose{" "}
                <strong>Allow</strong>.
              </li>
            </>
          ) : (
            <TokenSetup client={client} url={url} />
          )}
          <li>
            Try asking{" "}
            <span className="text-chatcn-fg">
              &ldquo;Which vulnerabilities should I fix first?&rdquo;
            </span>
          </li>
        </ol>
        <p>
          Revoke access in{" "}
          {browser ? (
            <OrgLink href={CONNECTED_APPS_URL} className={linkClass}>
              Connected apps
            </OrgLink>
          ) : (
            <OrgLink href={API_TOKENS_URL} className={linkClass}>
              API tokens
            </OrgLink>
          )}
          .
        </p>
        {!browser && client !== "Other" && (
          <details className="border-t pt-4">
            <summary className="cursor-pointer font-medium">Trouble connecting?</summary>
            <p className="mt-2">
              Check that your token is still active and that <code>LIMPET_TOKEN</code> contains just
              the token, without <code>Bearer</code>.{" "}
              {client === "Cursor"
                ? "Quit Cursor completely and reopen it from a terminal where the variable is set."
                : client === "Claude Code"
                  ? "If limpet is already configured, run "
                  : `Restart ${client} from the terminal where you set the variable.`}
              {client === "Claude Code" && (
                <>
                  <code>claude mcp remove limpet</code> before adding it again.
                </>
              )}
            </p>
          </details>
        )}
        {client === "Claude Code" && (
          <div className="flex flex-col items-start gap-3 border-t pt-4">
            <button type="button" className={linkClass} onClick={() => setToken(!token)}>
              {browser
                ? "Use an API token for CI or headless sessions"
                : "Sign in with your browser instead"}
            </button>
            {browser && (
              <details>
                <summary className="cursor-pointer font-medium">Trouble signing in?</summary>
                <p className="mt-2">
                  Your limpet.sh server needs outbound HTTPS access to <code>claude.ai</code> to
                  fetch Claude Code's client metadata. If access is blocked, use an API token.
                </p>
              </details>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
