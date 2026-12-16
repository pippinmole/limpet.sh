---
name: start-dev
description: Starts the limpet local dev environment (Postgres + API in Docker, Next.js dev servers for web and docs natively) and/or spins up a real test agent against it, on Windows (via WSL2) or macOS (via a real-Ubuntu Docker image). Use this whenever the user asks to start/run/spin up the dev environment or dev stack for this project, wants to test the agent locally, register/enroll a test agent, verify a change to the agent or ingest pipeline end-to-end, or debug why a host isn't reporting in — even if they just say "fire up the dev environment" or "let's test this agent change" without naming Docker, WSL, or any script directly.
---

# start-dev

Two independent jobs, use either or both depending on what's asked:

1. **Start the dev stack** — Postgres, migrations (the server image's `/migrate`, applying `server/migrations/`), and
   the Go API in Docker; the Next.js dev servers for web and docs natively on the host.
2. **Run a real test agent** against that stack, cross-platform (Windows via WSL2, macOS via Docker).

Both are backed by scripts in `scripts/` — read them before running if you want the exact commands, but the summaries
below are enough to drive them correctly. Run all scripts from Bash (Git Bash on Windows, the normal shell on macOS)
from anywhere — each script acts on the worktree it is in.

## 1. Starting the dev stack

```text
bash .claude/skills/start-dev/scripts/up.sh
```

Give the Bash call a 600000 ms timeout: the first build in a worktree takes a few minutes, later runs a few seconds. The
script starts everything, runs the health checks, prints the URLs and exits, leaving the web and docs servers running in
the background.

**Trust its result.** `READY` and exit code 0 mean the API, the main web pages, sign-in's backend, the docs site and the
worker were all checked, so don't follow up with your own `curl` or `docker ps`; just pass on the URLs it printed. On a
failure it prints which check failed with the end of that service's log, and exits 1.

| Script | What it does |
| --- | --- |
| `up.sh [--no-web]` | Start or update the stack, then check it. Run it again after changing `server/`: it rebuilds the images and keeps running web and docs servers. `--no-web` is Postgres, API and worker only, enough for a test agent |
| `check.sh [--no-web]` | Only the health checks, for "is it still up?" |
| `down.sh [--volumes]` | Stop this worktree's stack. `--volumes` also deletes its database and images |
| `compose.sh <args>` | `docker compose` for this worktree's stack, e.g. `compose.sh logs --tail 50 worker` |

The dev servers' output is in `.dev/web.log` and `.dev/docs.log`.

### Stopping and cleaning up

One call, then report the line it prints:

- "Shut down", "stop it": `down.sh`. The database is kept.
- "Clean up", "tear down", "remove it", or the worktree is going away: `down.sh --volumes`.

Asking to clean up is the go-ahead to delete the database, and a worktree's database is throwaway. Don't count rows, list
volumes or look for leftovers first or afterwards: the script only touches this worktree's stack, exits 1 if something
fails, and refuses `--volumes` in the main checkout. If it refuses, tell the user instead of working around it.

### One stack per worktree

The main checkout uses the Compose project `limpet-sh-dev` with web on port 3000, docs on 3002, API on 8080 and
Postgres on 5432. Each linked worktree gets its own project, database, auth secret, session cookie name and random free
ports. The ports are picked on the first run and kept in `.dev/env` (gitignored), so URLs stay the same. If another
program has since taken one, `up.sh` names it and stops instead of moving.

- **Never assume a port**, and never run `docker compose -f docker-compose.dev.yml` directly in a worktree: that acts on
  the main checkout's stack. Use `compose.sh`.
- A new worktree has an empty database. The first account is created at `/signup`.
- Each new database makes the worker download about 870 MB of advisory data, which also takes space on Docker's disk. If
  vulnerabilities don't matter for the task, set `LIMPET_FEED_SYNC_ENABLED=false`: in the shell for one run, or in
  `.dev/env` to keep it.
- Before a worktree is removed, run `down.sh --volumes` in it, or its containers and database stay behind.

`up.sh` also writes `apps/web/.env.local`: it creates it from `.env.example` with a fresh `BETTER_AUTH_SECRET`, and in an
existing one only updates the ports of local URLs and the cookie prefix.

**Why `web` isn't started in Docker**: it used to be, but Turbopack's dev filesystem cache
(`experimental.turbopackFileSystemCacheForDev`, on by default since Next 16.1) was found to serve stale compiled output
indefinitely — surviving even a full dev-server restart — both under a Docker bind mount and running natively. It's now
disabled in `apps/web/next.config.ts` with a comment explaining why; don't re-enable it without first confirming edits
still hot-reload. Because of this history, `web` was also removed entirely from `docker-compose.dev.yml` in favor of
running it natively, which sidesteps a *separate*, since-superseded theory about Docker bind-mount file watching that
turned out not to be the real cause. If you're asked to "just run it in Docker like before," push back gently and point
at this — it was tried and is why things are the way they are now, not an oversight.

## 2. Running a test agent

The real agent (`agent/`) is a small Go binary that expects to run either as a container with the real host's filesystem
bind-mounted at `/host` (production shape, see `agent/docker-compose.example.yml`), or — for this local-testing purpose
— against some filesystem that genuinely has `/etc/os-release` and a dpkg database, symlinked to `/host`. Neither
Windows nor a bare macOS Docker Desktop VM has that natively, so the two platforms take different but parallel
approaches:

**Windows** — via WSL2, which has a real Ubuntu/Debian filesystem to test against:

```text
bash .claude/skills/start-dev/scripts/test-agent-windows.sh [wsl-distro-name] [interval]
```

Defaults: distro `Ubuntu` (check installed distros with `wsl -l -v` if the user has a different one — it must be
Debian/Ubuntu-family for the package collector to find anything), interval `30s` (short, for fast test feedback — real
deployments use something like `15m`).

This builds the agent image fresh (so it picks up local source changes), extracts the static binary, copies it into WSL,
ensures a `/host -> /` symlink exists there (one-time per distro, the script checks first), mints a fresh one-time
enrollment token by inserting directly into the `enrollment_tokens` table — this is not a workaround or a bypass, it's
the literal same `INSERT` that `apps/web/src/app/dashboard/actions.ts`'s `createEnrollmentToken()` runs server-side when
someone clicks "Register agent" in the dashboard — and runs the agent binary against this worktree's API.

**macOS** (or any Docker host, including native Linux) — via a dedicated Docker image built from a real `ubuntu:22.04`
base instead of the production `agent/Dockerfile`'s `FROM scratch`:

```text
bash .claude/skills/start-dev/scripts/test-agent-mac.sh [interval]
```

`scripts/test-agent.Dockerfile` builds the agent binary the same way the production Dockerfile does, but lands it in a
real Ubuntu image with a baked-in `/host -> /` symlink — so the container has its own genuine dpkg database and
`/etc/os-release`, no bind mount needed at all. It runs with normal bridge networking and
`LIMPET_SERVER_URL=http://host.docker.internal:<API port>` (plus `--add-host` for portability to native Linux Docker, where
`host.docker.internal` isn't automatic) rather than `--network host`, since host networking isn't reliably supported on
Docker Desktop for Mac.

Both scripts print progress as they go and leave the agent running in the foreground, pushing a new snapshot every
`interval`. Ctrl-C to stop. Each run mints a brand-new host identity (enrollment always creates a new row — there's no
"re-enroll the same host" concept in this codebase yet), so expect a fresh row to show up in `/dashboard/agents` each
time you run one of these, not an update to a previous test host.

### Which account the test host lands in

Hosts belong to the install's one workspace (migration 0023), so every signed-in member sees them; the account only
matters as the token's issuer (`created_by`, then the agent's `enrolled_by`). Both scripts get the token from
`scripts/enroll-token.sh`, which uses `LIMPET_TEST_USER_EMAIL` if set, else the only user if there is exactly one, and
otherwise **stops and lists the users** instead of guessing. An optional first argument sets the agent's name. Ask the
user which account they sign in with, or read it from the dev DB, then run e.g.:

```text
LIMPET_TEST_USER_EMAIL=admin@admin.com bash .claude/skills/start-dev/scripts/test-agent-mac.sh
```

### Docker data (macOS script)

`test-agent-mac.sh` mounts the Docker socket read-only by default, so the agent's Docker collectors report Docker
Desktop's real containers and images; the Images pages and image vulnerabilities need them.
`LIMPET_TEST_DOCKER=0` turns it
off. The socket is root on the Docker VM, which is fine for a local test agent only. Without it the agent reports
"Docker not enabled" and the Images page stays empty.

### Verifying it worked

Query the DB directly rather than guessing from the agent's log output alone — a
`pushed snapshot: N packages, M sockets` log line only means the HTTP call returned success, not that the data is
well-formed (the `snapshots.reboot_packages` `NOT NULL` constraint has bitten this exact flow before). Something like:

```text
bash .claude/skills/start-dev/scripts/compose.sh exec -T postgres psql -U limpet -d limpet -c \
  "SELECT h.hostname, h.last_seen_at, s.os_id, s.os_version_id, s.public_ipv4, s.public_ipv6 FROM hosts h JOIN snapshots s ON s.host_id = h.id ORDER BY s.collected_at DESC LIMIT 5;"
```

A `NULL` `public_ipv6` is expected and correct on a machine with no IPv6 route — that's the agent's best-effort
public-IP lookup degrading gracefully, not a bug. Don't chase it.

### Cleaning up test hosts

Test runs accumulate host rows with no automatic expiry. If asked to delete test hosts but keep the stack, scope any
`DELETE` to the specific host `id` (or the enrollment token/timeframe) you just created — `hostname` is not unique or
stable (every enrollment mints a new UUID row even for an identical hostname), so a hostname-scoped delete can
silently take out a *different*, possibly-still-wanted host row with the same name from an earlier session.
