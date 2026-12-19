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

# up.sh opts in. Keep check.sh's compact report and the final READY line
# unchanged for callers that consume them.
progress_start=
progress() {
  [ -n "$progress_start" ] || return 0
  local elapsed=$((SECONDS - progress_start))
  printf '  %02d:%02d  %s%-10s%s %s\n' "$((elapsed / 60))" "$((elapsed % 60))" "$accent" "$1" "$reset" "$2"
}

port_free() {
  ! (exec 3<>"/dev/tcp/localhost/$1") 2>/dev/null
}

# A free port below the ranges operating systems hand out to clients.
# Arguments are ports already assigned to this stack.
random_port() {
  local port
  while :; do
    port=$((20000 + RANDOM % 10000))
    case " $* " in *" $port "*) continue ;; esac
    if port_free "$port"; then
      echo "$port"
      return
    fi
  done
}

mkdir -p "$DEV_DIR"
if [ ! -f "$DEV_DIR/env" ]; then
  if [ "$IS_MAIN" = 1 ]; then
    ports=(3000 8080 5432 3002)
  else
    ports=("$(random_port)")
    ports+=("$(random_port "${ports[@]}")")
    ports+=("$(random_port "${ports[@]}")")
    ports+=("$(random_port "${ports[@]}")")
  fi
  cat >"$DEV_DIR/env" <<ENV
# This worktree's dev stack (start-dev skill). Edit to change a port, or add
# settings for docker-compose.dev.yml, such as LIMPET_FEED_SYNC_ENABLED=false.
# In a worktree, delete this file to get new random ports.
LIMPET_DEV_WEB_PORT=${ports[0]}
LIMPET_DEV_API_PORT=${ports[1]}
LIMPET_DEV_DB_PORT=${ports[2]}
LIMPET_DEV_DOCS_PORT=${ports[3]}
ENV
fi
set -a
# shellcheck source=/dev/null
. "$DEV_DIR/env"
# Give existing stacks a docs port without changing their assigned ports.
if [ -z "${LIMPET_DEV_DOCS_PORT:-}" ]; then
  if [ "$IS_MAIN" = 1 ]; then
    LIMPET_DEV_DOCS_PORT=3002
  else
    LIMPET_DEV_DOCS_PORT="$(random_port "$LIMPET_DEV_WEB_PORT" "$LIMPET_DEV_API_PORT" "$LIMPET_DEV_DB_PORT")"
  fi
  printf '\nLIMPET_DEV_DOCS_PORT=%s\n' "$LIMPET_DEV_DOCS_PORT" >>"$DEV_DIR/env"
fi
set +a

API_URL="http://localhost:$LIMPET_DEV_API_PORT"
WEB_URL="http://localhost:$LIMPET_DEV_WEB_PORT"
DOCS_URL="http://localhost:$LIMPET_DEV_DOCS_PORT"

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

# dev_server_running APP: is the dev server that up.sh started still running?
# Sets DEV_PID and DEV_PID_PORT.
dev_server_running() {
  local started
  [ -f "$DEV_DIR/$1.pid" ] || return 1
  { read -r DEV_PID && read -r DEV_PID_PORT && IFS= read -r started; } <"$DEV_DIR/$1.pid" || return 1
  [ -n "$started" ] && [ "$(started_at "$DEV_PID")" = "$started" ]
}

# start_dev_server APP PORT BUN_ARGS...: starts Next.js in the background so
# it outlives this script and can be stopped with its children.
start_dev_server() {
  local app="$1" port="$2" pid
  shift 2
  if dev_server_running "$app"; then
    progress "$app" "Reusing Next.js on port $port"
    return
  fi

  progress "$app" "Starting Next.js on port $port (.dev/$app.log)"
  pid="$(cd "apps/$app" && PORT="$port" node -e '
    const log = require("fs").openSync(process.argv[1], "w");
    const child = require("child_process").spawn("bun", process.argv.slice(2), {
      // On Windows, detached creates a new console even for a hidden process.
      detached: process.platform !== "win32", windowsHide: true, stdio: ["ignore", log, log],
    });
    child.on("error", (err) => { console.error(err.message); process.exit(1); });
    child.on("spawn", () => { console.log(child.pid); child.unref(); });
  ' "$DEV_DIR/$app.log" "$@")" || die "could not start the $app dev server"
  printf '%s\n%s\n%s\n' "$pid" "$port" "$(started_at "$pid")" >"$DEV_DIR/$app.pid"
}

stop_dev_server() {
  if dev_server_running "$1"; then
    if is_windows; then
      taskkill.exe //PID "$DEV_PID" //T //F >/dev/null
    else
      kill -TERM -- "-$DEV_PID"
      for _ in {1..20}; do
        kill -0 -- "-$DEV_PID" 2>/dev/null || break
        sleep 0.5
      done
      kill -KILL -- "-$DEV_PID" 2>/dev/null || true
    fi
  fi
  rm -f "$DEV_DIR/$1.pid"
}

api_running() {
  dc ps --status running --services | grep -qx api
}

# wait_http URL SECONDS COMMAND [ARGS...]: waits for any HTTP answer. Gives
# up early once COMMAND fails.
wait_http() {
  local url="$1" deadline=$((SECONDS + $2))
  shift 2
  until curl -s -o /dev/null --max-time 60 "$url"; do
    [ "$SECONDS" -lt "$deadline" ] || return 1
    "$@" || return 1
    sleep 1
  done
}

# check_page NAME URL: passes if the page, after redirects, answers 200.
# The limit is long because the dev server compiles a page on first request.
check_page() {
  local code
  progress "${1%% *}" "Checking ${1#* }"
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
  local failed="" web_failed="" docs_failed="" running service path log

  echo "Checks ($PROJECT):"
  progress api "Waiting for /healthz"
  wait_http "$API_URL/healthz" 30 api_running || true
  check_page "api /healthz" "$API_URL/healthz" || failed="api"

  if [ "${1:-}" != --no-web ]; then
    progress web "Waiting for /login (first request compiles the page)"
    if wait_http "$WEB_URL/login" 90 dev_server_running web; then
      # Signed out, the dashboard pages redirect to sign-in, but they still
      # have to compile first.
      for path in / /login /api/auth/ok /dashboard /dashboard/health-check; do
        check_page "web $path" "$WEB_URL$path" || web_failed=1
      done
    else
      echo "  FAIL  web: nothing answers on $WEB_URL"
      web_failed=1
    fi

    progress docs "Waiting for / (first request compiles the page)"
    if dev_server_running docs && [ "$DEV_PID_PORT" = "$LIMPET_DEV_DOCS_PORT" ] &&
      wait_http "$DOCS_URL/" 90 dev_server_running docs; then
      check_page "docs /" "$DOCS_URL/" || docs_failed=1
    else
      echo "  FAIL  docs: dev server is unavailable at $DOCS_URL"
      docs_failed=1
    fi
  fi

  # Last, so a worker that crashes soon after starting is caught.
  progress docker "Checking postgres, api and worker containers"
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
  if [ -n "$web_failed" ] && [ -f "$DEV_DIR/web.pid" ]; then
    echo "--- web log (.dev/web.log, without the requests that worked)"
    grep -vE ' [23][0-9]{2} in ' "$DEV_DIR/web.log" | tail -n 30 || true
  fi
  if [ -n "$docs_failed" ] && [ -f "$DEV_DIR/docs.pid" ]; then
    echo "--- docs log (.dev/docs.log, without the requests that worked)"
    grep -vE ' [23][0-9]{2} in ' "$DEV_DIR/docs.log" | tail -n 30 || true
  fi
  if [ -n "$failed$web_failed$docs_failed" ]; then
    echo "NOT READY: see the failed checks above. up.sh starts whatever isn't running."
    return 1
  fi

  progress stack "All checks passed"
  echo "READY"
  if [ "${1:-}" != --no-web ]; then
    echo "  web       $WEB_URL  (log: .dev/web.log)"
    echo "  docs      $DOCS_URL  (log: .dev/docs.log)"
  fi
  echo "  api       $API_URL"
  echo "  postgres  postgres://limpet:limpet@localhost:$LIMPET_DEV_DB_PORT/limpet"
}
