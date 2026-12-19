#!/bin/sh
# Exercise the real enrollment UI with in-memory responses and dummy inputs.
set -eu
cd "$(dirname "$0")/../agent"
tmp=$(mktemp -d)
trap 'rm -f "$tmp/preview"; rmdir "$tmp"' EXIT
echo "Offline preview. Try https://api.example.com and token demo (or reject for an error)."
case "${1:-mac}" in
  mac)
    go test -tags preview -c -o "$tmp/preview" ./cmd/agent
    LIMPET_PREVIEW=1 "$tmp/preview"
    ;;
  ubuntu)
    CGO_ENABLED=0 GOOS=linux go test -tags preview -c -o "$tmp/preview" ./cmd/agent
    docker run --rm -it --network none -e LIMPET_PREVIEW=1 -e TERM="${TERM:-xterm-256color}" \
      -v "$tmp/preview:/preview:ro" ubuntu:24.04 /preview
    ;;
  *) echo "Usage: $0 [mac|ubuntu]" >&2; exit 2 ;;
esac
