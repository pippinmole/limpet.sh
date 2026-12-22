#!/usr/bin/env bash
# Offline smoke test with a throwaway origin and stubbed external services.
set -euo pipefail
cd "$(dirname "$0")/.."
sandbox=$(mktemp -d)
trap 'rm -rf "$sandbox"' EXIT
mkdir "$sandbox/work"
tar -cf - scripts/{release,check-version-pins}.sh apps/web/src/lib/agent-image.ts \
  agent/docker-compose.example.yml README.md deploy/docker-compose.yml deploy/.env.example \
  install/{agent,platform}.sh | tar -xf - -C "$sandbox/work"
cd "$sandbox/work"
mkdir server
git init -q -b main
git config user.email test@example.org
git config user.name Test
git config commit.gpgsign false
git config tag.gpgsign false
git config core.hooksPath /dev/null
bash scripts/check-version-pins.sh --set 1.0.0
git add -f .
git commit -qm initial
git init -q --bare ../origin
git remote add origin ../origin
git push -q origin main

git() {
  if [[ $1 == remote && $2 == get-url ]]; then echo git@github.com:pippinmole/limpet.sh.git
  else command git "$@"
  fi
}
bun() { :; }
go() { :; }
hk() { :; }
gh() {
  if [[ $1 == pr ]]; then [[ $2 == create ]]; return; fi
  [[ $1 == release && $2 == download ]] || return 1
  while [[ $1 != --dir ]]; do shift; done
  (
    cd "$2"
    touch limpet-agent_linux_{amd64,arm64} SHA256SUMS.sigstore.json
    if command -v sha256sum >/dev/null; then sha256sum limpet-agent_linux_*
    else shasum -a 256 limpet-agent_linux_*
    fi | sed 's/ \*/  /' > SHA256SUMS
    if [[ ${corrupt:-} ]]; then echo bad > limpet-agent_linux_arm64; fi
  )
}
docker() { printf 'sha256:%064d\n' 0; }
cosign() { [[ $* == *'release.yml@refs/tags/v1.1.0 '* && -z ${reject:-} ]]; }
export -f git bun go hk gh docker cosign
release() { bash scripts/release.sh "$@"; }
fails() { if release "$@"; then echo "unexpected success $*" >&2; exit 1; fi; }
fails prepare 1.0.1-rc.
fails prepare 0.9.0
base=$(git rev-parse HEAD)
release prepare 1.1.0-rc.1
release tag 1.1.0-rc.1 "$base"
fails tag 1.1.0 "$base"
release prepare v1.1.0
git switch main
git merge --ff-only releases/1.1.0
sha=$(git rev-parse HEAD)
# Main moves on after the release merge, with pins that no longer pass.
git rm -q agent/docker-compose.example.yml
git commit -qm later
git push origin main
fails tag 1.1.0 "$base"
fails tag 1.1.0 "$(git rev-parse HEAD)"
fails tag 1.1.0 "${sha:0:12}"
# The pins are right, but the commit never reached main.
fails tag 1.1.0 "$(git commit-tree "$sha^{tree}" -p "$sha" -m unmerged)"
release tag 1.1.0 "$sha" --dry-run
release tag 1.1.0 "$sha"
fails tag 1.1.0 "$sha"
[[ $(git rev-parse v1.1.0^{commit}) == "$sha" ]]
corrupt=yes fails verify 1.1.0
reject=yes fails verify 1.1.0
release verify 1.1.0 > notes
[[ $(grep -c '@sha256:' notes) == 3 ]]
echo "Release smoke test passed"
