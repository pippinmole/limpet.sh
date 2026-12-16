#!/usr/bin/env bash
# Starts this worktree's dev stack, checks it, prints its URLs and exits:
# postgres, migrate, api and worker in Docker, and the Next.js dev server
# natively in the background (NOT in Docker, see ../SKILL.md). Exits non-zero
# with the relevant log lines if anything isn't healthy.
#
# Safe to run again: it rebuilds the Docker images from the current source and
# keeps the ports, data, secret and a dev server that is already running.
#
# Usage: up.sh [--no-web]
set -euo pipefail

case "${1:-}" in
  "" | --no-web) ;;
  *) echo "Usage: up.sh [--no-web]" >&2; exit 2 ;;
esac

# shellcheck source=lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

docker info >/dev/null 2>&1 || die "Docker isn't running."

# require_port VARIABLE: stops if another program has the port. Moving to
# another one silently would break bookmarks and enrolled test agents.
require_port() {
  port_free "${!1}" && return
  echo "ERROR: port ${!1} is used by another program:" >&2
  docker ps --filter "publish=${!1}" --format '  container {{.Names}}' >&2
  ! command -v lsof >/dev/null || lsof -nP -iTCP:"${!1}" -sTCP:LISTEN >&2 || true
  die "stop it, or change $1 in .dev/env, then run up.sh again."
}

# publishes SERVICE CONTAINER_PORT PORT: does our own container have the port?
publishes() {
  case "$(dc port "$1" "$2" 2>/dev/null)" in *":$3") return 0 ;; *) return 1 ;; esac
}

publishes postgres 5432 "$LIMPET_DEV_DB_PORT" || require_port LIMPET_DEV_DB_PORT
publishes api 8080 "$LIMPET_DEV_API_PORT" || require_port LIMPET_DEV_API_PORT
if [ "${1:-}" != --no-web ]; then
  if ! web_running || [ "$WEB_PID_PORT" != "$LIMPET_DEV_WEB_PORT" ]; then
    stop_web
    require_port LIMPET_DEV_WEB_PORT
  fi
fi

# --- apps/web/.env.local ---
ENV_FILE=apps/web/.env.local
NEW_ENV="$ENV_FILE.tmp"
if [ -f "$ENV_FILE" ]; then
  cp "$ENV_FILE" "$NEW_ENV"
else
  # A real secret instead of the placeholder, which is deliberately unusable.
  awk -v secret="$(openssl rand -base64 32)" \
    '{ sub(/^BETTER_AUTH_SECRET=.*/, "BETTER_AUTH_SECRET=" secret); print }' \
    apps/web/.env.example >"$NEW_ENV"
fi

# rewrite SED_ARGS...: edits the new file in place (BSD and GNU sed disagree
# on -i).
rewrite() {
  sed -E "$@" "$NEW_ENV" >"$NEW_ENV.2"
  mv "$NEW_ENV.2" "$NEW_ENV"
}

# set_port VARIABLE PORT: points a local URL at this stack. One that names
# another host (a tunnel, a remote database) was set by hand, so it stays.
set_port() {
  grep -q "^$1=" "$NEW_ENV" || { echo && grep "^$1=" apps/web/.env.example; } >>"$NEW_ENV"
  rewrite "s#^($1=.*(localhost|127\.0\.0\.1|host\.docker\.internal):)[0-9]+#\1$2#"
}

# A .env.local from the Auth.js days: rename its variables for Better Auth
# (same secret value) and drop AUTH_TRUST_HOST, which Better Auth doesn't use.
if ! grep -q '^BETTER_AUTH_SECRET=' "$NEW_ENV"; then
  rewrite -e '/^AUTH_TRUST_HOST=/d' -e 's/^AUTH_SECRET=/BETTER_AUTH_SECRET=/' -e 's/^NEXTAUTH_URL=/BETTER_AUTH_URL=/'
fi

set_port DATABASE_URL "$LIMPET_DEV_DB_PORT"
set_port NEXT_PUBLIC_API_URL "$LIMPET_DEV_API_PORT"
set_port PUBLIC_API_URL "$LIMPET_DEV_API_PORT"
set_port BETTER_AUTH_URL "$LIMPET_DEV_WEB_PORT"
set_port LIMPET_WEB_INTERNAL_URL "$LIMPET_DEV_WEB_PORT"
grep -q '^LIMPET_INTERNAL_RENDER_SECRET=' "$NEW_ENV" ||
  grep '^LIMPET_INTERNAL_RENDER_SECRET=' apps/web/.env.example >>"$NEW_ENV"

# Cookies ignore the port, so on localhost every stack would otherwise share
# one session cookie and signing in to one would sign you out of the others.
if [ "$IS_MAIN" = 0 ]; then
  rewrite -e '/^LIMPET_COOKIE_PREFIX=/d'
  echo "LIMPET_COOKIE_PREFIX=$PROJECT" >>"$NEW_ENV"
fi

# Only replace it when something changed: the dev server reloads on a write.
if cmp -s "$NEW_ENV" "$ENV_FILE"; then rm "$NEW_ENV"; else mv "$NEW_ENV" "$ENV_FILE"; fi

# --- Docker ---
echo "Building and starting postgres, migrate, api and worker..."
if ! dc up -d --build >"$DEV_DIR/compose.log" 2>&1; then
  tail -n 30 "$DEV_DIR/compose.log"
  dc logs --tail 20 postgres migrate 2>&1 || true
  die "docker compose failed (full output: .dev/compose.log)"
fi

# --- Web ---
if [ "${1:-}" != --no-web ]; then
  if ! bun install >"$DEV_DIR/install.log" 2>&1; then
    tail -n 30 "$DEV_DIR/install.log"
    die "bun install failed"
  fi
  if ! web_running; then
    echo "Starting the Next.js dev server..."
    start_web
  fi
fi

run_checks "$@"
