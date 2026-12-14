# Organizations and Hosted upkeep.sh Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let strangers use a central, free upkeep.sh with their own organizations, while self-hosted installs keep
working and gain organizations too.

**Architecture:** `workspaces` rows become organizations with a slug, and a `workspace_members` table holds each
person's role. The slug is the first part of every dashboard address, and one gate (`apps/web/src/lib/viewer.ts`)
turns slug plus session into a viewer or "not found". Hosted behavior is one setting, `SW_HOSTED`, on the same images.

**Tech Stack:** Next.js 16.3.6, React 19, Better Auth 1.7.7 (organization, mcp, api-key plugins), Bun, Go, Postgres
18, River, `react-email`, `nodemailer` (new).

**Spec:** `docs/superpowers/specs/2026-12-13-multi-tenant-organizations-design.md`. Read it before any task.

## Global Constraints

- Better Auth is pinned to exactly 1.7.7, with every `@better-auth/*` package in lockstep. `nextCookies` stays the
  last plugin.
- One codebase and the same images for hosted and self-hosted. Self-hosted installs keep working after every PR,
  without email or any hosted service.
- Tables and columns keep the name `workspace`. The interface and docs say "organization".
- Tenant separation is application logic only. No Postgres row-level security.
- Every write checks the viewer itself. Ids from a request are always looked up together with the viewer's workspace
  id.
- An organization always keeps at least one owner whose account is enabled.
- Limits: 5 servers per organization, 3 owned organizations per person, invitations last 7 days. `host_limit` null
  means unlimited.
- Slugs: 3–40 characters, lowercase letters, digits and single hyphens, starting and ending with a letter or digit.
- Migrations start at 0029, and each has a working `.down.sql`.
- No backward compatibility for old agents. A PR that needs a newer agent says so in its description.
- Tables in the interface use the existing TanStack table components.
- US English. Conventional Commits with scope `server`, `agent`, `web` or `docs`. Never `--no-verify`. A `//nolint`
  names its linter and gives a reason.

## Review Focus

1. **Connecting two apps in two tabs, choosing a different organization in each.** Each consent must be for the
   organization its own page showed, or be refused. Task 12.
2. **Being demoted or removed with a page still open.** The next click is refused or "not found", never carried out.
   Task 7.
3. **Restarting an agent moments after it pushed.** It must push again soon after, not go silent until the next
   interval. Task 27.
4. **Opening an invitation while signed in to a different account.** Say it was sent to another address, offer to sign
   out, and change nothing. Task 21.
5. **Signing up on hosted with an address that already has an account.** The page looks the same as for a new address.
   The owner of the address gets an email, not a second account. Task 29.

## How to work through this

- One branch per PR, stacked: `gh stack init`, then `gh stack add <branch>`. Test the top of the stack and merge
  bottom-up. The design commits already on `pippinmole/hosted-central-instance` go in PR 1.
- In each worktree: `mise trust && mise install && bun install`. Keep `export MISE_ACTIVATE_AGGRESSIVE=1` in the shell
  so hooks use the pinned tools. `mise.lock` changes are not part of this work.
- Integration tests need `SW_TEST_DATABASE_URL` pointing at a throwaway, fully migrated database. The Docker VM disk
  is small, so reuse one database.
- Short names for commands used below, run from the repo root:
  - **web test** `<path>`: `cd apps/web && bun test <path>`
  - **web integration** `<name>`: `cd apps/web && bun test ./test/integration/<name>.integration.ts`
  - **go test** `<pkg> <regex>`: `cd server && go test -count=1 ./<pkg> -run '<regex>' -v`
- Before every PR: all checks in `CLAUDE.md`, then `bun run --cwd apps/web test:integration`.
- "Expected: FAIL" means for the stated reason. A test that fails to compile for another reason has not been run.

## New files at a glance

| Path | Responsibility |
| --- | --- |
| `apps/web/src/lib/organizations/slug.ts` | Slug rules, suggestion, reserved list |
| `apps/web/src/lib/organizations/path.ts` | `orgPath`, the only way to build a dashboard address |
| `apps/web/src/lib/organizations/membership.ts` | Role changes, removal, leaving, the last-owner rule |
| `apps/web/src/lib/organizations/accounts.ts` | Self-hosted account actions, and who may take them |
| `apps/web/src/lib/organizations/manage.ts` | Create, rename, change address, delete |
| `apps/web/src/lib/organizations/invitations.ts` | Invite, cancel, re-send, accept |
| `apps/web/src/lib/settings.ts` | Reads `SW_HOSTED`, `SW_MULTIPLE_ORGANIZATIONS` and what follows from them |
| `apps/web/src/lib/email.ts` | Install-wide SMTP sending |
| `apps/web/src/lib/throttle.ts` | Postgres-backed attempt limits |
| `apps/web/src/lib/sealed.ts`, `server/internal/sealed/` | Channel secret encryption, same format in both |
| `apps/web/test/integration/` | Web tests against real Postgres, including the two-organization suite |
| `packages/emails/` | `@upkeep/emails` templates |

**Decision on the plugin.** Better Auth's organization plugin owns the schema mapping and creates invitations. Its
check-then-write steps are separate statements, so the last-owner rule and the three-organization limit could race.
Writes that touch those rules are therefore our own transactions in `lib/organizations/`, and every
`/api/auth/organization/*` HTTP path is turned off.

---

## PR 1: Organizations and memberships

Branch `organizations-memberships`. Still one organization, still `/dashboard`.

### Task 1: Web tests against real Postgres

The web tests use a fake pool today. Locking and tenant separation can't be proven that way.

**Files:**

- Create: `apps/web/test/integration/harness.ts`, `apps/web/test/integration/harness.integration.ts`
- Modify: `apps/web/package.json`, `.github/workflows/ci.yml` (web job)

**Interfaces:**

- Produces, from `harness.ts`:
  - `testPool: Pool`. Importing the module throws `SW_TEST_DATABASE_URL is required` when it is unset, so tests never
    skip silently. It also sets `DATABASE_URL` to the same value before any app module loads.
  - `createUser(opts?: { email?: string; username?: string; password?: string }): Promise<{ id: string; email: string;
    username: string; password: string }>`, through Better Auth, so the password works.
  - `createWorkspace(name?: string): Promise<{ id: string }>`
  - `signIn(user): Promise<string>`, a real session's `Cookie` header.
  - `actAs(cookie: string | null): void`, what the mocked `next/headers` returns to code called in-process.
  - `cleanup(): Promise<void>`, deletes only rows this process created.

- [x] **Step 1: Write the failing test** in `harness.integration.ts`:

```ts
test("a real session resolves to its user", async () => {
  const user = await createUser();
  actAs(await signIn(user));
  expect((await auth())?.user?.id).toBe(user.id);
  actAs(null);
  expect(await auth()).toBeNull();
});
```

- [x] **Step 2: Run** web integration `harness`. Expected: FAIL, `harness.ts` not found.
- [x] **Step 3: Implement** `harness.ts`, and the script `test:integration`, which runs each
  `test/integration/*.integration.ts` in its own `bun test` process (module mocks leak between files) and stops at the
  first failure. The suffix keeps them out of plain `bun test`.
- [x] **Step 4: Run** again, expect PASS. Run `bun test`, expect the same test count as before.
- [x] **Step 5: Add to CI.** Give the web job the server job's Postgres service, migration step and
  `SW_TEST_DATABASE_URL`, then run `test:integration` after the build. `DATABASE_URL` stays the build stub for the
  build step.
- [x] **Step 6: Commit** `test(web): run integration tests against real Postgres`

### Task 2: Migration 0029, organizations

**Files:**

- Create: `server/migrations/0029_organizations.{up,down}.sql`, `server/migrations/upgrade_integration_test.go`
- Modify: `apps/web/src/lib/roles.ts`

**Interfaces:**

- Produces:
  - `workspaces`: `slug text NOT NULL UNIQUE` with a random default (`'org-' || 12 hex characters`, so Go fixtures
    that insert only a name still work), `logo text`, `metadata text`.
  - `workspace_members (id, workspace_id, user_id, role, created_at)`: unique `(workspace_id, user_id)`, role check
    `owner|admin|member`, both foreign keys cascade, index on `user_id`.
  - `workspace_invitations (id, workspace_id, email, role, status, inviter_id, expires_at, created_at)`: cascades from
    the workspace and inviter, index on `lower(email)`.
  - `sessions.active_workspace_id uuid` null, `ON DELETE SET NULL`. The plugin requires it. It never decides access.
  - `users.role` dropped.
  - `ROLES = ["owner","admin","member"] as const`; `Role`; `isRole`; `canAdminister(role: Role): boolean`.

- [x] **Step 1: Write the failing test.** `TestUpgradeToOrganizations` creates an empty database next to the test one,
  migrates it to 28, seeds it, migrates to 29, checks, migrates down and up again, and drops the database in
  `t.Cleanup`. Table cases for the resulting slug:

```go
{"Default workspace", "default"}, {"Acme Ltd.", "acme-ltd"}, {"  ", "default"},
{"API", "default"}, {"ab", "default"}, {"Über Café", "ber-caf"},
{strings.Repeat("a", 60), strings.Repeat("a", 40)},
```

  It also asserts: an admin becomes `owner`, a member stays `member`, a disabled admin becomes `owner` with
  `disabled_at` unchanged, and after the down migration `users.role` is `admin` for owners and admins.

- [x] **Step 2: Run** go test `migrations TestUpgradeToOrganizations`. Expected: FAIL, no migration 29.
- [x] **Step 3: Implement.** Slug: lowercase, each run of anything outside `a-z0-9` becomes one hyphen, trim hyphens,
  cut to 40, trim again. Use `default` if it is then under 3 characters, reserved (Task 5's list, repeated in the SQL)
  or `default-workspace`.
- [x] **Step 4: Run** go test `migrations .` and `internal/... .`. Expected: PASS.
- [x] **Step 5: Commit** `feat(server): add organizations and memberships to the schema`

### Task 3: Roles from membership

**Files:**

- Modify: `apps/web/src/lib/auth.ts`, `apps/web/src/lib/viewer.ts`, `apps/web/src/components/viewer-context.tsx`,
  every reader of `users.role`
- Test: `apps/web/src/lib/viewer.test.ts`, `apps/web/src/lib/auth-organization.test.ts`,
  `apps/web/test/integration/bootstrap.integration.ts`

**Interfaces:**

- Consumes: `Role`, `canAdminister`.
- Produces:
  - `Viewer = { userId; workspaceId; slug; organizationName; role: Role; isAdmin: boolean; isOwner: boolean; email;
    name; username: string | null; mustChangePassword: boolean }`. `isAdmin` is true for owners and admins.
  - `viewerForMembership(userId: string, by: { slug: string } | { workspaceId: string }): Promise<Viewer | null>`,
    null when there is no membership or the account is disabled.
  - `viewerForOnlyMembership(userId: string): Promise<Viewer | null>`, the oldest membership. Temporary, removed in
    Tasks 7 and 13.
  - `organizationPlugin`, exported from `auth.ts`.
  - `getWorkspaceId()` is deleted.
- [x] **Step 1: Write the failing tests.**

```ts
// auth-organization.test.ts
test("no organization endpoint is reachable over HTTP", async () => {
  const paths = Object.values(organizationPlugin.endpoints).map((e) => e.path);
  expect(paths.length).toBeGreaterThan(15);
  for (const path of paths) {
    for (const method of ["GET", "POST"]) {
      const res = await authServer.handler(new Request(`${appBaseUrl()}/api/auth${path}`, { method }));
      expect([path, method, res.status]).toEqual([path, method, 404]);
    }
  }
});
```

  `viewer.test.ts`: owner, admin and member give the right `isAdmin` and `isOwner`; no membership gives null; disabled
  gives null. `bootstrap.integration.ts`: the first account becomes owner of the seeded workspace, a second sign-up is
  refused with `SIGN_UP_CLOSED`, and two first sign-ups at once leave exactly one owner.

- [x] **Step 2: Run** them. Expected: FAIL.
- [x] **Step 3: Implement.** Register `organization()` before `nextCookies`, mapped to the three tables and
  `active_workspace_id`, uuid ids, teams and dynamic roles off. Build `disabledPaths` from the plugin's own endpoint
  list, so an upgrade can't expose a new one. The user-create hook inserts a membership in the seeded workspace:
  `owner` for the oldest user, else `member`, and nothing inside `asAdminAccountCreation`, whose caller adds the
  membership.
- [x] **Step 4: Run** them, `bun test` and `bun run typecheck`. Expected: PASS.
- [x] **Step 5: Commit** `feat(web): read roles from organization memberships`

### Task 4: Separate members from accounts

**Files:**

- Create: `apps/web/src/lib/organizations/membership.ts`, `apps/web/src/lib/organizations/accounts.ts`
- Modify: `apps/web/src/app/dashboard/settings/members/*`, `apps/web/src/lib/queries-members.ts`
- Test: `apps/web/test/integration/members.integration.ts`

**Interfaces:**

- Produces. `Result = { ok: true } | { ok: false; error: string }`; `Db` is the type in `integrations/revoke.ts`; each
  function runs one transaction:
  - `changeRole(db, actor: Viewer, userId: string, role: Role): Promise<Result>`
  - `removeMember(db, actor: Viewer, userId: string): Promise<Result>`
  - `leaveOrganization(db, viewer: Viewer): Promise<Result>`
  - `addExistingAccount(db, actor: Viewer, login: string, role: Role): Promise<Result>`, by username or email
  - `assertEnabledOwnerRemains(db, workspaceIds: string[]): Promise<void>`, throws `LastOwnerError`
  - `mayManageAccount(db, actorId: string, targetId: string): Promise<boolean>`
  - `createAccount`, `resetPassword`, `setAccountDisabled`, `deleteAccount`, each `(db, actor: Viewer, …) =>
    Promise<Result>`
  - `getMembers(workspaceId: string)` and `getAccountsWithoutOrganization()`
- [x] **Step 1: Write the failing tests**, one per line:
  - An admin cannot change or remove an owner, or make anyone an owner. An owner can.
  - The only owner cannot leave, step down, or be disabled. With a second owner who is disabled, still refused.
  - Two owners demoting each other at once: exactly one succeeds. Run it 20 times.
  - `mayManageAccount` is false if the target is in any organization the actor doesn't run, false if the target owns
    one the actor only administers, and true for an account in no organization only when the actor owns an
    organization.
  - A refused reset leaves the password hash and the target's sessions unchanged.
  - Removing a member leaves the account, and deletes that person's OAuth consents, OAuth tokens and API tokens. (Task
    13 limits this to the organization.)
  - Adding an existing account by username, and by email in another case, creates only a membership.
- [x] **Step 2: Run** web integration `members`. Expected: FAIL.
- [x] **Step 3: Implement.** Lock order everywhere: user rows by id, then workspace rows by id, then memberships.
  Nobody manages their own account through the members page, as today. The page lists members, then "Accounts in no
  organization" for owners, with Add back and Delete.
- [x] **Step 4: Run** it, web test `src/app/dashboard/settings/members` and `bun run typecheck`. Expected: PASS.
- [x] **Step 5: Commit** `feat(web): separate organization members from accounts`
- [x] **Step 6: Open PR 1** after the pre-PR checks.

---

## PR 2: The organization in the address

Branch `organization-addresses`. Until PR 3, MCP uses the person's only membership.

### Task 5: Slugs and paths

**Files:**

- Create: `apps/web/src/lib/organizations/slug.ts`, `path.ts`, and a `.test.ts` for each

**Interfaces:**

- Produces:
  - `slugError(slug: string): string | null`, `suggestSlug(name: string): string`, `RESERVED_SLUGS:
    ReadonlySet<string>`
  - `orgPath(slug: string, path?: string): string`: `orgPath("acme", "/hosts?q=a")` is `/acme/hosts?q=a`,
    `orgPath("acme")` is `/acme`

- [x] **Step 1: Write the failing tests.** Valid: `abc`, `a1b`, `acme-ltd`, 40 characters. Invalid: `ab`, 41
  characters, `-abc`, `abc-`, `a--b`, `Acme`, `a_b`, `аcme` (Cyrillic а), empty. Plus:

```ts
test("every top-level route is reserved", () => {
  const routes = readdirSync("src/app", { withFileTypes: true })
    .filter((e) => e.isDirectory() && !/^[[(@_.]/.test(e.name))
    .map((e) => e.name);
  expect(routes.filter((r) => !RESERVED_SLUGS.has(r))).toEqual([]);
});
```

- [x] **Step 2: Run** web test `src/lib/organizations`. Expected: FAIL.
- [x] **Step 3: Implement.** Reserved: `account admin api app assets auth billing blog change-password contact
  dashboard docs forgot-password help invite legal login logout new oauth pricing privacy public reset-password
  security settings signup static status support terms verify-email well-known www`.
- [x] **Step 4: Run.** Expected: PASS.
- [x] **Step 5: Commit** `feat(web): add organization slug rules`

### Task 6: Move the pages and gate them by slug

**Files:**

- Create: `server/migrations/0030_last_organization.{up,down}.sql`, `apps/web/src/app/dashboard/[[...path]]/route.ts`,
  `apps/web/src/app/no-organization/page.tsx`, `apps/web/src/app/not-found.tsx`,
  `apps/web/src/components/org-link.tsx`
- Move: `apps/web/src/app/dashboard/*` to `apps/web/src/app/[org]/*` with `git mv`
- Delete: `apps/web/src/proxy.ts`
- Modify: `viewer.ts`, `viewer-context.tsx`, `lib/host-page.ts`, `api/search/route.ts`, `next.config.ts`, the 57 files
  with `"/dashboard` links
- Test: `apps/web/src/lib/viewer.test.ts`, `apps/web/src/no-dashboard-links.test.ts`,
  `apps/web/test/integration/addresses.integration.ts`

**Interfaces:**

- Produces:
  - `users.last_workspace_id uuid` null, `ON DELETE SET NULL`.
  - `getAccount(): Promise<Account | null>`, `requireAccount(): Promise<Account>`. `Account = { userId; email; name;
    username; mustChangePassword; emailVerified }`.
  - `getViewer(slug: string): Promise<Viewer | null>` (React-cached per slug), `requireViewer(slug: string):
    Promise<Viewer>`.
  - `requireHost(slug: string, hostId: string)`.
  - `landingPath(userId: string): Promise<string>`: last-used organization if still a member, else the oldest
    membership, else `/no-organization`.
  - `rememberOrganization(viewer: Viewer): Promise<void>`
  - Client: `useViewer()` gains `slug` and `isOwner`; `<OrgLink href="/hosts">`; `useOrgPath(): (path: string) =>
    string`.
- [x] **Step 1: Write the failing tests.** `addresses.integration.ts` starts the built app (`next start` on a free
  port, stopped in `afterAll`):
  - Signed out, `/acme/hosts` redirects to `/login`. On a temporary password, it redirects to `/change-password`.
  - A member gets 200. A non-member of a real organization and anyone on a made-up slug get 404 with the same body,
    after removing the requested slug and Next's per-request ids.
  - `/dashboard/hosts?q=a%20b&sort=-risk` redirects to `/<last-used>/hosts?q=a%20b&sort=-risk`. The legacy redirects
    in `next.config.ts` still arrive.
  - A last-used organization the person was removed from is skipped.
  - `GET /api/search?org=<slug>&q=abc` gives 404 for a non-member.

  `no-dashboard-links.test.ts` scans `src/**/*.{ts,tsx}` for string literals starting `/dashboard`, allowing only
  `app/dashboard/` and tests.
- [x] **Step 2: Run** them. Expected: FAIL.
- [x] **Step 3: Implement.**
  - `requireViewer` runs in order: an invalid slug is `notFound()`, signed out goes to `/login`, a temporary password
    to `/change-password`, no membership is `notFound()`.
  - Every page calls the gate itself with `(await params).org`. The layout's check is not enough.
  - `proxy.ts` goes because slugs at the root can't be told from public routes by a matcher, and the gate already
    redirects.
  - The layout calls `rememberOrganization` inside `after()`, updating only when the value changes.
  - Server code uses `orgPath(viewer.slug, …)`, client code `OrgLink` or `useOrgPath`.
- [x] **Step 4: Run** them, `bun test`, `bun run typecheck`, `bun run build`. Expected: PASS.
- [x] **Step 5: Commit** `feat(web): put the organization in the address`

### Task 7: Server actions take the organization

**Files:**

- Modify: `apps/web/src/app/[org]/{actions,manage-actions,alert-rule-actions,notification-actions}.ts`,
  `[org]/settings/{integrations,members}/actions.ts`, their callers, `viewer.ts`
- Test: `apps/web/src/server-actions.test.ts`, `apps/web/test/integration/actions.integration.ts`

**Interfaces:**

- Produces: every exported action under `app/[org]` takes `org: string` first. `requireActionViewer(slug)`,
  `requireAdmin(slug)`, `requireOwner(slug)`, each `Promise<Viewer>`, throwing `ForbiddenError`.
  `refreshOrganization(): void`, which is `revalidatePath("/[org]", "layout")`.
- [x] **Step 1: Write the failing tests.** `server-actions.test.ts` parses every `"use server"` file under `app/[org]`
  and fails if an exported function's first parameter isn't `org: string`, or if the file mentions `referer`,
  `last_workspace_id` or `landingPath`. `actions.integration.ts`:
  - Renaming a host with the slug of an organization the caller isn't in is refused, and the label is unchanged.
  - In two organizations, admin in one and member in the other: the write works in the first only.
  - **Review Focus 2:** call an action successfully, demote the caller in the database, call again with the same
    cookie. Refused, with no change. Repeat with removal.
- [x] **Step 2: Run** them. Expected: FAIL.
- [x] **Step 3: Implement.** Client components pass `useViewer().slug`. The refresh clears pages for all
  organizations, which is safe because no page data is cached across requests. A thrown `ForbiddenError` becomes the
  existing `{ ok: false, error }` result. Remove `viewerForOnlyMembership` everywhere except the two MCP viewers.
- [x] **Step 4: Run** them and `bun run typecheck`. Expected: PASS.
- [x] **Step 5: Commit** `feat(web): make every server action name its organization`

### Task 8: Alert and report links include the organization

**Files:**

- Modify: `server/internal/store/{alerting,reportruns}.go`, `server/internal/jobs/alerting.go`,
  `server/internal/notify/render/render.go` and its callers
- Test: existing tests in those packages, `server/internal/jobs/alerting_integration_test.go`

**Interfaces:**

- Produces: `eventURL(base, slug string, ev notify.Event) string`; `ImageFindingURL(base, slug, imageID, hostID,
  vulnKey string) string`; `ReportURL(base, slug, reportID string) string`; `CommonURL(events []notify.Event, orgURL
  string) string`, which returns `orgURL` when the events' links differ; `Delivery.WorkspaceSlug string`.
- [x] **Step 1: Write the failing tests.** Links are `https://x.test/acme/hosts/<id>/vulnerabilities?v=CVE-2026-1`,
  `https://x.test/acme/alerts?host=<id>` and `https://x.test/acme/reports/<id>`. `TestDeliveryUsesCurrentSlug`: create
  the notification, change the slug, deliver, and expect the new slug. An empty base still gives no link.
- [x] **Step 2: Run** go test `internal/jobs TestDeliveryUsesCurrentSlug`. Expected: FAIL.
- [x] **Step 3: Implement.** Links are built when a delivery is sent, from the ids in the stored payload, replacing
  any stored link. `createNotifications` stops storing them. `LoadDelivery` joins `workspaces` for the slug.
- [x] **Step 4: Run** `go vet ./... && go test ./...` in `server/`. Expected: PASS.
- [x] **Step 5: Commit** `feat(server): include the organization in alert and report links`

### Task 9: Stop one organization's package list reaching another

**Files:**

- Create: `server/migrations/0031_image_sbom_sharing.{up,down}.sql`
- Modify: `server/internal/registry/reference.go`, `server/internal/store/{imagesbom,imagesbom_fetch}.go`,
  `server/internal/imagesbom/imagesbom.go`
- Test: `server/internal/jobs/imagesbom_fetch_integration_test.go`, `server/internal/registry/reference_test.go`,
  `server/migrations/upgrade_integration_test.go`

**Interfaces:**

- Produces:
  - `func (r Ref) IsTrustedPublisher() bool`, true only for Docker Hub `library/*`
  - `type ReportedDigest struct { WorkspaceID, Digest string }`
  - `(*Store).ReportedImageDigests(ctx, key ImageKey) ([]ReportedDigest, error)`, replacing `ImageRepoDigests`
  - `SBOMReasonPublishedPrivate = "published package list is private to the organizations that use this repository"`
- [x] **Step 1: Write the failing tests** with two workspaces and the fake registry:
  - Workspace A reports image X from `docker.io/evil/x` with a false list. Workspace B reports X from its own
    repository with none. B's `image_sbom_effective` never returns A's list.
  - The same image from `docker.io/library/postgres` gives one shared list that both see.
  - A server scan is still shared.
  - A third workspace reporting the same untrusted digest later gets its own list.
  - `docker.io/library/../evil`, `docker.io/libraryx/y` and `evil.io/library/x` are not trusted.
  - Upgrade: an existing shared, untrusted published list becomes the one workspace's own list, and the sweep returns
    its key again.
- [x] **Step 2: Run** go test `internal/jobs ImageSBOM`. Expected: FAIL, B sees A's list.
- [x] **Step 3: Implement.** Trusted digests are tried first and stored shared. Otherwise each workspace's own digests
  are tried and stored with that workspace as owner. If any reporting workspace still has no list, the key goes to the
  scanner as today. If all have one, the server row is `unavailable` with the new reason and no retry.
  `ImageKeysForSBOMTx` also returns keys for which the pushing workspace has neither a shared nor an own list. The
  migration allows `attestation` rows with an owner.
- [x] **Step 4: Run** `go vet ./... && go test ./...`. Expected: PASS.
- [x] **Step 5: Commit** `fix(server): keep untrusted published package lists private to their organization`

### Task 10: The two-organization suite

The proof the spec requires before public sign-up. Later PRs add cases.

**Files:**

- Create: `apps/web/test/integration/tenancy/{fixture,inventory,cases}.ts`,
  `apps/web/test/integration/tenancy.integration.ts`
- Modify: `server/internal/store/mgmt_integration_test.go`

**Interfaces:**

- Produces:
  - `seedTwoOrganizations()` returning `{ alpha, bravo }`, each `{ slug, workspaceId, owner, cookie, ids, marker }`.
    `ids` holds one of everything: host, agent, image, cluster, channel, rule, schedule, report, member, consent,
    token. Both use the same hostnames, packages and CVEs. `marker` is a unique string in every free-text field.
  - `inventory.ts`: `pages()`, `routeHandlers()`, `serverActions()`, `mcpTools()`, all read from the source tree or
    `MCP_TOOLS`.
  - `cases.ts`: `PAGE_PARAMS`, `ACTION_CASES` and `ROUTE_CASES`, keyed by inventory name.

- [x] **Step 1: Write the suite.** `get` fetches a path from the built app with a cookie, `fill` puts a slug and ids
  into a route using `PAGE_PARAMS`, `hasIdParam` is true for routes with a dynamic part besides `[org]`, and `uncovered`
  lists inventory entries without a case:

```ts
test.each(pages())("%s", async (page) => {
  const own = await get(fill(page, bravo.slug, alpha.ids), bravo.cookie); // their address, our ids
  const theirs = await get(fill(page, alpha.slug, alpha.ids), bravo.cookie);
  expect(theirs.status).toBe(404);
  if (hasIdParam(page)) expect(own.status).toBe(404);
  expect(own.body + theirs.body).not.toContain(alpha.marker);
});
test("every page, action and route handler has a case", () => {
  expect(uncovered()).toEqual([]);
});
```

  Each action runs as bravo twice: with alpha's slug, and with bravo's slug and alpha's ids. Both must be refused, and
  `snapshotOf(alpha)`, a hash of all alpha's rows, must not change. Also check that each page shows alpha its own
  marker, so a broken page can't pass by showing nothing.

- [x] **Step 2: Extend `TestMgmtCrossTenant`** to read all `mgmt_%` functions from `pg_proc` and fail for any without
  a case.
- [x] **Step 3: Run** web integration `tenancy` and go test `internal/store TestMgmtCrossTenant`. Expected: every
  failure is a missing case or a real leak. Add the cases. Fix leaks in the query, never in the test.
- [x] **Step 4: Prove the suite works.** Remove `AND workspace_id = $2` from one query in `lib/queries.ts`, see it
  fail, and restore it. Add an empty `[org]/zzz/page.tsx`, see the coverage test fail, and delete it.
- [x] **Step 5: Run** both again. Expected: PASS.
- [x] **Step 6: Commit** `test(web): prove organizations can't reach each other`
- [x] **Step 7: Open PR 2.**

---

## PR 3: MCP per organization

Branch `organization-mcp`. Must merge before anyone can have a second organization.

### Task 11: Migration 0032 and API tokens

**Files:**

- Create: `server/migrations/0032_mcp_organizations.{up,down}.sql`
- Modify: `[org]/settings/integrations/{tokens,revoke,actions}.ts`, `lib/queries-integrations.ts`,
  `lib/queries-mcp-activity.ts`, `lib/viewer.ts`
- Test: `tokens.test.ts`, `revoke.test.ts`, `viewer.test.ts`, `server/migrations/upgrade_integration_test.go`

**Interfaces:**

- Produces: `api_tokens.workspace_id uuid` null, cascading from the workspace. `createToken(createKey, db: Db, viewer:
  Pick<Viewer, "userId" | "workspaceId">, input)`. `revokeToken` and
  `revokeConsent` take a viewer with `userId`, `workspaceId` and `isAdmin`.
- [ ] **Step 1: Write the failing tests.** A token works only for its organization. A token with a null `workspace_id`
  is refused. A token whose owner left is refused on the next call. An admin can't revoke another organization's token
  or connection and gets `notFound`. If setting the workspace fails, the new token is deleted and the action fails.
  Upgrade: existing tokens, consents and refresh tokens all point at the one workspace.
- [ ] **Step 2: Run** web test `src/app/[org]/settings/integrations src/lib/viewer.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** The plugin can't write the column, so set it right after creation. Null never
  authenticates. `oauth_consents` has no unique key on client and user, so one app can already hold several.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): tie API tokens to an organization`

### Task 12: Choose an organization when connecting an app

**Files:**

- Create: `apps/web/src/app/oauth/organization/{page.tsx,actions.ts,organization-form.tsx}`
- Modify: `lib/auth.ts` (mcp options), `oauth/consent/{page.tsx,actions.ts,consent-form.tsx}`, `lib/viewer.ts`
- Test: `apps/web/test/integration/mcp-connect.integration.ts`

**Interfaces:**

- Produces: access tokens carry the claim `upkeep_org`, a workspace id. `getMcpViewer` requires it and looks up the
  consent by client, user and reference.
- [ ] **Step 1: Write the failing tests**, driving the real flow over HTTP:
  - With two organizations the selection page appears, even when a consent already exists. With one it is skipped.
  - Connecting one app to alpha and then bravo leaves two consents, and each token reads only its own organization.
  - Revoking alpha's connection stops alpha's token on the next call. Bravo's keeps working.
  - A refreshed token keeps its organization. A token without the claim gets 401.
  - **Review Focus 1:** open consent for alpha, choose bravo in a second flow, then allow the first. It is refused
    with "You chose a different organization in another tab. Start the connection again from your app.", and no
    consent is stored.
- [ ] **Step 2: Run** web integration `mcp-connect`. Expected: FAIL.
- [ ] **Step 3: Implement** `postLogin`: `page: "/oauth/organization"`; `shouldRedirect` is true with more than one
  membership; `consentReferenceId` returns `session.activeOrganizationId` if still a member, else the only membership,
  else throws. The selection action checks membership, writes `active_workspace_id`, and continues with `postLogin:
  true`. The consent page names the organization and posts its id, and `decideConsent` compares that with the session
  before accepting. `customAccessTokenClaims` sets `upkeep_org` from `referenceId`.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): choose an organization when connecting an app`

### Task 13: MCP links, removal and the suite

**Files:**

- Modify: `lib/mcp/server.ts`, `lib/mcp/tools/*`, `lib/organizations/membership.ts`, `lib/viewer.ts`,
  `tenancy/cases.ts`
- Test: `lib/mcp/tools/*.test.ts`, `tenancy.integration.ts`, `members.integration.ts`

**Interfaces:**

- Produces: `ToolContext.dashboardUrl(path)` takes a path without the organization (`"/hosts/…"`) and adds it.
  `viewerForOnlyMembership` is deleted.
- [ ] **Step 1: Write the failing tests.** Tool links start `<base>/<slug>/`. The suite calls every tool in
  `MCP_TOOLS` with bravo's token and alpha's ids and names, and expects a tool error or a result without alpha's
  marker. A tool with no case fails. Removing a member deletes only this organization's consents and tokens.
- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `bun test` and `test:integration`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): keep MCP tools inside one organization`
- [ ] **Step 6: Open PR 3.**

---

## PR 4: Switcher and organization settings

Branch `organization-switcher`.

### Task 14: Create, rename, move and delete

**Files:**

- Create: `lib/settings.ts`, `lib/organizations/manage.ts`, `app/new/{page.tsx,actions.ts,new-organization-form.tsx}`,
  `[org]/settings/general/{page.tsx,actions.ts,general-form.tsx,delete-organization-dialog.tsx,leave-organization-dialog.tsx}`
- Modify: `components/layout/settings-sections.ts`, `lib/viewer.ts` (`landingPath`), both compose files,
  `deploy/.env.example`, `tenancy/cases.ts`
- Test: `apps/web/test/integration/manage.integration.ts`

**Interfaces:**

- Produces:
  - `multipleOrganizations(): boolean`, from `SW_MULTIPLE_ORGANIZATIONS=true`.
  - `mayCreateOrganization(account: Account): Promise<boolean>`. Self-hosted: the setting is on and they own an
    organization.
  - `createOrganization(db, account: Account, input: { name: string; slug: string }): Promise<{ ok: true; slug: string
    } | { ok: false; error: string }>`, making the creator owner.
  - `updateOrganization(db, viewer, input: { name: string; slug: string })`, with the same result.
  - `deleteOrganization(db, viewer, typedName: string): Promise<Result>`
  - `lockOwner(db, userId: string): Promise<{ owned: number }>`, which locks the user row first. Task 29 adds the
    limit.
- [ ] **Step 1: Write the failing tests.**
  - A taken slug gives "That address is taken.", including when two people claim it at once.
  - Admins can't rename, move or delete. Owners can.
  - Deleting needs the exact name. Afterwards no table with a `workspace_id` column has rows for it, its consents and
    OAuth tokens are gone, and its agent's next push gets 401. Read the table list from `information_schema`.
  - The last organization can't be deleted, including when two are deleted at once.
  - `/new` gives 404 and its action is refused when the person may not create one.
  - After a slug change the old address gives 404 and the agent still reports.
- [ ] **Step 2: Run** web integration `manage`. Expected: FAIL.
- [ ] **Step 3: Implement.** The address field warns: "Old links, including ones in past alerts, will stop working."
  `landingPath` sends someone in no organization to `/new` if they may create one, else `/no-organization`.
- [ ] **Step 4: Run** it and `tenancy`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): manage organizations`

### Task 15: The switcher

**Files:**

- Create: `components/layout/organization-switcher.tsx`, `lib/organizations/switch-path.ts`, `switch-path.test.ts`,
  `lib/queries-organizations.ts`
- Modify: `components/layout/app-sidebar.tsx`, `[org]/layout.tsx`

**Interfaces:**

- Produces: `switchPath(pathname: string, from: string, to: string): string`; `getOrganizationsFor(userId: string):
  Promise<{ slug: string; name: string; role: Role }[]>`, by name.

- [ ] **Step 1: Write the failing test:**

```ts
test.each([
  ["/acme", "/client-co"],
  ["/acme/hosts", "/client-co/hosts"],
  ["/acme/settings/alert-rules", "/client-co/settings/alert-rules"],
  ["/acme/hosts/6f1c", "/client-co"],
  ["/acme/hosts/6f1c/packages", "/client-co"],
  ["/acme/images/-/sha256:ab", "/client-co"],
  ["/acme/images/library/postgres", "/client-co"],
  ["/acme/vulnerabilities/CVE-2026-1", "/client-co"],
])("%s", (from, to) => expect(switchPath(from, "acme", "client-co")).toBe(to));
```

- [ ] **Step 2: Run** web test `src/lib/organizations/switch-path.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** with an explicit list of section pages, and a test that reads `[org]/**/page.tsx` and
  fails if a page without dynamic parts is missing. Build the switcher as drawn in the spec, with the existing
  dropdown and sidebar components. Its links use `prefetch={false}`, since prefetching would change the last-used
  organization. With one organization and no right to create another, show the name without a menu.
- [ ] **Step 4: Run** it and `bun run build`. Then check in a browser: switch from Hosts, switch from a host page, two
  tabs on different organizations, and the collapsed sidebar.
- [ ] **Step 5: Commit** `feat(web): add the organization switcher`
- [ ] **Step 6: Open PR 4** with screenshots.

---

## PR 5: Account emails

Branch `account-emails`.

### Task 16: `packages/emails`

**Files:**

- Create: `packages/emails/{package.json,tsconfig.json,README.md}`,
  `packages/emails/src/{layout,verify-email,reset-password,invitation,password-changed,email-changed}.tsx`,
  `packages/emails/src/render.ts`, `packages/emails/src/render.test.ts`
- Modify: `apps/web/package.json`, `apps/web/next.config.ts`, `apps/web/Dockerfile`

**Interfaces:**

- Produces, from `@upkeep/emails`: `renderEmail(message: AccountEmail): Promise<{ subject: string; html: string; text:
  string }>`, with

```ts
export type AccountEmail =
  | { kind: "verify-email"; url: string }
  | { kind: "reset-password"; url: string }
  | { kind: "invitation"; url: string; organization: string; inviter: string; role: "owner" | "admin" | "member" }
  | { kind: "password-changed"; resetUrl: string }
  | { kind: "email-changed"; newEmail: string };
```

- [ ] **Step 1: Write the failing test.** For every kind: subject, HTML and text are non-empty, and the text contains
  the full URL. An organization named `<b>x</b>\r\nBcc: a@b.c` is escaped in the HTML and leaves no line break in the
  subject.
- [ ] **Step 2: Run** `cd packages/emails && bun test`. Expected: FAIL.
- [ ] **Step 3: Implement**, following `packages/ui` for setup and the report email for look. Subjects: "Verify your
  email address", "Reset your upkeep.sh password", "Join {organization} on upkeep.sh", "Your upkeep.sh password was
  changed", "Your upkeep.sh email address was changed". The report email stays in `apps/web`.
- [ ] **Step 4: Run** it, and build the web image (`docker build -f apps/web/Dockerfile .`), which must find the new
  package. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): add account email templates`

### Task 17: Install-wide SMTP

**Files:**

- Create: `apps/web/src/lib/email.ts`, `email.test.ts`
- Modify: `apps/web/package.json` (`nodemailer`), `deploy/docker-compose.yml`, `docker-compose.yml`,
  `deploy/.env.example`, `turbo.json` if needed, `docs/decisions/email-notifier-smtp.md`

**Interfaces:**

- Produces: `SW_SMTP_HOST`, `SW_SMTP_PORT` (587), `SW_SMTP_SECURITY` (`starttls` by default, `tls` or `none`),
  `SW_SMTP_USERNAME`, `SW_SMTP_PASSWORD`, `SW_SMTP_FROM`. `smtpConfig(env): SmtpConfig | null`, null without a host,
  throwing on an invalid mix. `emailConfigured(): boolean`. `sendAccountEmail(to: string, message: AccountEmail):
  void`, which returns at once and logs failures without the message body.
- [ ] **Step 1: Write the failing tests** for `smtpConfig`: defaults, `tls`, missing from address, bad port, unknown
  security value, and a password with `none` refused. `starttls` sets `requireTLS`. A rejected send never throws and
  never logs a URL.
- [ ] **Step 2: Run** web test `src/lib/email.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Sending runs in `after()`, so response time doesn't reveal whether an account exists.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): send account emails over SMTP`

### Task 18: Verification and password reset

**Files:**

- Create: `app/forgot-password/{page.tsx,actions.ts}`, `app/reset-password/{page.tsx,actions.ts}`,
  `app/verify-email/{page.tsx,actions.ts}`
- Modify: `lib/auth.ts`, `app/login/{page.tsx,actions.ts,login-form.tsx}`
- Test: `apps/web/test/integration/account-email.integration.ts`, `app/login/actions.test.ts`

**Interfaces:**

- Consumes: `sendAccountEmail`, `emailConfigured`.
- Produces: sign-in by username or email. `requestVerification(account: Account): Promise<void>`.
- [ ] **Step 1: Write the failing tests** with a captured mailer:
  - Reset for a known and an unknown address gives the same page and status. Only the known one is emailed.
  - A reset link works once, for 1 hour, ends every session, clears `must_change_password` and sends the
    password-changed notice. It doesn't enable a disabled account.
  - Without SMTP, `/forgot-password` says to ask an administrator, and sign-in shows no reset link.
  - A verification link sets `email_verified`. A second use shows "already verified", not an error.
  - Signing in with the username, the email, and the email in another case all work.
  - Reset and verification links use the configured base URL, not the request's `Host`.
- [ ] **Step 2: Run** web integration `account-email`. Expected: FAIL.
- [ ] **Step 3: Implement** with Better Auth's `sendResetPassword`, `revokeSessionsOnPasswordReset`, `onPasswordReset`
  and `sendVerificationEmail`. Verification isn't required to sign in yet.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): verify email addresses and reset passwords`

### Task 19: `/account`

**Files:**

- Create:
  `app/account/{page.tsx,actions.ts,profile-form.tsx,email-form.tsx,organizations-list.tsx,delete-account-dialog.tsx}`
- Modify: `components/layout/nav-user.tsx`, `lib/organizations/accounts.ts`
- Test: `apps/web/test/integration/account.integration.ts`

**Interfaces:**

- Produces: `deleteOwnAccount(db, account: Account): Promise<{ ok: true } | { ok: false; error: string; solelyOwned:
  string[] }>`
- [ ] **Step 1: Write the failing tests.**
  - With SMTP, a new address takes effect only after its link is opened, and the old address gets the notice. Without
    SMTP it changes at once and is unverified.
  - Changing the email or deleting the account needs the current password.
  - Deletion is refused while the person is the only enabled owner anywhere, and names those organizations. Otherwise
    the account, sessions, memberships, consents and tokens go, and agents they enrolled stay.
  - On self-hosted, the last owner can't delete their account.
- [ ] **Step 2: Run** web integration `account`. Expected: FAIL.
- [ ] **Step 3: Implement.** The organizations list has Leave, using `leaveOrganization`. The page also links to
  changing the password.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): add the account page`
- [ ] **Step 6: Open PR 5.**

---

## PR 6: Invitations

Branch `organization-invitations`.

### Task 20: Invite, cancel, re-send

**Files:**

- Create: `lib/organizations/invitations.ts`, `[org]/settings/members/{invite-dialog.tsx,invitations-table.tsx}`
- Modify: `lib/auth.ts`, `[org]/settings/members/{page.tsx,actions.ts}`, `lib/organizations/membership.ts`,
  `tenancy/cases.ts`
- Test: `apps/web/test/integration/invitations.integration.ts`

**Interfaces:**

- Produces: `inviteMember(db, actor: Viewer, input: { email: string; role: Role }): Promise<Result>`;
  `cancelInvitation(db, actor, id)`; `resendInvitation(db, actor, id)`; `getInvitations(workspaceId)`;
  `MAX_PENDING_INVITATIONS = 20`.
- [ ] **Step 1: Write the failing tests.** An admin can invite an admin or member, not an owner. A member can't
  invite. The 21st pending invitation is refused. Inviting an address twice replaces the first. Re-sending restarts
  the 7 days and keeps the link. An existing member's address is refused. Without SMTP the action is refused and the
  button hidden. Removing a member cancels pending invitations for their address there. Another organization's
  invitation id gives "not found".
- [ ] **Step 2: Run** web integration `invitations`. Expected: FAIL.
- [ ] **Step 3: Implement** creation through the plugin's server call with `sendInvitationEmail`,
  `invitationExpiresIn: 604800` and `invitationLimit`. Cancelling and re-sending are our own statements scoped by
  workspace id.
- [ ] **Step 4: Run** it and `tenancy`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): invite people to an organization`

### Task 21: Accept an invitation

**Files:**

- Create: `app/invite/[id]/{page.tsx,actions.ts}`, `lib/safe-next.ts`, `safe-next.test.ts`
- Modify: `lib/auth.ts` (`assertCanCreateUser`, user-create hook), `lib/organizations/invitations.ts`,
  `app/{login,signup,verify-email}/*`
- Test: `apps/web/test/integration/invitations.integration.ts`

**Interfaces:**

- Produces: `acceptInvitation(db, account: Account, id: string): Promise<{ ok: true; slug: string } | { ok: false;
  reason: "not_found" | "expired" | "wrong_address" | "unverified" }>`; `safeNext(value: unknown): string | null`, a
  local path or null; `asInvitedAccountCreation(invitationId: string, fn)`, like `asAdminAccountCreation`.
- [ ] **Step 1: Write the failing tests.**
  - Accepting with a verified, matching address (any case) joins with the invited role, once. Two accepts at once make
    one membership.
  - Unverified is asked to verify, then returns to the invitation. Expired, cancelled, accepted and made-up ids all
    show "This invitation is no longer valid."
  - **Review Focus 4:** the wrong account sees "This invitation was sent to a different address.", with Sign out,
    without showing the address. Nothing changes.
  - With sign-up closed, a valid invitation lets the invited address, and only that one, create an account. It joins
    no other organization.
  - An existing member who accepts keeps their current role.
  - `safeNext` refuses `//evil.test`, `/\evil.test`, `https://evil.test` and `javascript:alert(1)`.
- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement.** Lock the user row, then the invitation row. Having the link doesn't prove owning the
  address, so it doesn't verify it.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): accept invitations`
- [ ] **Step 6: Open PR 6.**

---

## PR 7: Limits on servers and uploads

Branch `server-and-upload-limits`. Closes #67. Needs a newer agent.

### Task 22: Upload size limits (issue #67)

**Files:**

- Create: `server/migrations/0033_agent_refusals.{up,down}.sql`, `server/internal/store/refusals.go`,
  `agent/internal/snapshot/fit.go`, `fit_test.go`
- Modify: `server/internal/ingest/handler.go`, `agent/internal/transport/client.go`, the push call in
  `agent/cmd/agent/main.go`, `docs/PROTOCOL.md`
- Test: `server/internal/ingest/limits_integration_test.go`

**Interfaces:**

- Produces:
  - `agent_refusals (agent_id, target_ref, reason, hostname, refused_at)`, primary key `(agent_id, target_ref)`,
    cascading. Reasons: `too_large`, `host_limit`, `host_archived`.
  - `(*Store).RecordRefusal(ctx, agentID, targetRef, reason, hostname string) error`, on its own connection. A
    successful push deletes its row.
  - `ingest.MaxEnrollBytes = 64 << 10`, `ingest.MaxSnapshotBytes = 16 << 20`, header `X-Upkeep-Host-Ref` sent with
    every push.
  - Agent: `snapshot.MaxBytes = 8 << 20`; `func Fit(s *collector.Snapshot, max int) (body []byte, dropped []string,
    err error)`.
- [ ] **Step 1: Measure first.** Log the encoded size from the agent on the largest real servers available, with
  Docker on, and record the numbers in `docs/PROTOCOL.md`. If any is over 4 MiB, double both snapshot limits.
- [ ] **Step 2: Write the failing tests.**
  - Server: a body of exactly each limit is read, and one byte more gets 413. A refused snapshot writes no snapshot,
    leaves the last good data, and records `too_large` with the right ref. The next good push clears it. A missing
    `Content-Length` is still limited.
  - Agent: `Fit` drops in the order `docker_networks`, `swarm_services`, `docker_images`, `docker_containers`,
    `systemd_services`, `local_users`, then both listener collectors, stopping as soon as it fits. Each is marked
    `error` with `left out: snapshot too large`. Packages are never dropped. If packages alone are too big it still
    returns the body. A snapshot under the limit is unchanged.
- [ ] **Step 3: Run** go test `internal/ingest Limit`, and `cd agent && go test ./internal/snapshot -run Fit`.
  Expected: FAIL.
- [ ] **Step 4: Implement** with `http.MaxBytesReader`, after authentication.
- [ ] **Step 5: Run** `go vet ./... && go test ./...` in both modules. Expected: PASS.
- [ ] **Step 6: Commit** `feat(server): limit upload sizes` and `feat(agent): leave out sections that make a snapshot
  too large`

### Task 23: `host_limit` in the database

**Files:**

- Create: `server/migrations/0034_host_limit.{up,down}.sql`
- Modify: `server/internal/store/agents.go`, `server/internal/ingest/handler.go`
- Test: `server/internal/store/host_limit_integration_test.go`

**Interfaces:**

- Produces:
  - `workspaces.host_limit int` null, check `>= 0`.
  - SQL `workspace_has_host_slot(p_workspace uuid) RETURNS boolean`. It locks the workspace row (`FOR NO KEY UPDATE`),
    returns true when the limit is null, else whether fewer than `host_limit` hosts have both `archived_at` and
    `merged_into` null.
  - `mgmt_add_remote_host` and `mgmt_set_host_archived` can return `host_limit`.
  - `store.HostLimitError{Limit int}` and `store.ErrHostArchived`, both 403.
- [ ] **Step 1: Write the failing tests** with `host_limit = 5`:
  - Five servers push and the sixth gets `HostLimitError` with no host row. After archiving one, the same agent's next
    push succeeds.
  - Ten new agents push at once and exactly five hosts exist. Run it 10 times.
  - Adding a remote target, unarchiving, and re-attaching to an archived server are refused at the limit.
  - An archived server's push is refused with a limit and accepted without one, local and over SSH.
  - The five servers already there keep pushing, also after the limit drops to 2.
  - Unarchiving and pushing to the same host at once never deadlocks, over 50 runs.
  - The refusal row exists after the rollback, with the hostname.
- [ ] **Step 2: Run** go test `internal/store HostLimit`. Expected: FAIL.
- [ ] **Step 3: Implement.** Always lock the workspace before a host. Messages: "server limit reached: this
  organization can have 5 servers. Archive or delete one and this server will appear on its own." with the real
  number, and "this server is archived. Unarchive it in the dashboard to collect from it again."
- [ ] **Step 4: Run** `go test ./...`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(server): limit the number of servers in an organization`

### Task 24: Show limits and refusals

**Files:**

- Create: `lib/queries-limits.ts`, `components/refusal-notice.tsx`
- Modify: `[org]/actions.ts` (`issueEnrollmentToken`), `[org]/manage-actions.ts` (`MESSAGES`),
  `[org]/hosts/{page,add-host-dialog,remote-target-dialog}.tsx`, `[org]/agents/*`
- Test: `apps/web/test/integration/limits.integration.ts`, `tenancy/cases.ts`

**Interfaces:**

- Produces: `getHostUsage(workspaceId): Promise<{ used: number; limit: number | null }>`; `getRefusals(workspaceId):
  Promise<{ agentName: string; hostname: string | null; reason: "too_large" | "host_limit" | "host_archived";
  refusedAt: Date }[]>`; `issueEnrollmentToken` returns `{ ok: true; token; issuedAt; agentImage } | { ok: false;
  error }`.
- [ ] **Step 1: Write the failing tests.** At the limit `issueEnrollmentToken` refuses and inserts no token. With a
  null limit nothing about limits shows. `getRefusals` returns only this organization's.
- [ ] **Step 2: Run** web integration `limits`. Expected: FAIL.
- [ ] **Step 3: Implement.** At the limit, "Add server" reads: "This organization has 5 of 5 servers. Archive or
  delete one to add another." Refusals show on Hosts and Agents with the machine's name.
- [ ] **Step 4: Run** it and `tenancy`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): explain server limits and refused snapshots`
- [ ] **Step 6: Open PR 7.**

---

## PR 8a: Protections

Branch `hosted-protections`. Useful on every install.

### Task 25: Attempt limits

**Files:**

- Create: `server/migrations/0035_throttles.{up,down}.sql`, `lib/throttle.ts`, `lib/client-ip.ts`, tests for both
- Modify: `lib/auth.ts` (`hooks.before`), `lib/organizations/invitations.ts`, compose files, `deploy/.env.example`
- Test: `apps/web/test/integration/throttle.integration.ts`

**Interfaces:**

- Produces: `throttles (key text primary key, window_start timestamptz, count int)`; `hit(db, key: string, limit:
  number, windowSeconds: number): Promise<{ ok: boolean; retryAfter: number }>`, one upsert; `clientIp(headers:
  Headers, trusted: string[]): string | null`; `SW_TRUSTED_PROXIES`, comma-separated addresses or ranges.

| What | Per IP | Per address |
| --- | --- | --- |
| Sign-up | 5 an hour | 3 an hour |
| Sign-in | 30 in 15 minutes | 10 in 15 minutes from one IP, 50 from anywhere |
| Verification, reset | 10 an hour each | 3 an hour each |
| Invitations | 30 an hour | 3 a day to one address |

- [ ] **Step 1: Write the failing tests.** The limit holds across two pools, with 20 concurrent hits letting exactly
  the limit through. It resets after the window. `clientIp` takes the rightmost untrusted `X-Forwarded-For` entry,
  ignores a forged left one, and gives null with no trusted proxies. A throttled reset looks like any other reset.
  Limits apply to both the server action and `/api/auth/*`.
- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement** in `hooks.before`, not Better Auth's limiter, which server actions bypass. Keys hold a
  hash of the address. Without a trusted IP only the address limits apply. Message: "Too many attempts. Try again in a
  few minutes." Delete rows older than a day when inserting.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): limit sign-in, sign-up and email attempts`

### Task 26: Encrypt channel secrets

**Files:**

- Create: `lib/sealed.ts`, `server/internal/sealed/sealed.go`, shared vectors `apps/web/src/lib/sealed.vectors.json`,
  tests for both
- Modify: `[org]/notification-actions.ts`, `server/internal/store/alerting.go` (`LoadDelivery`),
  `server/cmd/worker/main.go`, `server/internal/notify/notify.go` (field schema), `lib/notifier-types.json`, channel
  queries, compose files, `deploy/.env.example`

**Interfaces:**

- Produces: `SW_SECRETS_KEY` and `SW_SECRETS_KEY_PREVIOUS`, 32 bytes in base64. A sealed value is
  `sealed:v1:<base64(nonce ‖ AES-256-GCM ciphertext)>`, with the workspace id as additional data. `seal(plain,
  workspaceId): string` and `open(value, workspaceId): string`; the same in Go as `(*Sealer).Seal` and `Open`. A field
  schema flag `sealed: true`.
- [ ] **Step 1: Write the failing tests.** Both languages open the same vectors. Opening with another workspace's id
  fails. Plain values pass through. Without a key `seal` returns the value unchanged, and opening a sealed value fails
  with "SW_SECRETS_KEY is not set". A value sealed with the previous key opens. With a key, no SMTP password, webhook
  address or secret, or ntfy topic or token is readable in the database, and an update that leaves a secret blank
  keeps it.
- [ ] **Step 2: Run** web test `src/lib/sealed.test.ts` and go test `internal/sealed .`. Expected: FAIL.
- [ ] **Step 3: Implement.** Seal every value in `secrets`, plus the webhook `url` and ntfy `topic`, which live in
  `config` today because admins can see them. They stay visible to admins in the form. On start, a worker with a key
  seals remaining plain values and re-seals ones under the previous key, in one locked transaction per channel.
- [ ] **Step 4: Run** `bun test` and `go test ./...`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(server): encrypt notification channel secrets`

### Task 27: Suspension and push interval

**Files:**

- Create: `server/migrations/0036_suspension.{up,down}.sql`, `docs/HOSTING.md`
- Modify: `server/internal/ingest/handler.go`, `server/internal/store/{agents,credentials}.go`,
  `server/cmd/api/main.go`, `lib/viewer.ts`, `app/account/page.tsx`, `agent/internal/transport/client.go`,
  `agent/cmd/agent/main.go`
- Test: `server/internal/ingest/limits_integration_test.go`, `agent/internal/transport/client_test.go`,
  `apps/web/test/integration/suspension.integration.ts`

**Interfaces:**

- Produces: `workspaces.suspended_at timestamptz` null. `SW_MIN_PUSH_INTERVAL`, default `10s`, `0` turns it off.
  `store.TooSoonError{RetryAfter time.Duration}`, answered 429 with `Retry-After`. Agent:
  `transport.RetryAfterError{After time.Duration}`.
- [ ] **Step 1: Write the failing tests.**
  - Suspended: pages redirect to `/account?suspended=<slug>`, actions and MCP calls are refused, enroll and all
    `/v1/agent/*` and snapshot calls get 403 "this organization is suspended". The person's other organizations still
    work. A non-member still sees "not found".
  - A second push for the same agent and server within 10 seconds gets 429. One agent pushing for three servers at
    once is fine.
  - **Review Focus 3:** the agent, given 429 with `Retry-After: 7`, pushes again after 7 seconds, once, and then
    returns to its interval. A missing or over-60-second value waits 60.
- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement**, using `agent_hosts.last_collected_at`. `docs/HOSTING.md` gives the exact SQL to suspend
  and restore an organization, and to disable an account and delete its sessions.
- [ ] **Step 4: Run** both Go modules and the web test. Expected: PASS.
- [ ] **Step 5: Commit** `feat(server): suspend organizations and space out pushes`

### Task 28: Fair image scans

**Files:**

- Modify: `server/internal/jobs/imagesbom.go`, `server/internal/store/imagesbom_fetch.go`
- Test: `server/internal/jobs/imagescan_integration_test.go`

**Interfaces:**

- Produces: `ImageScanArgs.WorkspaceID string`, not part of uniqueness. `scanPriority(pending int) int`: 1 below 10
  waiting scans for that organization, 2 below 20, 3 below 30, else 4.
- [ ] **Step 1: Write the failing test.** `TestScansTakeTurns`: alpha queues 100 scans, then bravo queues 3. With one
  worker, all of bravo's run before alpha's 14th. Table test for `scanPriority` at 0, 9, 10, 19, 20, 29, 30.
- [ ] **Step 2: Run** go test `internal/jobs 'ScansTakeTurns|ScanPriority'`. Expected: FAIL.
- [ ] **Step 3: Implement** with River job priorities, counting the organization's unfinished `image_scan` jobs when
  inserting. An image several organizations report counts toward the one with the fewest waiting.
- [ ] **Step 4: Run** `go test ./...`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(server): take turns between organizations when scanning images`
- [ ] **Step 6: Open PR 8a.**

---

## PR 8b: Hosted mode

Branch `hosted-mode`.

### Task 29: `SW_HOSTED`

**Files:**

- Create: `apps/web/src/instrumentation.ts`, `server/migrations/0037_open_signups.{up,down}.sql`
- Modify: `lib/settings.ts`, `lib/auth.ts`, `lib/viewer.ts`, `app/signup/*`, `app/login/*`,
  `lib/organizations/{manage,membership,invitations,accounts}.ts`, `[org]/settings/members/*`,
  `server/cmd/worker/main.go`, compose files, `deploy/.env.example`
- Test: `apps/web/test/integration/hosted.integration.ts`, `lib/settings.test.ts`, worker configuration test

**Interfaces:**

- Produces: `isHosted(): boolean`; `startupProblems(env): string[]`; `ownerLimit(): number | null` (3 when hosted);
  `newOrganizationHostLimit(): number | null` (5 when hosted); `assertMayOwnAnother(db, userId): Promise<void>`,
  throwing `OwnerLimitError`; `users.open_signup_at timestamptz` null.
- [ ] **Step 1: Write the failing tests.**
  - Hosted won't start without SMTP, `SW_SECRETS_KEY` or `SW_TRUSTED_PROXIES`, or with
    `SW_NOTIFY_ALLOW_PRIVATE_NETWORKS` on. It prints each problem and exits non-zero. The worker does the same for the
    last and the key. Self-hosted starts with none of them.
  - Sign-up needs only email and password, joins no organization, sets `open_signup_at`, and leads through
    verification to `/new`. Every page, action and MCP call refuses an unverified person. An existing unverified
    person, even with an open session, is asked to verify.
  - **Review Focus 5:** signing up with an existing address gives the same page and status as a new one, creates no
    account, and emails that address.
  - A fourth owned organization is refused when creating, accepting an owner invitation, or being made owner. Four
    creations at once leave three. Membership in ten others doesn't count.
  - A new organization has `host_limit` 5. Turning hosted on leaves existing organizations at null.
  - Creating, resetting, disabling and deleting others' accounts is refused on hosted, by action and not only hidden. So
    is adding an existing account by username or email: hosted people join only by accepting an invitation.
  - Hosted sign-in and sign-up ask for an email and never a username. Self-hosted accepts either to sign in.
  - With `SW_HOSTED` off, all earlier suites pass unchanged.
- [ ] **Step 2: Run** web integration `hosted`. Expected: FAIL.
- [ ] **Step 3: Implement.** `assertMayOwnAnother` uses `lockOwner`, so counting and inserting can't race. Everything
  that makes an owner calls it: `createOrganization`, `changeRole`, `addExistingAccount`, `acceptInvitation`. The
  email to an existing address is the reset-password template. Better Auth requires a name, so
  sign-up uses the part of the email before the `@`, and people can change it in `/account`.
- [ ] **Step 4: Run** all of `test:integration`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): add hosted mode`

### Task 30: Unverified accounts, and the final check

**Files:**

- Create: `server/internal/store/accounts.go`
- Modify: `server/internal/jobs/maintenance.go`, `tenancy/cases.ts`, `.github/workflows/ci.yml`
- Test: `server/internal/jobs/maintenance_integration_test.go`

**Interfaces:**

- Produces: `(*Store).DeleteUnverifiedSignups(ctx, olderThan time.Duration) (int64, error)`, run daily by the worker
  only when hosted, with 7 days.
- [ ] **Step 1: Write the failing test.** Deleted: an open sign-up, unverified, 8 days old. Kept: the same at 6 days,
  a verified one, one with a membership, and an old unverified account without `open_signup_at`. With hosted off the
  job isn't scheduled.
- [ ] **Step 2: Run** go test `internal/jobs UnverifiedSignups`. Expected: FAIL.
- [ ] **Step 3: Implement.** Run it again, expect PASS.
- [ ] **Step 4: Run the tenancy suite in both modes** in CI, with `SW_HOSTED` off and on. Expected: PASS in both, with
  no page, action, route or tool uncovered.
- [ ] **Step 5: Walk through hosted by hand** with a local SMTP catcher: sign up, verify, create an organization, add
  five servers, see the sixth refused, invite a second person, connect Claude Code to one organization, switch, leave.
- [ ] **Step 6: Commit** `feat(server): delete unverified sign-ups after 7 days`
- [ ] **Step 7: Open PR 8b.** Run `/security-review` on it before merging.

---

## PR 9: Website and docs

Branch `hosted-docs`.

### Task 31: Landing page

**Files:**

- Modify: `app/page.tsx` and its components, `app/layout.tsx` (title and description)
- Test: `apps/web/src/app/landing.test.tsx`
- [ ] **Step 1: Write the failing test.** Hosted: a sign-up button to `/signup`, both options listed, "Free, 5 servers
  per organization" and "Free, unlimited servers", and "Your host data stays on infrastructure you control" only in
  the self-hosted option. Self-hosted: no sign-up button once an account exists, as today.
- [ ] **Step 2: Run** it. Expected: FAIL. **Step 3: Implement**, reading `isHosted()` per request. **Step 4: Run** it,
  expect PASS, and check both modes in a browser at phone and desktop widths.
- [ ] **Step 5: Commit** `feat(web): offer hosted and self-hosted on the landing page`

### Task 32: Documentation

**Files:**

- Modify: `docs/{MEMBERS,MCP,ARCHITECTURE,HOSTING}.md`,
  `docs/decisions/{single-user-tenancy,auth-self-hosted,email-notifier-smtp}.md`,
  `apps/docs/content/docs/core/{members,claude-code,configuration,hosts,install-agent,install-platform,reverse-proxy,notification-channels,troubleshooting,upgrade}.mdx`
- Create: `apps/docs/content/docs/core/{organizations,hosted}.mdx`, added to `meta.json`
- [ ] **Step 1: Write them.** `configuration.mdx` lists every new variable with its default: `SW_HOSTED`,
  `SW_MULTIPLE_ORGANIZATIONS`, the six `SW_SMTP_*`, `SW_SECRETS_KEY`, `SW_SECRETS_KEY_PREVIOUS`, `SW_TRUSTED_PROXIES`,
  `SW_MIN_PUSH_INTERVAL`. `upgrade.mdx` says admins become owners, addresses change and old `/dashboard` links
  redirect, and agents need upgrading for upload limits. `docs/HOSTING.md` adds the launch list: terms, privacy
  policy, abuse contact, tested backups, SMTP provider and sending domain.
- [ ] **Step 2: Check.** `git grep -nE "one shared workspace|/dashboard/"` over `docs` and `apps/docs` finds only text
  about the redirect or history. Every `SW_` name in the code's new settings is in `configuration.mdx`. `hk check
  --all` and the docs build pass.
- [ ] **Step 3: Commit** `docs(docs): document organizations and the hosted version`
- [ ] **Step 4: Open PR 9.**

---

## Not part of this plan

Issues #66 (joining in the browser) and #68 (social login, SSO, two-factor, teams, custom roles, moving servers),
billing, cheaper scans, and the non-code launch items above. Turning `SW_HOSTED` on for the real instance is the
owner's decision after PR 8b.
