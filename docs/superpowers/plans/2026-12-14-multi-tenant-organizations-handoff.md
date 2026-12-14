# Organizations handoff after PR 2

Start with the [implementation plan](2026-12-13-multi-tenant-organizations.md) and
[approved design](../specs/2026-12-13-multi-tenant-organizations-design.md).
PRs 1 and 2 cover Tasks 1–10. Start PR 3 at Task 11.

## Stack and next step

| Work | Branch | Base | Pull request |
| --- | --- | --- | --- |
| Tasks 1–4, memberships | `organizations-memberships` | `main` | [#69](https://github.com/pippinmole/upkeep.sh/pull/69) |
| Tasks 5–10, organization addresses | `organization-addresses` | `organizations-memberships` | [#70](https://github.com/pippinmole/upkeep.sh/pull/70) |

1. Run `git status -sb` and leave the user's unrelated `mise.lock` edits alone. The local
   `organization-mcp` branch already exists above `organization-addresses`. Switch to it with
   `git switch organization-mcp`. Keep the existing stack and merge bottom-up.
2. Follow `CLAUDE.md`, `apps/web/AGENTS.md`, and the plan's global constraints. **Work sequentially in
   this session without subagents or delegation.** Read Tasks 11–13 together, then implement, test and
   commit each task before starting the next. Start with Task 11, then Task 12, then Task 13.
3. Start from the clean PR 3 branch. Earlier drafts of the migration and tests are saved separately in
   a local stash (`f5a758f`). Leave it aside. Both disposable databases are back at 0031.
   Stop after PR 3.

## What PR 3 needs to change

- Migration 0032 must bind API tokens, consents and refresh tokens to organizations.
  PR 2 restricts credential listings and revocation through the credential owner's membership. That only works
  while users have one organization. Replace this temporary scope before enabling multiple organizations.
- Check `apps/web/src/lib/viewer.ts` for `viewerForOnlyMembership`. Replace both MCP callers and remove the helper.
  Scope revocation and member removal to the selected organization. Prove that access and refresh tokens keep
  their organization, including two simultaneous browser consent flows for different organizations.
- Extend `apps/web/test/integration/tenancy/` and `tenancy.integration.ts`. The inventory includes
  `mcpTools()` for Task 13. Classify new OAuth pages and actions and test them through the real flow.
  Keep test data markers separate from the signed-in user's identity. Check the search cache in
  `use-global-search.ts` by PR 4 so switching organizations cannot display old results.
- Do not enable multiple organization creation or hosted sign-up in PR 3.

## Local verification

- Use `export MISE_ACTIVATE_AGGRESSIVE=1` and `mise exec --` for pinned tools. Keep hooks enabled.
- This worktree used the disposable Postgres container `upkeep-saithe-test-pg` on `127.0.0.1:55432`,
  with separate databases `upkeep_ci` for Go and `upkeep_web` for web, both migrated to 0031.
  Use `SW_TEST_DATABASE_URL` for the relevant database. From `server/`, run
  `DATABASE_URL="$SW_TEST_DATABASE_URL" mise exec -- go run ./cmd/migrate` on disposable databases only.
- Build from the repository root before running `bun run --cwd apps/web test:integration`. The tests launch
  the standalone app. Use `bun run test` for the web unit suite so Bun isolates module mocks across files.
  Keep the harness secret consistent across runs on a reused database. A different build placeholder
  passed through to tests prevents Better Auth from decrypting existing signing keys.
- Run Go vet and tests in both modules, plus `go test -tags integration -p 1 -count=1 ./...` in `server/`.
  Run the root Bun typecheck, lint, format:check, test, and build commands and `hk check --all`.
  The latter reported existing YAML formatting problems outside PR 2. Check the branch separately with
  `hk check --from-ref organization-addresses` when working on PR 3.

## PR 2 decisions and evidence

- Migration 0031 cannot establish the publisher of old image package lists. It keeps eligible lists private
  on single-organization installs and discards other legacy attestations for refetch. Server scans remain shared.
- The tenancy suite caught both a removed workspace predicate and an untested page. Both deliberate changes
  were restored. The management suite checks Postgres for newly added functions.
- Browser checks confirmed that an administrator demoted after opening a dialog cannot enable, disable or
  delete another account. Email fixtures require CRLF for byte comparison and have a targeted whitespace exception.

## OAuth test setup

When seeding an OAuth client directly for the HTTP tests, link it to the MCP resource in
`oauth_client_resources`. Without that link the provider returns `invalid_target` before reaching consent.
