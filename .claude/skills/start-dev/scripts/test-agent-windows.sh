#!/usr/bin/env bash
# Builds the real agent binary and runs it inside WSL2 against the local
# dev stack, so it collects facts from a genuine Linux filesystem
# (/etc/os-release, a real dpkg database) instead of the empty scratch
# image the production Dockerfile produces.
#
# Usage: test-agent-windows.sh [wsl-distro-name] [interval]
#   wsl-distro-name defaults to "Ubuntu" (must be Debian/Ubuntu-family for
#   the dpkg-based package collector to find anything; check with `wsl -l -v`)
#   interval defaults to 30s — short, since this is for one-off testing,
#   not a real deployment (real deployments use LIMPET_INTERVAL=15m or so).
# Env: LIMPET_TEST_USER_EMAIL = the dashboard account to enroll into (required
#   when the dev DB has more than one user; see enroll-token.sh).
set -euo pipefail

DISTRO="${1:-Ubuntu}"
INTERVAL="${2:-30s}"

# shellcheck source=lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
# Per stack: this folder holds the agent's credentials.
WSL_DIR="limpet-agent-test/$PROJECT"

curl -sf -o /dev/null "$API_URL/healthz" || die "the dev API doesn't answer on $API_URL. Run up.sh first."

echo "==> Building the agent image (picks up any local source changes)..."
docker build -t "$PROJECT-agent-test" ./agent

echo "==> Extracting the static Linux binary from the image..."
rm -f .agent-test-binary
CONTAINER="$(docker create "$PROJECT-agent-test")"
docker cp "$CONTAINER:/agent" ./.agent-test-binary
docker rm "$CONTAINER" >/dev/null

echo "==> Copying the binary into WSL ($DISTRO)..."
# git rev-parse can hand back either MSYS-style (/c/projects/...) or
# Windows-style (C:/projects/... or C:\projects\...) paths depending on
# the exact bash/git combination — WSL2 needs /mnt/c/projects/... either
# way, so normalize backslashes first, then convert whichever drive-letter
# form we got instead of assuming one.
REPO_ROOT_NORM="$(echo "$ROOT" | tr '\\' '/')"
case "$REPO_ROOT_NORM" in
  /[A-Za-z]/*)
    WSL_REPO_ROOT="/mnt/$(echo "$REPO_ROOT_NORM" | sed -E 's#^/([A-Za-z])/#\L\1/#')"
    ;;
  [A-Za-z]:/*)
    WSL_REPO_ROOT="/mnt/$(echo "$REPO_ROOT_NORM" | sed -E 's#^([A-Za-z]):/#\L\1/#')"
    ;;
  *)
    echo "Couldn't translate '$ROOT' to a WSL path — expected a drive-letter path." >&2
    exit 1
    ;;
esac
wsl -d "$DISTRO" -- bash -lc "mkdir -p ~/$WSL_DIR/data && cp '$WSL_REPO_ROOT/.agent-test-binary' ~/$WSL_DIR/agent && chmod +x ~/$WSL_DIR/agent"

echo "==> Ensuring /host -> / symlink exists in WSL (the agent's collectors hardcode"
echo "    /host/... paths matching its production Docker bind-mount layout; this makes"
echo "    a bare binary run see the WSL distro's own real filesystem at that path)..."
wsl -d "$DISTRO" -u root -- bash -lc 'test -L /host && [ "$(readlink /host)" = "/" ] || ln -sfn / /host'

echo "==> Generating a fresh one-time enrollment token..."
# Same INSERT the dashboard's "Register agent" button runs; enroll-token.sh
# picks the account (LIMPET_TEST_USER_EMAIL, or the only user) so the host shows
# up for the user you sign in as.
TOKEN="$(bash .claude/skills/start-dev/scripts/enroll-token.sh)"

echo "==> Running the agent in WSL (Ctrl-C to stop; it will keep pushing every $INTERVAL)..."
wsl -d "$DISTRO" -- bash -lc "cd ~/$WSL_DIR && LIMPET_SERVER_URL=$API_URL LIMPET_ENROLLMENT_TOKEN=$TOKEN LIMPET_DATA_DIR=\$HOME/$WSL_DIR/data LIMPET_INTERVAL=$INTERVAL ./agent"
