#!/usr/bin/env bash
# Checks (or sets) the release version pinned across the repo: the agent image
# in the dashboard, README and agent compose example, and the server/web
# version in deploy/ and the install/ scripts. All must agree. See
# docs/RELEASING.md.
#
#   scripts/check-version-pins.sh              the pins agree, and the
#                                              installer writes every env
#                                              var deploy/ requires
#   scripts/check-version-pins.sh 0.1.0        ...and equal 0.1.0 (a
#                                              leading "v" is accepted;
#                                              release.yml runs this with
#                                              the pushed tag)
#   scripts/check-version-pins.sh --set 0.2.0  rewrite every pin
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
semver='^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$'
# "file|literal text right before the version" (no prefix contains "|").
agent_prefix='ghcr.io/pippinmole/limpet-agent:'
# shellcheck disable=SC2016 # literal text, not an expansion
compose_prefix='${LIMPET_VERSION:-'
pins=(
  "apps/web/src/lib/agent-image.ts|$agent_prefix"
  "agent/docker-compose.example.yml|$agent_prefix"
  "README.md|$agent_prefix"
  "deploy/docker-compose.yml|$compose_prefix"
  'deploy/.env.example|# LIMPET_VERSION='
  'install/platform.sh|DEFAULT_VERSION="'
  'install/agent.sh|DEFAULT_VERSION="'
)

# esc TEXT: TEXT as a literal sed/grep BRE.
esc() { printf '%s\n' "$1" | sed 's/[][\.*^$]/\\&/g'; }

# pin FILE PREFIX: every version after PREFIX in FILE, one per line (at least one).
pin() {
  local found
  found="$(grep -o "$(esc "$2")[0-9A-Za-z.-]*" "$root/$1" || true)"
  if [ -z "$found" ]; then
    echo "error: expected at least one ${2}<version> in $1, found none" >&2
    exit 1
  fi
  printf '%s\n' "${found//"$2"/}"
}

if [ "${1:-}" = "--set" ]; then
  new="${2:-}"
  new="${new#v}"
  if ! [[ "$new" =~ $semver ]]; then
    echo "usage: $0 --set X.Y.Z[-pre]" >&2
    exit 2
  fi
  for entry in "${pins[@]}"; do # validate everything before rewriting anything
    pin "${entry%%|*}" "${entry#*|}" >/dev/null
  done
  for entry in "${pins[@]}"; do
    f="${entry%%|*}"
    prefix="${entry#*|}"
    old="$(pin "$f" "$prefix" | sort -u | paste -sd, -)"
    sed -i.bak "s|$(esc "$prefix")[0-9A-Za-z.-]*|${prefix}${new}|g" "$root/$f"
    rm -f "$root/$f.bak"
    echo "$f: $old -> $new"
  done
  exit 0
fi

want="${1:-}"
want="${want#v}"
status=0
first=""
first_file=""
for entry in "${pins[@]}"; do
  f="${entry%%|*}"
  vs="$(pin "$f" "${entry#*|}")" || { status=1; continue; }
  while IFS= read -r v; do # not "for": that would skip an empty version
    echo "$f: $v"
    if ! [[ "$v" =~ $semver ]]; then
      echo "error: $f pins '$v', not an exact X.Y.Z version (never :latest)" >&2
      status=1
    fi
    if [ -z "$first" ]; then
      first="$v"
      first_file="$f"
    elif [ "$v" != "$first" ]; then
      echo "error: $f pins $v but $first_file pins $first; they must agree" >&2
      status=1
    fi
    if [ -n "$want" ] && [ "$v" != "$want" ]; then
      echo "error: $f pins $v but the release is $want." >&2
      echo "       Bump the pins first: scripts/check-version-pins.sh --set $want (docs/RELEASING.md)" >&2
      status=1
    fi
  done <<<"$vs"
done

# Every ${NAME:?} the compose file requires must be written into the new .env.
# shellcheck disable=SC2016 # literal characters for tr
for name in $(grep -oE '\$\{[A-Za-z_][A-Za-z0-9_]*:\?' "$root/deploy/docker-compose.yml" | tr -d '${:?' | sort -u); do
  if ! grep -q "^[[:space:]]*set_default $name " "$root/install/platform.sh"; then
    echo "error: install/platform.sh doesn't write $name, which deploy/docker-compose.yml requires" >&2
    status=1
  fi
done

[ "$status" -eq 0 ] && echo "ok: version pins agree${want:+ with $want}"
exit "$status"
