#!/usr/bin/env bash
# Builds the static linux/amd64 and linux/arm64 agent binaries the install
# script downloads, plus SHA256SUMS. Same flags as agent/Dockerfile.
#
#   scripts/build-agent-binaries.sh VERSION OUTDIR
#
# Writes OUTDIR/limpet-agent_linux_{amd64,arm64} and OUTDIR/SHA256SUMS (bare
# file names, so `sha256sum -c` works from inside OUTDIR). See
# docs/RELEASING.md.
set -euo pipefail

if [ "$#" -ne 2 ]; then
  echo "usage: $0 VERSION OUTDIR" >&2
  exit 2
fi
version="${1#v}"
mkdir -p "$2"
out="$(cd "$2" && pwd)"
root="$(cd "$(dirname "$0")/.." && pwd)"

for arch in amd64 arm64; do
  (cd "$root/agent" && CGO_ENABLED=0 GOOS=linux GOARCH="$arch" go build -trimpath \
    -ldflags="-s -w -X main.version=$version" -o "$out/limpet-agent_linux_$arch" ./cmd/agent)
done
(cd "$out" && sha256sum limpet-agent_linux_amd64 limpet-agent_linux_arm64 > SHA256SUMS)
