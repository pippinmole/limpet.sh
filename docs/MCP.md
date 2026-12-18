# MCP server

Spec, 2026-10-04. Status: **built**. The build plan and the PR stack are in
[tasks/mcp-server.md](tasks/mcp-server.md); the reasoning behind the main choices is in
[decisions/mcp-server-in-web.md](decisions/mcp-server-in-web.md) and
[decisions/mcp-auth.md](decisions/mcp-auth.md). Where this doc and the code disagree, the code wins.

## Summary

limpet.sh serves a remote [MCP](https://modelcontextprotocol.io) server at **`/api/mcp`** on the dashboard's
domain, so an AI client such as Claude Code can ask questions about the estate: which vulnerabilities to fix
first, what to upgrade on a host, where a vulnerable package sits inside an image, and whether a fix has landed.

- **Read-only.** The first release has only read tools. Nothing an AI client calls changes data in limpet.sh.
- **Facts, not execution.** The MCP server never runs anything on a host. Claude applies fixes with its own
  tools (a shell, SSH, the user's repo) under the user's own permission prompts, then uses limpet.sh to check
  the result. This keeps the agent's "collects facts only" property ([ARCHITECTURE.md](ARCHITECTURE.md)) true
  for the whole product.
- **Signed in as you.** Claude Code signs in through the browser with OAuth, the same way it connects to
  Clerk's or GitHub's MCP servers: `claude mcp add`, then `/mcp`, then sign in to limpet.sh and approve. Headless
  agents (cron, CI, the Agent SDK) use an **API token** instead.
- **Client setup.** The Connect tab offers Claude Code, Codex, Cursor, OpenCode and generic Streamable HTTP
  instructions. See [Clients](#clients).
- **Every call is logged** for 90 days and visible under **Settings → Integrations → Activity**.

## Stories

1. *As an administrator or member*, under **Settings → Integrations → Connect** I copy one command,
   `claude mcp add --transport http limpet https://limpet.example.com/api/mcp`, with my instance's URL already
   filled in. I run `/mcp` in Claude Code, pick `limpet`, and a browser opens on limpet.sh.
2. *If I'm not signed in*, I sign in first. If I belong to several organizations, I choose one for this
   connection. The consent page names the client and organization and offers Allow / Deny.
3. *As a user*, I ask Claude "what are the top 15 vulnerabilities I should fix, and how?". Claude calls
   `list_top_vulnerabilities` and `get_host_remediation` and answers with packages, current and fixed versions,
   affected hosts and dashboard links.
4. *As a user*, I ask Claude to patch `web-01`. Claude gets the remediation data from limpet.sh, runs the
   upgrade over SSH itself (I approve each command in Claude Code), then calls `get_finding_status` until the
   host's next snapshot shows the findings resolved.
5. *As a user*, I ask "why is my nginx image red?". Claude calls `get_image_vulnerabilities`, sees that most
   findings come from the image's OS packages (the base image), and proposes bumping `FROM` instead of patching
   packages. Claude picks the newer tag itself; limpet.sh doesn't suggest target tags.
6. *As a user*, under **Connected apps** I see each client I've authorized (name, when, last used) and can
   revoke it. The next call from that client fails and Claude Code asks me to sign in again.
7. *As a user*, under **API tokens** I create a token for a headless agent: a name and an expiry (30, 90 or 365
   days, or never; 90 by default). The token is shown once. The list shows its prefix, creation date, last use
   and expiry, and I can revoke it.
8. *As an administrator*, I see connected apps, tokens and calls for my organization, and I can revoke its
   credentials. A member sees only their own.
9. *As an administrator*, when I disable an account, change a role or remove a member, it applies to that
   person's MCP access on the next call: roles are read from `workspace_members` on every call.

## Clients

Claude Code has a tested browser sign-in flow and an API token option. Codex, Cursor and OpenCode have
token-based setup instructions. Other Streamable HTTP clients can use the server URL and bearer header.
The client must be able to reach the dashboard. Local clients can use a VPN or LAN.

**Not promised: Claude Desktop and claude.ai connectors.** Their remote connectors are reached from
Anthropic's servers, so the instance would have to be publicly reachable, and they're a separate surface to
test. They may work because the server follows the MCP spec, but the Connect tab doesn't offer them and bug
reports about them aren't release blockers. Revisit if users ask.

There is **no installer CLI** (no `limpet mcp install` like `clerk mcp install`): the Connect tab shows the
exact commands to paste. See [decisions/mcp-auth.md](decisions/mcp-auth.md#no-installer-cli).

## Authentication

Two ways to call `/api/mcp`, both ending in the same **MCP viewer**.

### OAuth (interactive clients)

Better Auth's `@better-auth/mcp` plugin makes the dashboard an OAuth 2.1 authorization server for MCP clients
(with `jwt()` for signing keys and `cimd()` for Client ID Metadata Documents). It serves the discovery
documents (RFC 8414 authorization server metadata, RFC 9728 protected resource metadata), PKCE authorization,
token issuance and refresh, and the `WWW-Authenticate` challenge a client gets when it calls without a token.

- **Login page:** the existing `/login`, which returns to the authorization request afterwards.
- **Organization selection.** `/oauth/organization` handles users with multiple memberships. The selection
  is required even if an app already has consent for another organization.
- **Consent page.** `/oauth/consent` names the organization, the client and the requested scopes. A user on a temporary
  password is sent to `/change-password` first.
- **Scopes:** `mcp:read` (every tool today). `mcp:write` is reserved for the later write tools and will
  additionally require the admin role at call time.
- **Client registration.** CIMD. Dynamic Client Registration is disabled.
- **Tokens:** short-lived access tokens bound to the `/api/mcp` resource, plus refresh tokens
  (`offline_access`) so Claude Code stays connected without signing in every hour.

### API tokens (headless agents)

For `claude -p` in cron or CI, the Agent SDK, or any client that can't do a browser sign-in. Sent as
`Authorization: Bearer upk_…`, so `claude mcp add` takes it with `--header`.

- Create a token under the chosen organization's **Settings → Integrations → API tokens**. Give it a name and
  an expiry of 30, 90 or 365 days, or choose never. 90 days is the default. The list warns 7 days before a token expires.
- Shown once. Only a hash is stored; the list shows the `upk_` prefix plus the first few characters.
- Carries `mcp:read` only, like OAuth grants. When write tools exist, a token's scopes are chosen at creation,
  and only an administrator can create a write token.
- Built on Better Auth's API key plugin (`@better-auth/api-key` 1.7.7, pinned with the rest), stored in
  `api_tokens` (migration 0027). Tokens only authenticate `/api/mcp`, never the dashboard. Members create and
  revoke their own; administrators see and revoke everyone's. Revoking deletes the row, so the next call gets a
  401. An expired token stops working at once; the plugin deletes it the next time a token is created or used.
  See [decisions/mcp-auth.md](decisions/mcp-auth.md#api-tokens-better-auths-api-key-plugin).

### The MCP viewer

The dashboard resolves a `Viewer` from the session cookie (`lib/viewer.ts`). MCP requests have no cookie, so
`/api/mcp` resolves the same `Viewer` from the bearer credential instead:

1. Verify the credential, which gives a user id: a bearer credential starting `upk_` is an API token, checked
   by the API key plugin (`getMcpApiTokenViewer`); anything else is an OAuth access token (`requireMcpAuth`,
   then `getMcpViewer`). Both answer 401 when the credential is invalid, revoked or expired.
2. Load the user as `getViewer` does: role from `workspace_members`, `disabled_at` and
   `must_change_password` from `users`, on every call. Disabled users and users without a membership are refused
   (401). A user on a temporary password gets a tool error
   telling them to sign in to the dashboard and choose a password.
3. For OAuth, use the signed `limpet_org` claim and confirm consent for that client, account and organization.
   For API tokens, use the saved `workspace_id`. The credential's organization determines which membership and
   data the request can access. A suspended organization is refused, as is an unverified account in hosted mode.

Both paths read the membership with the same query (`findViewer`), so the two can't drift.

## Tools

All tools are read-only and scoped to the organization associated with the credential. Each tool
returns **structured content** (JSON matching a declared output schema) plus a short text rendering for clients
that ignore structured content. A client shows its model one of the two: Claude Code gives it the structured content,
not the text, and probably not the output schema's descriptions either. Every item carries a `dashboard_url`, inside
that workspace's organization (`/dashboard/<slug>/…`), so Claude can link the user to the page.

Hosts are addressed by id or hostname; an ambiguous hostname returns an error listing the candidates. Archived
hosts are left out of lists, but can still be asked for: by id, or by a hostname no active host has. Images
are addressed by id (or the 12-character short id), digest or reference (`nginx:1.27`, `repo@sha256:…`, or a bare
repository for any of its tags), plus `platform` when one id has several; an unknown or ambiguous image is an
error listing the candidates.

**Paging.** Lists take `limit` (default 15, maximum 100) and `cursor`, and return `next_cursor`, which is null on
the last page. A cursor is opaque: it holds a position and a hash of the tool name and its other arguments, so a
cursor used with another tool or other arguments, or a malformed one, is a tool error. The position is an offset for
most lists. `list_changes` pages by time plus a unique key, because many changes share one time, and its cursor also
holds the time window of the first page. If the data changes between pages, an item can be missed or repeated. The
[rate limit](#security-notes) is what stops a runaway client. The code is `apps/web/src/lib/mcp/paging.ts`; a query
behind a list needs an order that ends in a unique key.

**Notes.** Every result has `notes: string[]`: what to know to read this result correctly, such as "3 containers may
also match: their state isn't known, so they aren't in the list or in total." A tool returns them from
`notes(result)`, and `defineTool` puts the same lines in the structured content and under "Notes:" in the text. They
hold only what applies to the result, so they're often empty. They give counts and not names, because names from hosts
are untrusted text. What a field already says isn't repeated, and what is true of every result goes in the tool's
description. `notes.test.ts` renders made-up results of every tool and fails when the text has a caveat that is
neither a note nor a field.

**Coverage.** `apps/web/src/lib/mcp/coverage.ts` says for every database table whether tools return its data, and
if not, why. An integration test fails when a migration adds a table that isn't in that map. It works by table, so a
new column in a covered table isn't caught.

**Missing data.** A tool over facts the agents collect returns `data_status`, so "nothing found" never hides
"couldn't look". It has one entry per kind of data the answer depends on (`packages:host`, `containers:docker`, …):

- `current`: how many hosts have complete, up-to-date data (for `services:swarm`, Swarm clusters, where one manager
  that reports is enough).
- `not_applicable`: how many can't have this data, such as a host without systemd. Not a gap.
- `gaps`: the rest, at most 20, with `more_gaps` counting the others. Each has when it was last confirmed and a
  `reason`:

| `reason` | Meaning |
| --- | --- |
| `remote_host` | Only an agent installed on the host can read it |
| `not_enabled` | Collecting it isn't turned on, such as without the Docker socket |
| `unavailable` | The agent couldn't read it, or gave a reason limpet.sh doesn't know |
| `failed` | Collecting it failed in the latest snapshot |
| `not_reported` | No agent has reported it |
| `incomplete` | The list hit a size limit, so only part of it is known |
| `no_advisories` | limpet.sh has no vulnerability data for the host's OS release (`advisories:host`) |
| `stale` | Last confirmed longer ago than the dashboard's silent-agent rule allows: three push intervals, and at least two minutes. The last known data is still returned |

The text rendering states the gaps before the results. When several agents read a host, the best one decides, except
for facts that are only on snapshots (a pending reboot): the host's newest snapshot decides, since that is the one the
tools read. A Swarm worker whose service no manager has reported is a gap without a cluster id, even when other
clusters are known, unless the service can be newer than the last list of one of them or one never sent a full list.
A new tool uses the helper in `apps/web/src/lib/mcp/data-status.ts`, whose first comment says how.

The vulnerabilities of a host's own packages depend on two sources, `HOST_VULN_SOURCES`: the package list
(`packages:host`) and advisories for its OS release (`advisories:host`). Without either, no finding means nothing.

The same rule holds inside the results:

- A row per host (`list_hosts`) has its own `missing_data`, also for hosts past the 20 listed gaps. What nobody read is
  null, never 0 or false, and a host with nothing wrong but data missing is `unknown`, not `ok`.
  `get_workspace_summary` counts hosts by the same states (`host-state.ts`), so its `ok` can be lower than the
  dashboard's, which includes those hosts.
- `images_not_assessed` counts the images that containers use but whose vulnerabilities aren't known: not inspected,
  without a package list, not scored yet, or on a distro release without advisories. They have no findings to list.
  `get_image_vulnerabilities` returns `total: null` for one, not 0.
- `packages_not_matched` counts an image's packages that weren't compared with advisories yet, so the image can have
  more vulnerabilities than are listed.
- `list_listening_ports` counts ports per published state (`by_published`: yes, no or unknown) and the hosts with gaps
  (`hosts_with_gaps`). The subset with TCP or UDP listener gaps is `hosts_with_listener_gaps`. Unknown means that
  Docker data is missing there, or that the port can be Swarm's or Docker's own.
- A host whose newest installed kernel is newer than the running one and lacks a vulnerability only needs a reboot.
  `get_vulnerability` (`fixed_kernel_installed`) and `list_top_vulnerabilities` (`fix.reboot_only_hosts`) say so, and
  `get_host` (`kernel.newer_installed`) names the newest one either way, all through `lib/kernels.ts`. An older fixed
  kernel isn't named, because a reboot doesn't bring it. None is named when the running kernel isn't known or isn't an
  installed package.
- A kernel that the matcher hasn't been over has no `kernel_release`: it was just installed, its source package is
  inferred, or it's Proxmox's. Its release comes from the package name. When a reboot would bring such a kernel,
  `newer_kernel_not_assessed` and `fix.reboot_unknown_hosts` say that it isn't known whether a reboot is enough.
  This includes a release with an assessed image and modules still waiting for assessment.
- A package or image that isn't assessed has `vulnerable: null` or the status `not_assessed`. A package is judged by
  its own ecosystem and release; a vulnerability alone, by every package it could be in.
- Image tools look images up with `findImage` (`resolve-image.ts`). Its error says when the image is on a host but
  wasn't inspected there, and which hosts' images weren't read. When the reference is also a
  different, uninspected image on other hosts, the answer names them in `image_not_inspected_on`.

**Trends.** `get_vulnerability_trends` takes its numbers from `getVulnTrends`, the query behind the Overview's graphs. A
host that goes silent keeps its last known vulnerabilities there, so `getTrendCoverage` (`queries-trend-coverage.ts`)
adds, from the stored snapshots, which hosts were up to date at each point. `coverage_changes` lists when that set
changed. A host whose list hit the agent's size limit counts as partly read, and a 0 is null until a host was read in
full.

**Reports.** `list_reports` and `get_report` read the stored snapshot of a report, so they describe the moment it was
generated and have no `data_status`: a report lists its own coverage gaps, and `gaps_not_recorded` names the kinds
that the stored snapshot leaves out. A report with another `schema_version` is listed as unreadable, and reading it is
a tool error. The snapshot also doesn't tell a host that needed no reboot from one that didn't say, so
`reboot_required` is true or null, never false. Channels, recipients and deliveries are never returned. The cursor of
the latest report holds its id (`page.pin`), so a report generated between two pages doesn't mix them.

**Reference:** every tool, with example questions, arguments and result fields, is in
[apps/docs/content/docs/core/mcp-tools](../apps/docs/content/docs/core/mcp-tools/index.mdx), published at
[docs.limpet.sh/docs/core/mcp-tools](https://docs.limpet.sh/docs/core/mcp-tools). It is generated from the tool
definitions (`apps/web/src/lib/mcp/tools/`): after changing one, run `bun run mcp:docs` in `apps/web` and commit the
pages. A unit test fails when they are out of date. The tools are listed in `apps/web/src/lib/mcp/registry.ts`.

**Data only, no commands.** `get_host_remediation` returns packages and versions, never `apt-get …` or
`apk …` lines. Claude works out the command for the host it's on, which keeps distro quirks (held packages,
pinned repos, `needrestart`) out of limpet.sh.

**No prompts or resources** in the first release, only tools. MCP prompts would appear as slash commands
(`/mcp__limpet__triage`) and resources as `@`-mentionable records; both can be added later without changing
the tools.

## Activity log

Every call to `/api/mcp` that reaches a tool writes one row to `mcp_calls`:

| Column | |
| --- | --- |
| `id`, `workspace_id`, `created_at` | |
| `user_id` | Who the credential belongs to |
| `credential_kind` | `oauth` or `api_token` |
| `oauth_client_id` / `api_token_id` | Which grant or token (one of the two is set) |
| `client_name` | The client's name at call time (it can change or be deleted later) |
| `tool` | Tool name |
| `arguments` | The call's arguments (jsonb). Arguments are filters and identifiers, not secrets |
| `result_items` | Number of items returned |
| `duration_ms` | |
| `error` | Error message, or NULL |

- **Retention:** 90 days. The worker's hourly `alert_prune` job deletes older rows, next to the retention it
  already applies to events, notifications and reports.
- **Who sees what:** administrators see every call, members see their own, under **Settings → Integrations →
  Activity** (TanStack table, filter by user, client and tool).
- **Read tools log best effort:** if the insert fails, the call still returns and the server logs the failure.
  Write tools (later) will fail closed: no log row, no write.
- Failed authentication isn't logged here (there's no user to attribute it to); it goes to the server log.

## Settings → Integrations

A new settings section (`settingsSections`), visible to members and administrators, with four tabs:

- **Connect:** choose a client for commands or configuration with this instance's URL, create an API token
  inline or sign in through the browser with Claude Code.
- **Connected apps:** OAuth grants: client, user (admins), scopes, authorized, last used, Revoke. Revoking
  deletes the consent and its access and refresh tokens.
- **API tokens:** create (name, expiry), the one-time reveal, list (name, prefix, user for admins, created, last
  used, expires, an "Expiring soon" badge within 7 days), Revoke.
- **Activity:** the call log above.

## Security notes

- **No execution path.** No tool runs commands, and none will reach a host through the server's SSH keys for
  remote hosts. A prompt-injected client can read what its user can read, nothing more.
- **Advisory text is untrusted input.** Advisory summaries and package metadata come from upstream feeds and
  package authors. Tools return them as clearly labeled data fields, truncated to a few hundred characters,
  never as instructions or bare prose mixed into the tool's own text.
- **Rate limit:** per credential, in memory (the web app runs as one process), generous enough for an agent
  loop (on the order of 120 calls a minute). A limit hit returns a tool error, not a 500.
- **Origin checks:** `/api/mcp` validates the `Origin` header when present, as the MCP transport spec requires,
  to block DNS rebinding against a dashboard on a private network.
- **CSRF and cookies:** `/api/mcp` ignores session cookies entirely. Only bearer credentials authenticate there.

## Not in this release

Each is a later stack, not a forgotten item:

- **Write tools** (`mcp:write`, admin only): suppress or accept a finding, request an image rescan, ask an agent
  for a fresh snapshot. They need features that don't exist yet (suppression) and a fail-closed log.
- **A Claude Code plugin** with `patch-host` and `patch-image` skills that encode a safe procedure (simulate
  first, one host at a time, check for a pending reboot, verify through limpet.sh).
- **Prompts and resources.**
- **Layer attribution for image findings**: which layer installed each package, base image or added on top.
  Registry SBOM attestations carry a layer id per package, but the parser drops it and the image scanner
  flattens the layers; `get_image_vulnerabilities` goes by ecosystem until then.
- **Claude Desktop and claude.ai connectors** as supported clients.
