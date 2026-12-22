# limpet.sh

## Tooling and git hooks

Dev tools are pinned in `mise.toml` (Go, golangci-lint, hk, rumdl, yamlfmt, hadolint, zizmor).
One-time setup per machine: `brew install mise`, then `mise trust && mise install` in the repo. Installing also runs
`hk install --mise`, which writes the git hooks (shared by every worktree).

- **pre-commit** (`hk.pkl`) fixes staged files: whitespace, newlines, YAML, Markdown, Dockerfiles, workflows,
  `go mod tidy` and `golangci-lint --fix` (per module: `server/`, `agent/`). If it rewrites files, review them,
  re-stage, and commit again.
- **commit-msg** enforces [Conventional Commits](https://www.conventionalcommits.org/):
  `type(scope): summary`, e.g. `fix(server): …`, `feat(agent): …`, `chore: …`. Use the area (`server`, `agent`,
  `web`, `docs`) as the scope.
- Never bypass the hooks with `--no-verify`.
- Before opening a PR run `hk check --all`.

## Branch names

Name branches `type/short-summary`, with the same types as commits: `feat/host-tags`, `fix/177-reboot-status` (issue
number first if there is one), `chore/setup-renovate`. Never prefix a branch with a username (`pippinmole/...`) or keep
a generated name (`whelk`). If the worktree you start in has such a branch, rename it before the first push:
`git branch -m type/short-summary`. Only `scripts/release.sh` and Renovate name their own branches.

## Lint rules

`.golangci.yml` is strict (gosec, revive, gocritic, errorlint, staticcheck, ...). Fix findings rather than
silencing them; a `//nolint` must name the linter and give a reason (`//nolint:gosec // why`), which
`nolintlint` enforces. Spelling is US English (misspell).

## CI

Before pushing, verify locally: `go vet ./...` and `go test ./...` in `server/` and
`agent/` (integration tests: `-tags integration` with `LIMPET_TEST_DATABASE_URL` pointing at a migrated, throwaway
database), plus `bun run typecheck`, `lint`, `format:check`, `test` and `build` from the repo root.

## Layout

A Turborepo + Bun workspace: the Next.js dashboard is `apps/web` (package `web`), shared JS packages go in
`packages/`, one `bun.lock` at the root. `server/` and `agent/` are Go modules outside the JS workspace. The web
image builds from the repo root: `docker build -f apps/web/Dockerfile .`. `apps/docs` (package `docs`) is the Fumadocs
documentation site; its pages are MDX files in `apps/docs/content/docs/core/`, and `apps/docs/README.md` says how to
add one. `install/` holds the POSIX `sh` install
scripts (`platform.sh`, `agent.sh`) and their tests in `install/test/`. They pin no version: without `--version` they
install the latest GitHub release. The pins elsewhere are kept in step by `scripts/check-version-pins.sh`.
