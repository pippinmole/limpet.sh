#!/usr/bin/env bash
# Run with Bash (Git Bash on Windows). See docs/RELEASING.md.
set -euo pipefail
cd "$(dirname "$0")/.."
repo=pippinmole/limpet.sh
die() { echo "error: $*" >&2; exit 1; }
usage() { die "usage: bash scripts/release.sh prepare VERSION | tag VERSION FULL_SHA [--dry-run] | verify VERSION"; }
dry_run=false
case ${1:-} in
  prepare|verify) [[ $# == 2 ]] || usage ;;
  tag)
    if [[ $# == 4 && $4 == --dry-run ]]; then
      dry_run=true
    elif [[ $# != 3 ]]; then
      usage
    fi
    ;;
  *) usage ;;
esac
version=${2#v}
number='(0|[1-9][0-9]*)'
pattern="^$number[.]$number[.]$number(-rc[.]$number)?$"
[[ $version =~ $pattern && ${#version} -le 128 ]] || usage
tag=v$version
branch=releases/$version

verify() {
  local image digest arch
  local identity="https://github.com/$repo/.github/workflows/release.yml@refs/tags/$tag"
  local flags=(--certificate-identity "$identity" --certificate-oidc-issuer https://token.actions.githubusercontent.com)
  gh release download "$tag" --repo "$repo" --dir "$tmp" \
    --pattern 'limpet-agent_linux_*' --pattern SHA256SUMS --pattern SHA256SUMS.sigstore.json
  (
    cd "$tmp"
    cosign verify-blob --bundle SHA256SUMS.sigstore.json "${flags[@]}" SHA256SUMS
    for arch in amd64 arm64; do
      grep -Eq "^[0-9a-f]{64}  limpet-agent_linux_$arch$" SHA256SUMS || die "missing checksum for $arch"
    done
    if command -v sha256sum >/dev/null; then sha256sum -c SHA256SUMS
    else shasum -a 256 -c SHA256SUMS
    fi
  ) >&2
  for image in agent server web; do
    image=ghcr.io/pippinmole/limpet-$image
    digest=$(docker buildx imagetools inspect "$image:$version" --format '{{.Manifest.Digest}}')
    [[ $digest =~ ^sha256:[0-9a-f]{64}$ ]] || die "invalid digest for $image"
    cosign verify "${flags[@]}" "$image@$digest" >/dev/null
    printf -- '- `%s@%s`\n' "$image" "$digest" >> "$tmp/images"
  done
  printf '## Image digests\n\n'
  cat "$tmp/images"
}

if [[ $1 == verify ]]; then
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  verify
  exit 0
fi

for mode in fetch push; do
  if [[ $mode == push ]]; then url=$(git remote get-url --push --all origin)
  else url=$(git remote get-url --all origin)
  fi
  case $url in
    "git@github.com:$repo.git"|"https://github.com/$repo.git"|"https://github.com/$repo") ;;
    *) die "expected origin to $mode from github.com/$repo" ;;
  esac
done
git fetch --no-tags origin refs/heads/main:refs/remotes/origin/main
main=$(git rev-parse refs/remotes/origin/main)
existing=$(git ls-remote origin "refs/tags/$tag")
[[ -z $existing ]] || die "$tag already exists on origin"
if [[ $version != *-* ]]; then
  current=$(git show "${main}:deploy/.env.example" | sed -n 's/^# LIMPET_VERSION=\([0-9.]*\)$/\1/p')
  [[ $current =~ $pattern ]] || die "cannot determine current stable pin"
  highest=$(printf '%s\n' "$current" "$version" | sort -V | tail -1)
  [[ $highest == "$version" ]] || die "refusing to downgrade $current to $version"
fi
if git show-ref --verify --quiet "refs/tags/$tag"; then
  die "$tag already exists locally. Inspect it before retrying a failed push."
fi

pin_files=(
  apps/web/src/lib/agent-image.ts agent/docker-compose.example.yml README.md
  deploy/docker-compose.yml deploy/.env.example
)

if [[ $1 == tag ]]; then
  sha=$3
  [[ $sha =~ ^[0-9a-f]{40}$ ]] || die "tag needs a full commit SHA"
  # Same rule as the guard in release.yml. Main may have moved on since.
  git merge-base --is-ancestor "$sha" "$main" 2>/dev/null || die "$sha is not a commit on origin/main"
  # Check the commit being tagged, not main or the caller's checkout.
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  # That commit's own checker reads both install scripts too: up to 0.3.2 they had pins.
  # Naming the files avoids extracting Linux fixture symlinks on Windows.
  git archive "$sha" -- scripts/check-version-pins.sh install/{agent,platform}.sh "${pin_files[@]}" | tar -x -C "$tmp"
  if [[ $version == *-* ]]; then
    bash "$tmp/scripts/check-version-pins.sh"
  else
    bash "$tmp/scripts/check-version-pins.sh" "$version"
  fi
  if [[ $dry_run == true ]]; then
    echo "Dry run passed. Would create $tag at $sha and push it to origin."
    echo "No tag created or pushed."
    exit 0
  fi
  git tag -a "$tag" "$sha" -m "$tag"
  git push origin "refs/tags/$tag:refs/tags/$tag"
  echo "Watch https://github.com/$repo/actions/workflows/release.yml for $tag ($sha)"
  exit 0
fi

if [[ $version == *-* ]]; then
  echo "RCs skip pin changes. Review origin/main ($main) before tagging."
  exit 0
fi
if [[ $current == "$version" ]]; then
  echo "Agent already pinned. Tag the merge commit of its release PR."
  exit 0
fi
changes=$(git status --porcelain)
[[ -z $changes ]] || die "prepare needs a clean worktree"
git switch -c "$branch" "$main"
bash scripts/check-version-pins.sh
bash scripts/check-version-pins.sh --set "$version"
bash scripts/check-version-pins.sh "$version"
(cd apps/web && bun test src/lib/agent-image.test.ts)
for module in agent server; do
  (cd "$module" && go vet ./... && go test ./...)
done
for task in typecheck lint format:check test build; do bun run "$task"; done
hk check --all
title="chore(release): pin $version"
git add -- "${pin_files[@]}"
git commit -m "$title"
git push -u origin "refs/heads/$branch:refs/heads/$branch"
gh pr create --repo "$repo" --base main --head "$branch" --title "$title" \
  --body "Pin $version. After merging, tag the merge commit as $tag to publish it. Until then installs keep using the previous release."
