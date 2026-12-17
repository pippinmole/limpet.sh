# PR 5 execution brief — Account emails and self-service accounts

## Assignment

Implement Tasks 16–19 in order on branch `account-emails`. Write the failing tests for each task, verify the
expected failure, implement, rerun, then commit before moving on. Open PR 5 against `organization-switcher`,
verify the stack and monitor CI. Stop before PR 6. Work in this session without delegating. Do not merge.

This brief contains the scope and acceptance criteria. For conflicts, consult only the relevant section of the
[plan](2026-12-13-multi-tenant-organizations.md#pr-5-account-emails) or the
[approved design](../specs/2026-12-13-multi-tenant-organizations-design.md#email).
Read `CLAUDE.md` and `apps/web/AGENTS.md` first. Paths beginning with `src/` or `test/` below are under
`apps/web/`. Run shell blocks at the repository root unless they change directory.
Keep the exports below in scope across commands. If the shell is fresh, repeat the exports only.
For a short context window, load one task at a time and use the commit log to track completion.

### Starting state

- Stack #71 ends at [PR #73](https://github.com/pippinmole/upkeep.sh/pull/73), `organization-switcher`
  at `09e94f6`. All ten CI checks passed. PR 4 added organization settings, switcher and scoped search.
- Preserve the user's `mise.lock`, stashes, ignored env files and running dev services. Stage explicit paths.
  Keep hooks enabled. This handoff is planning material. Leave it outside the implementation commits.
- Use Bun workspaces, one root `bun.lock`, Next 16.3.6 and Better Auth **1.7.7** with all its plugins pinned
  in lockstep. Keep `nextCookies()` last. Never edit installed dependencies. Read the local Next guides under
  `apps/web/node_modules/next/dist/docs/01-app/`, especially `01-getting-started/07-mutating-data.md` and
  `03-api-reference/04-functions/after.md`.
- Existing schema at 0032 supports this work. Avoid schema changes unless a demonstrated need arises.
  Keep `workspace` in SQL, “organization” in UI. Use US English and existing forms, dialogs and table components.

```sh
export MISE_ACTIVATE_AGGRESSIVE=1
git status -sb
gh stack view
git branch --list account-emails
# Fresh start only. On resumption switch to the existing branch and inspect its commits.
git switch organization-switcher
gh stack add account-emails
mise exec -- bun install --frozen-lockfile
```

### Scope boundaries

Self-hosted installs must still work with no SMTP. Keep first-account bootstrap, administrator-created accounts,
temporary-password enforcement, disabled accounts, organization roles and MCP authorization working. Verification
remains optional for login. Implement the invitation **template only**. Defer invitation workflows, hosted mode,
public sign-up, quotas, bulk verification, new rate-limit infrastructure and agent upgrades to later PRs.
Account mail is sent by Next.js using install-wide settings. Leave the Go worker, report templates and
per-channel notification credentials alone.

## Test setup

Use only disposable Postgres on loopback port 55432. These are local test credentials. Confirm the container
`upkeep-saithe-test-pg` and both schemas before testing. Never migrate, reset or run fixtures on dev port 5432.
Keep the same web test secret used by the harness. Do not generate `.env.local`, replace `BETTER_AUTH_SECRET`,
copy Docker build placeholders into tests, or clear signing keys. The running dashboard uses `apps/web/.env`.

```sh
export WEB_DB='postgres://ci:ci@127.0.0.1:55432/upkeep_web_isolate?sslmode=disable'
export GO_DB='postgres://ci:ci@127.0.0.1:55432/upkeep_ci?sslmode=disable'
docker ps --filter name=upkeep-saithe-test-pg
for db in upkeep_web_isolate upkeep_ci; do
  docker exec upkeep-saithe-test-pg psql -U ci -d "$db" -c 'SELECT version, dirty FROM schema_migrations'
done
# Only if a verified disposable database needs migration, run this with its URL.
# (cd server && DATABASE_URL="$WEB_DB" mise exec -- go run ./cmd/migrate)
```

- Read `test/integration/{harness,app-server,mcp-connect.integration}.ts`. Import the harness before dynamically
  importing application modules. Reuse its users, memberships, sessions and cleanup. Rebuild from the root
  before testing the standalone server after source changes. The server serves the last build.
- For action tests, mock the mail boundary before importing auth. Capture recipient, kind and URL **in memory**.
  For HTTP tests, module mocks do not cross into the standalone child. Pass test-only env overrides to that
  process and use a loopback SMTP catcher on a free port, no auth, security `none`. Await captured mail with
  a bounded timeout because delivery runs after the response. Close servers and clean up even on failure.
  Do not add a production mail capture endpoint or send external mail.
- The existing `dev/smtp/compose.yaml` requires credentials without TLS. Use a separate unauthenticated local
  catcher or a test fixture instead of weakening the SMTP policy. CI must not require a manually started service.
- After each new global page/action, update the explicit inventories in `test/integration/tenancy.integration.ts`
  and test its authorization. Avoid blanket exclusions. All four new route names are already reserved in
  `src/lib/organizations/slug.ts`. Keep the tenancy and server-action checks green.

## Task 16 — Shared email templates

**Commit** `feat(web): add account email templates`

1. Mirror `packages/ui` for a private ESM workspace with package scripts, tsconfig, README and a root export.
   Add `@upkeep/emails` as a workspace dependency of web. Match the installed React and React Email versions
   in `apps/web/package.json`. Update the root lockfile with Bun. Use `src/emails/report.tsx` and
   `src/emails/render-report.ts` for visual and rendering conventions. Keep the package independent of web.
2. In `packages/emails/src/`, create `layout.tsx`, one TSX file per kind, `render.ts` and `render.test.ts`.
   Export this public API.

```ts
export type AccountEmail =
  | { kind: "verify-email"; url: string }
  | { kind: "reset-password"; url: string }
  | { kind: "invitation"; url: string; organization: string; inviter: string; role: "owner" | "admin" | "member" }
  | { kind: "password-changed"; resetUrl: string }
  | { kind: "email-changed"; newEmail: string };

export declare function renderEmail(
  message: AccountEmail,
): Promise<{ subject: string; html: string; text: string }>;
```

| Kind | Exact subject |
| --- | --- |
| verify-email | Verify your email address |
| reset-password | Reset your upkeep.sh password |
| invitation | Join {organization} on upkeep.sh |
| password-changed | Your upkeep.sh password was changed |
| email-changed | Your upkeep.sh email address was changed |

3. Test all five exact subjects, nonempty HTML and plain text, full unbroken URLs including query strings where
   present, and the new address in both email-change bodies. Include inviter, organization and role in invitations.
   Test `<b>x</b>\r\nBcc: a@b.c` as an organization name. Escape dynamic HTML and remove CR/LF from subject data.
4. Check `apps/web/next.config.ts` and `apps/web/Dockerfile`. Include the package in transpilation as needed.
   Docker uses `turbo prune web --docker` and a frozen install. Prefer the workspace dependency graph over manual
   copies. The image must build from the repo root. Recheck after Task 18 actually imports the mailer.

```sh
(cd packages/emails && mise exec -- bun test)
mise exec -- bun run typecheck
docker build -f apps/web/Dockerfile .
```

## Task 17 — Install-wide SMTP

**Commit** `feat(web): send account emails over SMTP`

1. Add Nodemailer and its types to web. Create `src/lib/email.ts` and `email.test.ts`. Export
   `smtpConfig(env): SmtpConfig | null`, `emailConfigured(): boolean` and
   `sendAccountEmail(to: string, message: AccountEmail): void`. Keep parsing pure and transport server-only.
2. Implement and test this configuration. Treat blank optional Compose values as absent. Reject invalid enabled
   configurations with a useful variable name and no secret values.

| Variable | Rule |
| --- | --- |
| SW_SMTP_HOST | Missing or blank disables mail and returns null |
| SW_SMTP_PORT | Default 587, integer 1–65535 |
| SW_SMTP_SECURITY | Default starttls. Reject unknown values |
| SW_SMTP_USERNAME and SW_SMTP_PASSWORD | Optional pair. Reject partial pairs and credentials with none |
| SW_SMTP_FROM | Required valid single sender when enabled. Reject header injection |

| Security | Nodemailer settings |
| --- | --- |
| starttls | secure false, requireTLS true |
| tls | secure true |
| none | secure false, ignoreTLS true, no auth |

3. Use `after()` from `next/server` to render and send. The caller returns immediately. Catch failures inside
   the scheduled work. Log a safe event and message kind only. Never log raw errors, tokens, URLs, credentials
   or message bodies. Mock the scheduler and transport. Test disabled mode, invalid settings, defaults, TLS,
   a delayed send and a rejection containing a secret URL. Keep certificate verification enabled.
4. Pass all six settings to the web service in `docker-compose.yml` and `deploy/docker-compose.yml`. Document
   them in `.env.example`, `apps/web/.env.example`, `deploy/.env.example` and clarify the separate mail paths
   in `docs/decisions/email-notifier-smtp.md`. Turbo already passes `SW_*`. Avoid exposing secrets to clients.

```sh
(cd apps/web && mise exec -- bun test ./src/lib/email.test.ts)
mise exec -- bun run typecheck
```

## Task 18 — Login, verification and password recovery

**Commit** `feat(web): verify email addresses and reset passwords`

1. Start with `test/integration/account-email.integration.ts` and `src/app/login/actions.test.ts`. Use real
   Better Auth and Postgres for token and session behavior. Read the pinned implementation in
   `apps/web/node_modules/better-auth/dist/api/routes/{password,email-verification,update-user}.mjs`.
   Keep the mappings, hooks, bcrypt and disabled routes in `src/lib/auth.ts`.
2. Add `src/app/{forgot-password,reset-password,verify-email}/{page.tsx,actions.ts}` and forms as needed.
   Reuse `src/app/login/auth-shell.tsx`. Update login page, form and action. Accept username or normalized
   lowercase email. Route to `signInUsername` or `signInEmail` respectively. Preserve both normal landing and
   signed OAuth continuation, including the matching synthetic request path, headers, cookies, error Responses
   and thrown errors. Give both credential failures the same wording.
3. Wire `sendResetPassword`, `resetPasswordTokenExpiresIn: 3600`, `revokeSessionsOnPasswordReset: true`,
   `onPasswordReset` and `emailVerification.sendVerificationEmail`. Export a server helper
   `requestVerification(account: Account): Promise<void>`. Use the current enabled account's address for resend.
   Build absolute app links with `appBaseUrl()` and the provider's token via URL APIs. Ignore request Host,
   forwarded host and user-provided redirect destinations. Use the provider for token validation and consumption.
4. Ensure no unauthenticated alternate API route can skip the intended checks. Review `disabledPaths` and
   `src/app/api/auth/[...all]/route.ts`. Test both the app actions and relevant direct HTTP routes. Preserve
   the existing OAuth endpoints and sign-in restrictions. Avoid exposing tokens in diagnostics.
5. Prove these cases before committing.

- Known and unknown emails get the same forgot-password status and visible response. Only the known account
  gets a reset link. No SMTP means no login reset link and an administrator-help message at `/forgot-password`.
- Reset succeeds once, expires after one hour and rejects invalid links. Expire a seeded verification row
  in the test instead of sleeping. Check the old password fails, the new one works, every prior session is
  invalid, `must_change_password` clears and exactly one password-changed notice links to `/forgot-password`.
  A disabled account stays disabled and cannot sign in. Keep administrator-set temporary passwords distinct.
- Opening the verification link sets `email_verified`. Reusing it shows “already verified”. In the pinned
  provider, a successful ordinary verification with `user: null` means it was already verified. Expired or
  invalid tokens get an actionable error. Neither login method requires prior verification.
- Sign in by username, email and mixed-case email. Check OAuth continuation for both methods. Assert the link
  origin is the configured base even with an unrelated request host. Regress the PR 3 OAuth flow.

```sh
mise exec -- bun run build
(cd apps/web && SW_TEST_DATABASE_URL="$WEB_DB" mise exec -- bun test ./test/integration/account-email.integration.ts)
(cd apps/web && mise exec -- bun test ./src/app/login/actions.test.ts)
(cd apps/web && SW_TEST_DATABASE_URL="$WEB_DB" mise exec -- bun test ./test/integration/mcp-connect.integration.ts)
```

## Task 19 — Account page and deletion

**Commit** `feat(web): add the account page`

1. Write `test/integration/account.integration.ts`. Create `src/app/account/` with `page.tsx`, `actions.ts`,
   `profile-form.tsx`, `email-form.tsx`, `organizations-list.tsx` and `delete-account-dialog.tsx`. Link from
   `src/components/layout/nav-user.tsx`. Show editable display name, email and verification status, resend
   when available, password-change link, organization names and roles, Leave and account deletion.
   People with zero memberships must still be able to access their account.
2. Use `requireAccount()` on the page and each private action. Derive identity from the session. Recheck the
   current password server-side for email changes and deletion. Never accept a posted user ID. Reuse
   `getOrganizationsFor`, `viewerForMembership`, `leaveOrganization` and the existing last-owner checks.
   Validate the targeted membership each time. Revalidate stale UI and use existing landing logic after leave.
3. With SMTP, keep the old address until the new address is verified. Then mark the new address verified and
   send the old address exactly one email-changed notice. Test both verified and unverified starting addresses,
   wrong passwords, duplicates, expired links and a link opened under another account. Capture the old address
   before the update. In 1.7.7, `sendChangeEmailConfirmation` requests an additional approval from the old
   address. It is different from the required after-change notice. `afterEmailVerification` receives the updated
   user. One approach is to capture the signed-in account's original address at request time, bind the pending
   change to its immutable user ID and both addresses, then compare the persisted address on completion.
   Do not trust an address supplied as a callback query parameter or an unverified token payload.
   Test a stale confirmation after the account address has changed again.
4. Without SMTP, change the address immediately, normalize it and set `email_verified = false`, even if the
   previous address was verified. Better Auth's `updateEmailWithoutVerification` only covers an unverified
   starting address. Handle the verified case explicitly and refresh session/UI state. Keep direct mutation
   endpoints from bypassing the password and owner checks. Test the ordinary change-password path and send
   the password-changed security notice on successful self-service password changes when configured.
5. Implement in `src/lib/organizations/accounts.ts` with this contract.

```ts
export declare function deleteOwnAccount(db: Db, account: Account): Promise<
  { ok: true } | { ok: false; error: string; solelyOwned: string[] }
>
```

6. Use one checked-out connection via `withConnection`. Follow `changeAccount` and
   `src/lib/organizations/transaction.ts`. Lock the user first, enumerate affected workspaces, lock workspace
   and membership rows in stable order, then reread ownership. Refuse atomically and return every organization
   name where no other enabled owner remains. A disabled co-owner does not count. Test concurrent attempts
   by two owners. Retain the richer failure result even if a shared transaction helper narrows its type.
7. On success delete only the authenticated user. Verify sessions, credentials, memberships, consents, OAuth
   tokens and API tokens are gone. Enrolled agents and organization data survive. Clear the session cookie and
   redirect to sign-in. Test a forged target, stale membership, zero memberships and wrong password.

```sh
mise exec -- bun run build
(cd apps/web && SW_TEST_DATABASE_URL="$WEB_DB" mise exec -- bun test ./test/integration/account.integration.ts)
(cd apps/web && SW_TEST_DATABASE_URL="$WEB_DB" mise exec -- bun test ./test/integration/tenancy.integration.ts)
```

## Release checklist

Run sequentially. If a command fails, diagnose and rerun it. Do not commit unrelated hook fixes. Existing
repository-wide YAML formatting failures were present on PR 4. Compare them with the branch check.

```sh
mise exec -- bun install --frozen-lockfile
mise exec -- bun run typecheck
mise exec -- bun run lint
mise exec -- bun run format:check
mise exec -- bun run test
mise exec -- bun run build
SW_TEST_DATABASE_URL="$WEB_DB" mise exec -- bun run --cwd apps/web test:integration
docker build -f apps/web/Dockerfile .
(cd agent && mise exec -- go vet ./... && mise exec -- go test ./...)
(cd server && mise exec -- go vet ./... && mise exec -- go test ./...)
(cd server && SW_TEST_DATABASE_URL="$GO_DB" mise exec -- go test -tags integration -p 1 -count=1 ./...)
mise exec -- hk check --all
mise exec -- hk check --from-ref organization-switcher
git diff --check organization-switcher...HEAD
git diff --stat organization-switcher...HEAD
git status -sb
gh stack view
```

Smoke-test both SMTP modes on isolated ports with dummy accounts. Check the actual rendered links, login,
forgot/reset, verification, account editing, Leave and blocked deletion. Do not include tokens in screenshots
or the PR. Clean up only test resources you started. Confirm the diff contains the intended four commits.

Run `gh stack submit --auto`. Confirm the new PR targets `organization-switcher` and the earlier PRs are intact.
Use `gh pr edit` to set a descriptive title and body covering configuration, behavior without SMTP, tests and
any remaining caveats. Mark the new PR ready once verified. Monitor `gh pr checks --watch`, fix branch-specific
failures, and report the PR URL, commit IDs, test results and any unresolved issues. Stop at PR 5.
