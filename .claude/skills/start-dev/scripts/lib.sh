# shellcheck shell=bash
# Shared by the start-dev scripts (source it, don't run it). Works out which
# dev stack belongs to this git worktree, and defines the helpers that act on
# it. Leaves the shell in the worktree's root.
#
# The main checkout uses the Compose project limpet-sh-dev on the default
# ports. Any other worktree gets its own project (so its own containers,
# network and database) and random free ports. The ports are picked once and
# kept in .dev/env, which is gitignored.

cd "$(git -C "$(dirname "${BASH_SOURCE[0]}")" rev-parse --show-toplevel)" || exit 1
ROOT="$PWD"
DEV_DIR="$ROOT/.dev"
WEB_LOG="$DEV_DIR/web.log"
WEB_PID_FILE="$DEV_DIR/web.pid"
PROJECT=limpet-sh-dev
IS_MAIN=1

if [ "$(git rev-parse --path-format=absolute --git-dir)" != "$(git rev-parse --path-format=absolute --git-common-dir)" ]; then
  IS_MAIN=0
  slug="$(basename "$ROOT" | tr '[:upper:]' '[:lower:]' | tr -cs 'a-z0-9' '-')"
  PROJECT="limpet-sh-dev-${slug%-}-$(printf %s "$ROOT" | git hash-object --stdin | cut -c1-6)"
fi

die() {
  echo "ERROR: $*" >&2
  exit 1
}

port_free() {
  ! (exec 3<>"/dev/tcp/localhost/$1") 2>/dev/null
}

# A free port below the ranges operating systems hand out to clients.
random_port() {
  local port
  while :; do
    port=$((20000 + RANDOM % 10000))
    if port_free "$port"; then
      echo "$port"
      return
    fi
  done
}

mkdir -p "$DEV_DIR"
if [ ! -f "$DEV_DIR/env" ]; then
  if [ "$IS_MAIN" = 1 ]; then
    ports=(3000 8080 5432)
  else
    ports=("$(random_port)" "$(random_port)" "$(random_port)")
  fi
  cat >"$DEV_DIR/env" <<ENV
# This worktree's dev stack (start-dev skill). Edit to change a port, or add
# settings for docker-compose.dev.yml, such as LIMPET_FEED_SYNC_ENABLED=false.
# In a worktree, delete this file to get new random ports.
LIMPET_DEV_WEB_PORT=${ports[0]}
LIMPET_DEV_API_PORT=${ports[1]}
LIMPET_DEV_DB_PORT=${ports[2]}
ENV
fi
set -a
# shellcheck source=/dev/null
. "$DEV_DIR/env"
set +a

API_URL="http://localhost:$LIMPET_DEV_API_PORT"
WEB_URL="http://localhost:$LIMPET_DEV_WEB_PORT"

# docker compose for this worktree's stack.
dc() {
  docker compose -p "$PROJECT" -f docker-compose.dev.yml "$@"
}

is_windows() {
  case "$(uname -s)" in MINGW* | MSYS* | CYGWIN*) return 0 ;; *) return 1 ;; esac
}

# When a process started. Saved with its PID, so a PID that the system has
# since given to another program is never mistaken for our dev server.
started_at() {
  if is_windows; then
    powershell.exe -NoProfile -Command "(Get-Process -Id $1 -ErrorAction SilentlyContinue).StartTime.Ticks" | tr -d '\r'
  else
    ps -o lstart= -p "$1" 2>/dev/null || true
  fi
}

# Is the dev server that up.sh started still running? Sets WEB_PID and
# WEB_PID_PORT.
web_running() {
  local started
  WEB_PID=""
  [ -f "$WEB_PID_FILE" ] || return 1
  { read -r WEB_PID && read -r WEB_PID_PORT && IFS= read -r started; } <"$WEB_PID_FILE" || return 1
  [ -n "$started" ] && [ "$(started_at "$WEB_PID")" = "$started" ]
}

# Starts the Next.js dev server in its own process group, so it outlives this
# script and can be stopped together with its children.
start_web() {
  local pid
  pid="$(cd apps/web && PORT="$LIMPET_DEV_WEB_PORT" node -e '
    const log = require("fs").openSync(process.argv[1], "w");
    const child = require("child_process").spawn("bun", ["run", "dev"], {
      detached: true, windowsHide: true, stdio: ["ignore", log, log],
    });
    child.on("error", (err) => { console.error(err.message); process.exit(1); });
    child.on("spawn", () => { console.log(child.pid); child.unref(); });
  ' "$WEB_LOG")" || die "could not start the web dev server"
  printf '%s\n%s\n%s\n' "$pid" "$LIMPET_DEV_WEB_PORT" "$(started_at "$pid")" >"$WEB_PID_FILE"
}

stop_web() {
  if web_running; then
    if is_windows; then
      taskkill.exe //PID "$WEB_PID" //T //F >/dev/null
    else
      kill -TERM -- "-$WEB_PID"
      for _ in {1..20}; do
        kill -0 -- "-$WEB_PID" 2>/dev/null || break
        sleep 0.5
      done
      kill -KILL -- "-$WEB_PID" 2>/dev/null || true
    fi
  fi
  rm -f "$WEB_PID_FILE"
}

api_running() {
  dc ps --status running --services | grep -qx api
}

# wait_http URL SECONDS [COMMAND]: waits for any HTTP answer. Gives up early
# once COMMAND fails.
wait_http() {
  local deadline=$((SECONDS + $2))
  until curl -s -o /dev/null --max-time 60 "$1"; do
    [ "$SECONDS" -lt "$deadline" ] || return 1
    [ -z "${3:-}" ] || "$3" || return 1
    sleep 1
  done
}

# check_page NAME URL: passes if the page, after redirects, answers 200.
# The limit is long because the dev server compiles a page on first request.
check_page() {
  local code
  code="$(curl -sL -o /dev/null -w '%{http_code}' --max-time 90 "$2")" || true
  if [ "$code" = 200 ]; then
    echo "  ok    $1"
  else
    echo "  FAIL  $1: $2 answered $code"
    return 1
  fi
}

# Checks the whole stack and prints one line per check, then the URLs. On a
# failure it prints the end of the relevant log and returns 1.
# run_checks [--no-web]
run_checks() {
  local failed="" web_failed="" running service path log

  echo "Checks ($PROJECT):"
  wait_http "$API_URL/healthz" 30 api_running || true
  check_page "api /healthz" "$API_URL/healthz" || failed="api"

  if [ "${1:-}" != --no-web ]; then
    if wait_http "$WEB_URL/login" 90 web_running; then
      # Signed out, the dashboard pages redirect to sign-in, but they still
      # have to compile first.
      for path in / /login /api/auth/ok /dashboard /dashboard/health-check; do
        check_page "web $path" "$WEB_URL$path" || web_failed=1
      done
    else
      echo "  FAIL  web: nothing answers on $WEB_URL"
      web_failed=1
    fi
  fi

  # Last, so a worker that crashes soon after starting is caught.
  running="$(dc ps --status running --services)"
  for service in postgres api worker; do
    if grep -qx "$service" <<<"$running"; then
      echo "  ok    $service container"
    else
      echo "  FAIL  $service container is not running"
      case " $failed " in *" $service "*) ;; *) failed="$failed $service" ;; esac
    fi
  done

  for service in $failed; do
    log="$(dc logs --no-log-prefix --tail 20 "$service" 2>&1)" || true
    [ -z "$log" ] || printf -- '--- %s log\n%s\n' "$service" "$log"
  done
  # down.sh removes the PID file; after a crash it is still there.
  if [ -n "$web_failed" ] && [ -f "$WEB_PID_FILE" ]; then
    echo "--- web log (.dev/web.log, without the requests that worked)"
    grep -vE ' [23][0-9]{2} in ' "$WEB_LOG" | tail -n 30 || true
  fi
  if [ -n "$failed$web_failed" ]; then
    echo "NOT READY: see the failed checks above. up.sh starts whatever isn't running."
    return 1
  fi

  echo "READY"
  [ "${1:-}" = --no-web ] || echo "  web       $WEB_URL  (log: .dev/web.log)"
  echo "  api       $API_URL"
  echo "  postgres  postgres://limpet:limpet@localhost:$LIMPET_DEV_DB_PORT/limpet"
}
