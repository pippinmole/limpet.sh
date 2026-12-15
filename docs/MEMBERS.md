# Members and roles

Spec, 2026-09-30. Status: **built** (migration `0023_members`, Settings >
Members), since extended by the organizations work (migrations 0029 and 0030).
Where this doc and the code disagree, the code wins. The interface says
"organization"; the database and code still say `workspace`.

## Organizations and accounts

An organization owns hosts, agents, images, vulnerabilities, channels, alert rules and reports.
Membership in `workspace_members` grants access to that data. A person has one account in `users` and can
have different roles in different organizations.

| Role | Access |
| --- | --- |
| Member | Read organization data and manage their own account, API tokens and connected apps |
| Administrator | Also manage hosts, agents, notifications, reports and non-owner memberships |
| Owner | Also manage owners, rename the organization, move its address and delete it |

An organization must keep at least one enabled owner. Removing a member cancels pending invitations for
that address and revokes their API tokens and connected apps for that organization. Their account and all
other memberships remain.

## Joining and leaving

- On self-hosted, the first account owns the seeded organization and public sign-up then closes. Owners
  and administrators can create an account with a temporary password, which the user must replace on
  first sign-in. An owner can also add an existing account by username or email.
- With account SMTP, an administrator can invite a new administrator or member. An owner can also invite
  another owner. An invitation expires after seven days. A new invitation replaces an earlier pending link
  for the same address in that organization. Resending extends the existing link, and cancellation ends it.
- Acceptance needs a signed-in account that has verified the invited address. A valid invitation can open
  sign-up for the invited person on a self-hosted install. They join through acceptance after verification.
- Hosted mode allows open email sign-up and requires verification before organization access. A new hosted
  account has no membership until it creates an organization or accepts an invitation. It can own up to
  three organizations.
- People can leave through `/account` while another enabled owner remains. An owner can delete an
  organization and its data. A self-hosted install must keep at least one organization.

## Account management

Use `/account` to edit your profile, change your email or password, view memberships or delete your account.
Changing email or deleting the account requires the current password. With SMTP, changing email needs
confirmation at the new address. The old address receives a notice after the change. Without SMTP, the change
is immediate and clears verification.

Self-service password resets require SMTP and revoke every session. People who are the only enabled owner of
an organization need to transfer ownership or delete that organization before deleting their account.
Deleting an account removes its sessions, credentials, memberships, API tokens and connected apps. Agents and
other organization data stay.

Account administration by other people is available on self-hosted installs. Resetting, disabling or deleting
an account requires administrator rights in every organization the target belongs to and ownership in each
one the target owns. Accounts in no organization require an owner. Hosted organizations use invitations and
membership management.

## Addresses

An organization's pages live under `/dashboard/<slug>`: `/dashboard/acme/hosts`,
files in `apps/web/src/app/dashboard/[org]/`. Keeping them under `/dashboard`
means no slug can shadow a top-level route such as `/login`; the reserved slug
list stays as a second line of defense.

- **Links**: server code builds them with `orgPath(viewer.slug, "/hosts")`,
  client components with `<OrgLink href="/hosts">` or `useOrgPath()`.
- **Where a person starts** (`landingPath` in `lib/viewer.ts`), after signing
  in and from `/`: the organization they opened last
  (`users.last_workspace_id`, written by the organization layout), else the one
  they have been in longest. With no memberships, eligible users go to `/new` and others
  go to `/no-organization`.
- **`/dashboard` on its own** redirects to where the person starts. Addresses
  from before organizations (`/dashboard/hosts`) no longer redirect: `hosts`
  now names an organization.

## Enforcement

- **Pages**: every page, data-loading layout and route handler under
  `app/dashboard/[org]` calls `requireViewer(slug)` (or `requireHost`, or `getViewer`
  for a route handler) itself, `generateMetadata` included. Nothing in front of
  them checks: there is no `proxy.ts`, and a layout isn't rendered again on
  navigation between its pages. `src/org-pages.test.ts` fails for one that
  doesn't. Signed out goes to `/login`. An organization the person isn't in
  and one that doesn't exist give the same 404.
- **Server side** (the actual control): every server action under `app/dashboard/[org]`
  takes the organization's address as its first argument, `org`, and passes
  it to `requireAdmin(org)` (`apps/web/src/lib/viewer.ts`) before touching
  the database. The Integrations actions, which members use too, call
  `requireActionViewer(org)` and check whose app or token it is.
  `requireOwner(org)` is for what only an owner may do.
  `src/server-actions.test.ts` fails for an action that doesn't take `org`.
  The role is read from the `workspace_members` row on every call, not from
  the session, so a role change, a removal or a disable applies immediately.
  An organization the person isn't in and one that doesn't exist are refused
  with the same message. An id in a request is only looked up together with
  that organization's workspace id. API tokens and connected apps are also scoped to their organization.
  There are no mutating route handlers
  under `app/dashboard/[org]` today; any new one must check for an administrator of its
  organization too. The one user-facing route handler outside Better
  Auth, `GET /api/search` (the command menu's search), only reads, so any
  member of the organization in its `org` parameter may call it: 401 when
  signed out, 403 while on a temporary password, 404 for any other
  organization, results scoped to the workspace. The Go API has no
  user-facing endpoints (only the agent protocol), so it needs no role
  checks.
- **Sign-up**. Better Auth's `hooks.before` and `databaseHooks.user.create.before` enforce the sign-up path.
  Self-hosted bootstrap creates the first membership, and administrator-created or invited accounts have their
  own server-side paths. Hosted open sign-ups have no initial membership.
- **Organization endpoints**: Better Auth's organization plugin reads and
  writes the same tables, but all of its HTTP endpoints are off
  (`disabledPaths` in `lib/auth.ts`).
- **Disabled accounts**: `users.disabled_at`; a
  `databaseHooks.session.create.before` refuses sign-in, sessions are
  deleted when the account is disabled, and `getAccount()` treats a
  disabled user as signed out.
- **Temporary passwords**: `users.must_change_password`, set on admin
  create and reset. `requireViewer()` redirects to
  `/change-password`, and `requireActionViewer()`, `requireAdmin()` and
  `requireOwner()` refuse actions until the user has chosen a password.
- **Guard rails** (`apps/web/src/lib/organizations/`: `membership.ts` for
  who is in the organization, `accounts.ts` for the accounts): the actions
  in `settings/members/actions.ts` only check who is signed in and what the
  form sent. Each change is one transaction that locks the users, then the
  workspaces, then the memberships (always in that order, by id) and reads
  the roles after that, so a change made meanwhile counts and two people
  acting on each other at once are serialized. The actor must still be an
  enabled owner or administrator, the target must be another member of the
  actor's workspace (or, for owners, an account in none), and only an owner
  may change an owner or make someone one. Adding an existing account that
  is in no organization needs an owner; the server would let an
  administrator add one that is in another organization, but the page shows
  **Add existing** only to owners. After a change to an owner,
  `assertEnabledOwnerRemains` checks every organization they own and undoes
  the change if one is left without an enabled owner.
- **UX layer**: the organization layout provides the slug and role to client
  components (`components/viewer-context.tsx`); write controls are wrapped
  in `adminOnly()` and don't render for members.

## Recovering a first self-hosted account without a membership

The first account and its membership are two transactions. If the process
dies between them (or the clean-up after a failed one fails too), the
account exists but has no organization: sign-up is closed, and signing in
ends at `/no-organization`. Run this in the install's database, with that account's
email:

```sql
INSERT INTO workspace_members (workspace_id, user_id, role)
SELECT w.id, u.id, 'owner'
  FROM users u, (SELECT id FROM workspaces ORDER BY created_at, id LIMIT 1) w
 WHERE lower(u.email) = lower('you@example.com')
   AND NOT EXISTS (SELECT 1 FROM workspace_members WHERE role = 'owner');
```

It should answer `INSERT 0 1`. The account is then the owner and signs in with
the password it was created with. `INSERT 0 0` means the email is wrong or
somebody already is an owner, who can add the account back instead.

## Tenancy migration (0023)

Migration 0029 has since moved the role from `users.role` to
`workspace_members` and made every administrator an owner.

Before 0023 every user-facing row was owned by one user (`user_id`), so
each user saw only their own data. 0023:

1. Creates `workspaces` with one row.
2. Adds `users.role` (`admin` | `member`, default `member`),
   `users.must_change_password` and `users.disabled_at`, and makes the
   oldest existing user an admin.
3. Adds `enrollment_tokens.created_by` and `agents.enrolled_by` (both
   `REFERENCES users ON DELETE SET NULL`), backfilled from the old owner.
4. Renames every `user_id` tenant column to `workspace_id` (and
   `image_sbom_state.owner_user_id` to `owner_workspace_id`), points every
   row at the workspace, re-creates the foreign keys (to `workspaces`, and
   the composite tenant keys such as `alert_rule_channels (channel_id,
   workspace_id)`), renames the matching constraints and indexes, and
   rewrites the `mgmt_*` and `image_sbom_effective` / `image_scores`
   functions (`p_user` becomes `p_workspace`). This part is generic: it
   converts every public table with a `user_id` column except Better
   Auth's `sessions` and `accounts`.
5. Deletes rows that would collide once tenants merge, keeping the oldest:
   `host_identities` (same machine id under two users),
   `swarm_clusters` (same cluster id, cascading its services) and agent-sent
   `image_sbom_state` rows. The next agent push re-creates what's needed.
   Nothing is deployed yet, so this loss is acceptable.

The down migration reverses the schema exactly (verified by diffing
`pg_dump --schema-only` before and after up+down) and gives every row to
the oldest admin, since per-user ownership isn't recorded after 0023.

**Why `workspace_id` rather than dropping the scoping**: every query keeps
its shape and parameters (only the value passed changes from the user's
id to the workspace's), the composite tenant foreign keys keep protecting
cross-links, the Go integration tests keep their per-test tenants (each
test creates its own workspace), and a second workspace stays possible
later without another schema rewrite. Since 0029 a user's workspace comes
from their membership of the organization in the address. Only `/api/mcp`
still uses the oldest one (`viewerForOnlyMembership()`), because a token or
an OAuth grant doesn't name an organization yet.

**Enrollment tokens** belong to the workspace; `created_by` records the
admin who issued one, and the agent enrolled with it inherits the
workspace and records `enrolled_by`. Removing that admin keeps the token
and the agent.

## Security notes

- Settings pages hide controls that the person cannot use. Every write checks the relevant account and membership.
- The account pages own recovery, verification, profile edits and deletion. Direct Better Auth endpoints for
  those operations are disabled.
- Temporary passwords are hashed with bcrypt and must be changed at first sign-in.
- Postgres-backed limits apply to sign-in attempts, sign-up, recovery, verification and invitation delivery.
- The tenancy integration suite inventories pages, actions, route handlers and MCP tools to catch cross-organization
  access. It runs in hosted and self-hosted mode.
