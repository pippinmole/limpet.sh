#!/usr/bin/env bash
# Runs up.sh's health checks against this worktree's stack without starting or
# rebuilding anything. Usage: check.sh [--no-web]
set -euo pipefail

# shellcheck source=lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

run_checks "$@"
