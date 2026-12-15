# Members and roles

Spec, 2026-09-30. Status: **built** (migration `0023_members`, Settings >
Members), since extended by the organizations work (migrations 0029 and 0030).
Where this doc and the code disagree, the code wins. The interface says
"organization"; the database and code still say `workspace`.

## Summary

An install has **one organization**. Everyone in it sees the same hosts,
agents, images, vulnerabilities, channels, alert rules and reports. A
**role** on each person's membership of the organization
(`workspace_members`) decides whether they can change anything. A
membership is separate from the **account** (`users`) they sign in with:
removing someone from the organization leaves their account.

- **Owner**: everything an administrator can do, plus managing owners.
- **Administrator**: full access, including managing members, but not
  owners.
- **Member**: read-only view of the whole product.

The first account created on a fresh install becomes the owner. After
that, public sign-up is closed and owners and administrators create
accounts. Below, "administrator" includes owners unless it says otherwise.

## Stories

1. *As the person installing upkeep.sh*, I open `/signup` on a fresh
   install, create the first account and land on the dashboard as its
   owner.
2. *As anyone else*, `/signup` tells me sign-up is closed and to ask an
   administrator; `/login` no longer offers a sign-up link. The server
   refuses a sign-up request even if I call Better Auth directly.
3. *As an administrator*, under **Settings > Members** I add a person with
   a username, an email, an optional name, a role and a temporary password
   (typed or generated). I pass the username and password on myself; there
   is no invite email yet. Someone who already has an account is an owner's
   to add (story 9).
4. *As a new member*, I sign in with the temporary password and must pick
   my own password before I can see anything (`/change-password`).
5. *As a member*, I see everything an administrator sees, but no add,
   edit, delete, test or send buttons. If I call a server action directly,
   it's refused.
6. *As an administrator*, I can promote a member to administrator, demote
   an administrator, reset someone's password (a new temporary one; they
   are signed out everywhere), disable or re-enable an account (disabled
   accounts are signed out and can't sign in), remove someone from the
   organization, which keeps their account, and delete an account.
7. *As an administrator*, I can't lock myself out: I can't change my own
   role, disable, remove or reset myself from the Members page, and the
   organization always keeps at least one enabled owner.
8. *As any user*, I can change my own password from the user menu.
9. *As an owner*, I can make someone else an owner and take that away
   again. I can add someone who already has an account by username or
   email, with a role and no new password, and I see the **accounts in no
   organization**, which I can add back or delete.

## Permission matrix

| Area | Action | Administrator | Member |
| --- | --- | :-: | :-: |
| All dashboard pages (overview, hosts, images, packages, vulnerabilities, swarm, agents, alerts, delivery log, reports, settings) | View | yes | yes |
| Hosts | Add (enrollment token, remote SSH host), rename, archive, merge, dismiss duplicate, delete, confirm host key, remove remote target | yes | no |
| Agents | Install (enrollment token), revoke, request rotation, detach host | yes | no |
| Notification channels | Create, edit, rotate secret, enable/disable, delete, **send test** | yes | no |
| Alert rules | Create, edit, enable/disable, delete | yes | no |
| Report schedules | Create, edit, enable/disable, delete, **send now** | yes | no |
| Members | View the list | yes | yes |
| Members | Add with a new account, change role, remove from the organization | yes (not on themselves; owners only by owners) | no |
| Members | Add someone who already has an account (**Add existing**), or add back someone removed | owners only | no |
| Accounts | Reset password, disable/enable, delete | yes, under the rules below | no |
| Accounts in no organization | View, add back, delete | owners only | no |
| Own account | Change own password | yes | yes |
| Agent ingest (`/v1/enroll`, `/v1/snapshots`, `/v1/agent/*`) | Authenticated by agent credentials, not users; unaffected | n/a | n/a |

"Send test" and "Send now" are writes: they create notifications and
deliveries and contact external endpoints, so they are admin-only.

An account can be in several organizations (the schema allows it, though
the app doesn't create a second one yet), and whoever resets its password
can sign in as that person in all of them. So resetting, disabling or
deleting an account needs an owner or administrator of **every**
organization it is in, and an owner of every one it owns. An account in no
organization needs an owner. Changing a role or removing someone only
concerns the one organization, so only the role there counts.

Removing someone deletes their membership, their connected apps (OAuth
consents and tokens), their API tokens and their pending invitations to the
organization. Their account stays, and only an owner can add it back.
Deleting an account, from the member's row or from "Accounts in no
organization", can't be undone.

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
  they have been in longest, else `/no-organization`, which says to ask an
  owner to add them back.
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
  that organization's workspace id, except an API token's or a connected
  app's: those belong to a person, not yet to an organization. There are no mutating route handlers
  under `app/dashboard/[org]` today; any new one must check for an administrator of its
  organization too. The one user-facing route handler outside Better
  Auth, `GET /api/search` (the command menu's search), only reads, so any
  member of the organization in its `org` parameter may call it: 401 when
  signed out, 403 while on a temporary password, 404 for any other
  organization, results scoped to the workspace. The Go API has no
  user-facing endpoints (only the agent protocol), so it needs no role
  checks.
- **Sign-up lockout**: `apps/web/src/lib/auth.ts` refuses user creation once any
  user exists, in two places: a Better Auth `hooks.before` on
  `/sign-up/email` and a `databaseHooks.user.create.before` (which covers
  any other path that creates a user). `createAccount`
  (`lib/organizations/accounts.ts`), behind "Add member", passes both by running Better Auth's sign-up inside
  `asAdminAccountCreation()` (an `AsyncLocalStorage` flag that only server
  code can set). `emailAndPassword.autoSignIn` is off so creating an
  account never signs the admin in as it; the bootstrap sign-up signs in
  explicitly.
- **First owner**: `databaseHooks.user.create.after` adds the new account to
  the install's workspace, as its owner if it has none yet. If two sign-ups
  race on a fresh install, both can be created, but only the first to lock
  the workspace becomes the owner; the other is a member. It doesn't matter
  which account is older. If adding it fails, the account is deleted; if the
  process dies in between, see
  [Recovering a first account without a membership](#recovering-a-first-account-without-a-membership).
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

## Recovering a first account without a membership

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

- Hidden buttons are UX only; `requireAdmin()` in each action is the
  control. Direct calls to every write action with a member's session were
  checked end to end (see the PR's test plan).
- Server actions return a refusal as `{ ok: false, error }`, which the
  dialogs show. The enrollment ones in `app/dashboard/[org]/actions.ts` return
  something else, so they throw (production masks the message as a digest)
  and the install panel shows its own message.
- A member can still call Better Auth's own user endpoints for their own
  account (`update-user` for name/image, `change-password`).
  `must_change_password` and `disabled_at` aren't Better Auth fields, so
  they can't be set that way, and the role isn't on the user. Changing the password through Better Auth
  directly (not `/change-password`) leaves `must_change_password` set, so
  the user is asked again; harmless.
- Temporary passwords are shown to the admin in clear text so they can be
  passed on; they are hashed like any other (bcrypt) and must be replaced
  at first sign-in.
- Sign-in is rate limited by Better Auth in production.
- Deleting an account deletes its sessions, password, API tokens and
  connected apps. Workspace data stays, as it does when someone is removed
  from the organization.

## Follow-ups

- Invite links / email invites instead of passing a temporary password on
  by hand (needs outbound email for accounts, the SMTP notifier exists).
- Audit log of member and role changes (who changed what).
- Finer roles if asked for (for example an "operator" who can manage hosts
  but not members or channels).
- Empty states for members still describe the admin's next step ("Add
  your first host") without the button; reword them for read-only users.
- Session list and "sign out everywhere" for admins per member.
