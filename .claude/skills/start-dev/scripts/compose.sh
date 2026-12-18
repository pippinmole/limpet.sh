#!/usr/bin/env bash
# docker compose for this worktree's stack, e.g. compose.sh logs worker. A bare
# `docker compose -f docker-compose.dev.yml` acts on the main checkout's stack.
set -euo pipefail

# shellcheck source=lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

dc "$@"
