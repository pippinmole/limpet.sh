#!/usr/bin/env bash
# Stops this worktree's stack: its dev servers and its containers. The database
# is kept unless you pass --volumes, which deletes everything the stack made
# in Docker. That is refused in the main checkout, whose database is the
# long-lived one; a worktree's is throwaway.
#
# Usage: down.sh [--volumes]
set -euo pipefail

ARGS=()
case "${1:-}" in
  "") ;;
  --volumes) ARGS=(--volumes --rmi local) ;;
  *) echo "Usage: down.sh [--volumes]" >&2; exit 2 ;;
esac

# shellcheck source=lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

if [ "${1:-}" = --volumes ] && [ "$IS_MAIN" = 1 ]; then
  die "this is the main checkout, so --volumes would delete your long-lived dev database. Nothing was stopped. down.sh stops the stack and keeps it; to really delete it, run compose.sh down --volumes."
fi

stop_dev_server web
stop_dev_server docs
dc down ${ARGS[@]+"${ARGS[@]}"} >"$DEV_DIR/compose.log" 2>&1 || {
  cat "$DEV_DIR/compose.log"
  die "docker compose down failed"
}
if [ "${1:-}" = --volumes ]; then
  docker image rm -f "$PROJECT-agent-test" >/dev/null 2>&1 || true
  echo "Cleaned up $PROJECT: dev servers stopped; containers, database and images deleted."
else
  echo "Stopped $PROJECT. Its database is kept; down.sh --volumes deletes it."
fi
