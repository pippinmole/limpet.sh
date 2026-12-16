#!/usr/bin/env bash
# Starts this worktree's dev stack, checks it, prints its URLs and exits:
# postgres, migrate, api and worker in Docker, and the Next.js dev servers
# natively in the background (NOT in Docker, see ../SKILL.md). Exits non-zero
# with the relevant log lines if anything isn't healthy.
#
# Safe to run again: it rebuilds the Docker images from the current source and
# keeps the ports, data, secret and any dev servers that are already running.
#
# Usage: up.sh [--no-web]
set -euo pipefail

case "${1:-}" in
  "" | --no-web) ;;
  *) echo "Usage: up.sh [--no-web]" >&2; exit 2 ;;
esac

startup_time=$SECONDS
accent= reset=
if [ -t 1 ] && [ "${TERM:-}" != dumb ] && [ -z "${NO_COLOR:-}" ]; then
  accent=$'\033[1;36m'
  reset=$'\033[0m'
fi
printf '\n%sDev stack%s  (elapsed mm:ss)\n\n' "$accent" "$reset"
echo "  00:00  config     Loading worktree settings and assigning ports"
# shellcheck source=lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
progress_start=$startup_time
progress docker "Checking Docker for $PROJECT"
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

# require_dev_port APP VARIABLE: keep a running dev server on the configured
# port, or stop it before checking whether the new port is available.
require_dev_port() {
  progress "$1" "Checking port ${!2}"
  if ! dev_server_running "$1" || [ "$DEV_PID_PORT" != "${!2}" ]; then
    stop_dev_server "$1"
    require_port "$2"
  fi
}

progress postgres "Checking port $LIMPET_DEV_DB_PORT"
publishes postgres 5432 "$LIMPET_DEV_DB_PORT" || require_port LIMPET_DEV_DB_PORT
progress api "Checking port $LIMPET_DEV_API_PORT"
publishes api 8080 "$LIMPET_DEV_API_PORT" || require_port LIMPET_DEV_API_PORT
if [ "${1:-}" != --no-web ]; then
  require_dev_port web LIMPET_DEV_WEB_PORT
  require_dev_port docs LIMPET_DEV_DOCS_PORT
fi

# --- apps/web/.env.local ---
progress config "Preparing apps/web/.env.local"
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
# Keep the raw stream in tee. Show milestones instead of every image layer,
# package and compiler line. A quiet build or install still reports elapsed time.
show_progress() {
  local source=$1 line message last=$SECONDS before
  local container="Container $PROJECT-(postgres|migrate|api|worker)-[0-9]+ +(.+)"
  while :; do
    before=$SECONDS
    if IFS= read -r -t 10 line; then
      line=${line%$'\r'}
      if [[ $line =~ $container ]]; then
        progress "${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}"
        last=$SECONDS
        continue
      fi
      case "$line" in
        *postgres*" Pulling"*|*postgres*" Pulled"*) message="${line# }" ;;
        "#"*"load metadata for "*) message="Fetching image metadata for ${line##*metadata for }" ;;
        "#"*"RUN go mod download"*) message="Resolving Go dependencies" ;;
        "#"*"go build "*) message="Building api, worker and migrate" ;;
        "#"*"exporting to image"*) message="Exporting service image" ;;
        Resolving*|Resolved*|*" packages installed"*|*"No changes"*) message="$line" ;;
        *) message="" ;;
      esac
    else
      # Bash 3.2 on macOS returns 1 for both a timeout and EOF.
      if (( SECONDS - before < 10 )); then break; fi
      message=""
    fi
    if [ -n "$message" ]; then
      progress "$source" "$message"
      last=$SECONDS
    elif (( SECONDS - last >= 10 )); then
      progress "$source" "Still working..."
      last=$SECONDS
    fi
  done
}

progress docker "Building and starting postgres, migrate, api and worker (.dev/compose.log)"
if ! dc --progress plain up -d --build 2>&1 | tee "$DEV_DIR/compose.log" | show_progress docker; then
  tail -n 30 "$DEV_DIR/compose.log"
  dc logs --tail 20 postgres migrate 2>&1 || true
  die "docker compose failed (full output: .dev/compose.log)"
fi
progress docker "Compose finished"

# --- Web and docs ---
if [ "${1:-}" != --no-web ]; then
  progress bun "Installing workspace dependencies (.dev/install.log)"
  if ! bun install 2>&1 | tee "$DEV_DIR/install.log" | show_progress bun; then
    tail -n 30 "$DEV_DIR/install.log"
    die "bun install failed"
  fi
  progress bun "Dependencies ready"
  start_dev_server web "$LIMPET_DEV_WEB_PORT" run dev
  # The docs package's dev script uses a fixed port for standalone development.
  start_dev_server docs "$LIMPET_DEV_DOCS_PORT" run next dev --port "$LIMPET_DEV_DOCS_PORT"
fi

run_checks "$@"
