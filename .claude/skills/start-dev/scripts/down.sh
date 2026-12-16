#!/usr/bin/env bash
# Stops this worktree's stack: its dev server and its containers. The database
# is kept unless you pass --volumes, which also deletes the stack's images.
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

stop_web
dc down ${ARGS[@]+"${ARGS[@]}"} >"$DEV_DIR/compose.log" 2>&1 || {
  cat "$DEV_DIR/compose.log"
  die "docker compose down failed"
}
if [ "${1:-}" = --volumes ]; then
  docker image rm -f "$PROJECT-agent-test" >/dev/null 2>&1 || true
  echo "Stopped $PROJECT and deleted its database."
else
  echo "Stopped $PROJECT. Its database is kept; down.sh --volumes deletes it."
fi
