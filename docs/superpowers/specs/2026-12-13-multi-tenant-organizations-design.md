# Organizations and the hosted upkeep.sh

Status: approved 2026-12-13. Nothing here is built yet. Plan: `docs/superpowers/plans/2026-12-13-multi-tenant-organizations.md`.

Each decision is marked **[Decided]** (the owner's decision) or **[Proposed]** (the author's call, open to
correction). Unmarked text describes how things work today or what follows from a decision.

## Why

Using upkeep.sh today means deploying the dashboard, API, worker and Postgres yourself. Most people only want to
install an agent and see their servers. They should be able to sign up on a central upkeep.sh, install agents that
talk to it, and be done, the way Tailscale clients talk to one admin console that holds many separate tailnets.
Self-hosting stays fully supported.

## Goals

- **[Decided]** Strangers can sign up from the website, verify their email and reset their password unaided.
- **[Decided]** Data belongs to an organization. One person can be in several and switch between them.
- **[Decided]** Self-hosted installs have organizations too.
- **[Decided]** Hosted and self-hosted are one codebase and the same images.
- **[Decided]** The hosted version is free and capped: 5 servers per organization, 3 organizations per person.
- **[Decided]** The work ships as a stack of separate pull requests.

## Non-goals

- Billing, plans or any upgrade path. **[Decided]**
- Joining by approving an agent in the browser: issue #66. **[Decided]**
- Reusable join keys. Enrollment tokens stay single use. **[Decided]**
- Making image scanning cheaper. It is worth doing, but does not block this. **[Decided]**
- Social login, SSO, two-factor sign-in, teams inside an organization, custom roles, moving a server between
  organizations: issue #68. **[Decided]**
- Database row-level security. Tenants are kept apart in application logic only. **[Decided]**

## What would make this a failure

- One organization sees or changes another's data. This is the worst outcome; everything else yields to it.
- An organization admin takes over an account that also belongs to someone else's organization.
- Upgrading an existing install loses data or locks people out.
- A self-hosted install needs email or a hosted service to keep working.

## Constraints

- Better Auth is pinned to exactly 1.7.7, with every `@better-auth/*` package in lockstep. `nextCookies` stays the
  last plugin.
- The schema lives in `server/migrations`. The latest is 0028. Better Auth models map onto snake_case tables with
  uuid ids.
- Next.js reads Postgres directly (about 150 query sites). Top-level tenant tables have a `workspace_id`. Several
  others (`snapshots`, `host_software`, `host_images`, `findings`, `agent_hosts`) are scoped only through their host
  or agent, and API tokens and OAuth tables only through their user.
- **[Decided]** Agents may be upgraded alongside the server, so old agent versions don't need to keep working. A PR
  that needs a newer agent says so.
- Every PR passes the local checks in `CLAUDE.md` and GitHub Actions.

## Approaches

How the dashboard knows which organization you are looking at:

| Approach | For | Against |
| --- | --- | --- |
| Remembered in the session | Small change; Better Auth does it by default | Two tabs share one organization, so switching in one silently changes the other, and a write can land in the wrong one. Links don't say which organization they mean. |
| **In the address** (`/acme/hosts`) | Tabs are independent, links in alerts and chat open the right organization, every request says what it is for | About 180 links in 85 files and every server action change |
| Both: short addresses, plus an organization hint on shared links | Fewer link changes | Keeps the two-tab problem and adds a second way to be wrong |

**[Decided]** The organization sits in the address.

For the data model, the alternative to building on `workspaces` was a separate database or schema per customer.
That would multiply migrations, the worker and the shared vulnerability data. **[Proposed]** Keep one database
where `workspaces` rows are the organizations.

## Design

### Organizations and membership

**[Proposed]** Use Better Auth's organization plugin, mapped onto our tables:

- `workspaces` is the plugin's `organization`. The table and `workspace_id` columns keep their names, which avoids
  rewriting every query. The interface and docs say "organization".
- `workspaces` gains `slug` (unique), `host_limit` (integer, null means unlimited) and the plugin's other columns.
- New `workspace_members` (user, workspace, role; unique per pair) and `workspace_invitations` tables.
- `users.role` goes away. Role is read from the membership, on every request, so removal takes effect at once.

Roles, per organization:

| Role | Can |
| --- | --- |
| Owner | Everything an admin can, plus rename, change the address, delete the organization, and manage owners |
| Admin | Everything today's admin can, within this organization. Cannot change or remove an owner. |
| Member | Read only, as today |

An organization always keeps at least one owner whose account is enabled. Ownership passes by making someone else
an owner and then stepping down. Anyone can leave, except the last owner.

The plugin also exposes its own HTTP endpoints under `/api/auth/organization/*`. They must obey the same rules as
our pages, or be turned off. A rule enforced only in our server actions is not enforced.

### Upgrading an existing install

**[Proposed]** Across the stack's migrations (each PR brings its own part), upgrading:

1. Gives the existing workspace a slug made from its name. If that is empty, reserved or `default-workspace`
   (the seeded name), it uses `default`.
2. Makes every existing admin an **owner**, so nobody loses a power they have today, and every existing member a
   **member**. Disabled accounts keep their role and stay disabled.
3. Leaves `host_limit` null, so existing installs are never capped, including the install that becomes the hosted
   one.
4. Ties existing MCP connections and API tokens to that workspace, so they keep working.

Agents are untouched: an agent already belongs to a workspace and never sends an organization.

### Addresses

| Address | What |
| --- | --- |
| `/acme` | Overview for the organization `acme` |
| `/acme/hosts`, `/acme/settings/members`, ... | Every page now under `/dashboard`, same paths |
| `/new` | Create an organization |
| `/account` | Your own name, email, password, organizations, and account deletion |
| `/invite/<id>` | Accept an invitation |
| `/dashboard`, `/dashboard/...` | Redirects to the same page in your last-used organization, keeping the query |

**[Proposed]** details:

- Slugs are 3–40 characters: lowercase letters, digits and single hyphens, starting and ending with a letter or
  digit. They are suggested from the name and editable at creation.
- Reserved slugs are refused: every top-level route that exists, plus names we may want (`admin`, `api`, `app`,
  `billing`, `blog`, `docs`, `help`, `pricing`, `security`, `status`, `support`, `www`, and similar). A test lists
  the top-level route folders and fails if one is missing from the reserved list.
- An owner can change the slug. Old addresses stop working and the form says so. Nothing redirects, because a freed
  slug can be taken by someone else. Agents and tokens are unaffected, as they use ids.
- An organization you aren't in and one that doesn't exist give the identical "not found" page.
- The last-used organization is remembered only to choose where `/`, `/dashboard` and sign-in land. It never decides
  what you may access. Someone in no organization lands on `/new`, or, where they can't create one, on a page saying
  they need an invitation.

Links built in Go for alerts and reports (`alerting.go`, `reportruns.go`, `notify/render`) include the slug, read
when the message is sent.

### Keeping tenants apart

`apps/web/src/lib/viewer.ts` is the one gate. `getWorkspaceId()`, which picks the oldest workspace and caches it for
the whole process, is deleted.

- Pages, layouts and route handlers pass the slug from the address to the gate. It returns a viewer only if the
  signed-in, enabled user has a membership there.
- Server actions take the slug as an explicit argument and go through the same gate. They never use the last-used
  organization or the `Referer` header. Every action checks for itself; a layout's check does not cover it.
- Ids in the request are always looked up together with the viewer's workspace id, through the host or agent for
  tables without their own.
- Cached data and `revalidatePath` calls are keyed by organization.
- Image package lists (SBOMs) need a stricter rule. Today the worker gathers an image's registry addresses from
  every workspace's hosts, accepts an unsigned package list from any of them, and shares the result with everyone.
  A stranger could republish a public image with a false list and make it look clean to other organizations.
  **[Proposed]** Share only lists the server made itself by scanning the verified image, and published lists from a
  short list of trusted repositories (Docker Official Images to start). Any other published list is private to the
  organizations that reported that repository. Existing shared rows that break the rule are fetched again.

**[Proposed]** Proof, required before public sign-up can be turned on: a test suite with two organizations holding
look-alike data, and one user in each. It exercises every page, server action, route handler, MCP tool, `mgmt_*`
function and organization endpoint as the wrong user, and expects "not found" or a refusal and no change. It finds
pages, actions and tools by listing them from the source, so a new one without a case fails the suite.

**[Decided]** Separation is enforced in application logic only, with no Postgres row-level security behind it. A missed
check is therefore a leak, which is why the suite above must pass before public sign-up opens.

### Switcher and organization settings

**[Decided]** The switcher is part of this work. **[Proposed]** It replaces the static "upkeep.sh / Estate security"
block at the top of the sidebar:

```text
┌──────────────────────────┐
│ A  Acme               ⇅  │
├──────────────────────────┤
│ A  Acme        Owner  ✓  │
│ C  Client Co   Member    │
├──────────────────────────┤
│ +  New organization      │
└──────────────────────────┘
```

- Switching opens the same section in the other organization (`/acme/hosts` to `/client-co/hosts`), or its overview
  from a detail page, whose id would mean nothing there.
- With one organization and no right to create another, the name is shown without a menu.
- Settings gains a General page for name, address and deletion. Deleting needs an owner to type the organization's
  name. It removes everything the organization holds at once and can't be undone. Its agents are refused afterwards.
- Rename, change address and leave work on every install. Only creating further organizations is behind a setting.
  On self-hosted, the last organization can't be deleted, so an install can't strand itself.

### Members and accounts

Today an admin can reset passwords, disable and delete any account. With accounts shared between organizations that
would be account takeover, so membership and accounts separate:

| Action | Hosted | Self-hosted |
| --- | --- | --- |
| Invite by email | Yes | When email is set up |
| Change role, remove from the organization | Yes | Yes |
| Create an account with a temporary password | No | Yes |
| Reset a password, disable, enable or delete an account | No | Only if the person is in no organization the actor doesn't also run, and is not an owner unless the actor is one |

"Run" means being an owner or admin. On self-hosted, accounts left in no organization are listed on the members page
for owners, who can add them back or delete them. Removing someone from an organization deletes the membership only. Their
account remains, and they can be added again. On a self-hosted install, adding a person whose account already exists
adds them by username or email, with no new password.

Removal also ends that person's MCP connections and API tokens for that organization, and any pending invitations
for them.

**[Proposed]** Invitations last 7 days, can be cancelled or re-sent, and only work for an account with the invited
address, verified. An admin may invite admins and members; only an owner may invite an owner. With no account, the
link leads to sign-up and then back to the invitation. A valid invitation lets someone create an account even where
sign-up is closed. Invited people skip creating an organization.

People can delete their own account from `/account`, after passing on or deleting any organization they solely own.
On self-hosted that means the last owner can't delete theirs.

### Hosted and self-hosted

**[Proposed]** One setting, `SW_HOSTED`, off by default:

| | Self-hosted (default) | Hosted (`SW_HOSTED=true`) |
| --- | --- | --- |
| Sign-up | First account only, then closed, as today | Open to anyone |
| Email service | Optional | Required; the web app refuses to start without it |
| Email verification | Not required, except to accept an invitation | Required before anything else |
| Sign-in | Username, as today, or email | Email |
| Creating organizations | Off; `SW_MULTIPLE_ORGANIZATIONS=true` lets owners create more | Anyone verified, up to 3 owned |
| Servers | Unlimited | 5 per new organization |
| Landing page | As today | Hosted copy with a sign-up button |

On a fresh self-hosted install, the first account becomes owner of the seeded workspace. On hosted, sign-up never
attaches anyone to the seeded workspace; everyone creates their own or accepts an invitation.

The web app and the worker both read `SW_HOSTED`.

Turning it on for an install that already has accounts asks those people to verify their email at next sign-in.
Nobody is marked verified automatically, because an admin may have typed the address.

Hosted sign-up: email and password, verify by email, name your organization, then the existing "add a server" screen.

### Limits

**Organizations.** **[Decided]** 3 per person. **[Proposed]** This counts organizations you *own*; being invited to
others is unlimited. Becoming an owner of a fourth is refused as well as creating one. The plugin's numeric
`organizationLimit` counts all memberships, so the function form is needed. The count and the insert must not race.

**Servers.** **[Decided]** 5. **[Proposed]** This is per organization and works like this:

- It counts servers that are not archived, including ones collected over SSH. It doesn't count agents.
- Where there is a limit, snapshots for archived servers are refused. Otherwise someone could archive five servers,
  add five more, and keep all ten collecting. Without a limit, archived servers keep recording as they do today.
- `workspaces.host_limit` holds it, set to 5 when an organization is created on hosted. An operator can raise it in
  the database. The check reads only this column, not hosted mode.
- It is checked in the database, with the workspace row locked, wherever a server can appear: an agent's first push,
  re-attaching to an archived server, adding a remote target, and unarchiving. Two servers arriving together cannot
  both take the last slot.
- At the limit, "Add server" explains the cap instead of creating a token.
- If an agent enrolls anyway, its push is refused with 403 and a plain message. Agents already log the server's
  message and try again at the next interval, so they need no change, and the server appears on its own once a slot
  frees up. The refusal is recorded outside the rolled-back transaction, so the dashboard can say which machine was
  turned away.
- The servers already there are never affected.

### MCP

**[Proposed]** Each connection or token belongs to one organization.

- Connecting an app asks which organization, using the OAuth provider's selection step (`postLogin`), because the
  consent page is skipped once consent exists. The choice is stored as the consent's reference and carried by the
  tokens it issues.
- One app can be connected to several organizations, each a separate consent.
- API tokens are created inside an organization's settings and gain a `workspace_id`.
- Every call checks that the person is still a member. Links in tool results include the slug.

### Email

**[Decided]** The templates live in a package. **[Proposed]** `packages/emails` (`@upkeep/emails`) holds the shared
layout and the verification, password reset and invitation templates, each with a plain-text version. It also covers
two security notices: password changed, and email address changed. The report email stays in `apps/web` for now.

Account emails are sent by the web app through one install-wide SMTP server set in the environment: host, port,
security, username, password and from address. This is separate from the per-channel SMTP used for alerts, so
`docs/decisions/email-notifier-smtp.md` needs a note. Both compose files and `deploy/.env.example` gain the settings.

With email set up, self-hosted installs get password reset and invitations too. Reset responses never reveal whether
an address has an account. A reset signs out every session.

### Before strangers are let in

**[Proposed]** These are needed for a public instance and useful everywhere:

- Rate limits on sign-up, sign-in, verification, reset and invitations, by IP and by address. They are stored in
  Postgres, so they hold across restarts and several web processes. They need the client's real IP from a trusted
  proxy.
- A cap on pending invitations per organization, so the service can't be used to send spam.
- A size limit on enrollment and snapshot uploads, which have none today. **[Decided]** There is a cap. How an
  oversized snapshot is handled is proposed in issue #67: the agent leaves out its least important sections, and the
  server refuses what is still too big, keeps the last good data, and shows the refusal on the dashboard.
- A minimum interval between pushes for each agent and server pair. Not per agent, because one agent sends a
  separate push for every server it collects over SSH.
- A documented way for the operator to suspend an organization or account: its people can't sign in to it and its
  agents are refused.
- Channel secrets (SMTP passwords, webhook and Slack URLs) are stored unencrypted in Postgres today. That is
  defensible on your own machine, not for other people's. They are encrypted with a key from the environment that web
  and worker share. Self-hosted installs without the key keep working as now.
- One organization's work must not starve the rest: image scans take turns between organizations.
- `SW_NOTIFY_ALLOW_PRIVATE_NETWORKS` is refused when hosted.
- On hosted only, accounts created by open sign-up and never verified are deleted after 7 days. Accounts from before
  hosted mode was turned on are never deleted this way.

Not code, but needed before launch: terms of service, a privacy policy, a contact address for abuse, tested backups,
and an SMTP provider with the sending domain set up.

### Words that stop being true

The pricing section promises "Your host data stays on infrastructure you control". The landing page and its title say
"self-hosted". **[Proposed]** Offer both side by side: hosted (free, 5 servers per organization) and self-hosted
(free, unlimited), with that promise on the self-hosted side only.

The agent install script keeps requiring `UPKEEP_SERVER`. The dashboard's copy-paste command already fills it in, and
a default would risk sending a self-hoster's data to us by mistake.

Update `docs/MEMBERS.md`, `docs/MCP.md`, `docs/ARCHITECTURE.md`, the affected pages in `apps/docs`, and the decision
records `single-user-tenancy.md`, `auth-self-hosted.md` and `email-notifier-smtp.md`.

## Order of work

A `gh stack`, merged bottom-up. Self-hosted installs keep working after every PR, and public sign-up can't be turned
on until PR 8.

1. **Organizations and memberships.** Migration, plugin, roles from membership, member actions split from account
   actions. Still one organization, still `/dashboard`.
2. **Organization in the address.** Routes, links, the gate, server actions, Go links, redirects, reserved slugs, and
   the two-organization test suite. Later PRs extend the suite. Until PR 3, MCP uses the person's only membership.
3. **MCP per organization.** Consents, tokens and the MCP part of the test suite. Must land before
   anyone can have a second organization.
4. **Switcher and organization settings.** Rename, leave and delete everywhere; creating more is
   behind `SW_MULTIPLE_ORGANIZATIONS`.
5. **Account emails.** `packages/emails`, SMTP settings, verification, password reset, `/account`.
6. **Invitations.**
7. **Limits on servers and uploads.** Issue #67, then the `host_limit` column, the checks and the
   dashboard messages. The server limit is null everywhere, so it caps nobody yet.
8. **Hosted mode.** `SW_HOSTED`, open sign-up, the organization limit, and everything under "Before strangers are let
   in". It may split in two, with the protections first.
9. **Website and docs.**

## Left to the builder

- Component structure, query shapes, names of helpers, and how links get the slug (a helper is expected, not 180
  hand-edited strings).
- Exact rate limits, upload limits, push interval and pending-invitation cap, based on measurements.
- Encryption scheme and key rotation for channel secrets.
- Which plugin endpoints to keep and which to turn off.
- Email design, within the existing brand.
- Exact wording, following the existing tone.
