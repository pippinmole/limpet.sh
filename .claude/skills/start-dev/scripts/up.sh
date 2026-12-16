#!/usr/bin/env bash
# Starts the local dev stack: postgres + migrate + api in Docker, then the
# Next.js dev server natively on the host (NOT in Docker — see the "why not
# web in Docker" note in ../SKILL.md; short version: Turbopack's dev
# filesystem cache and file watcher were found to serve stale builds under
# a Docker bind mount, so `web` was deliberately removed from
# docker-compose.dev.yml).
set -euo pipefail

REPO_ROOT="$(git rev-parse --show-toplevel)"
cd "$REPO_ROOT"

echo "==> Starting postgres, migrate, api, worker via docker compose (rebuilding images from current source)..."
docker compose -f docker-compose.dev.yml up -d --build

echo "==> Waiting for postgres to report healthy..."
for i in $(seq 1 30); do
  status="$(docker inspect --format '{{.State.Health.Status}}' limpet-sh-dev-postgres-1 2>/dev/null || echo "starting")"
  if [ "$status" = "healthy" ]; then
    break
  fi
  sleep 1
done

echo "==> Waiting for the API to answer on :8080..."
for i in $(seq 1 30); do
  if curl -s -o /dev/null http://localhost:8080/ 2>/dev/null; then
    break
  fi
  sleep 1
done

cd "$REPO_ROOT/apps/web"

if [ ! -f .env.local ]; then
  echo "==> apps/web/.env.local missing, creating it from .env.example..."
  cp .env.example .env.local
  # Generate a real secret instead of leaving the placeholder in place —
  # Better Auth needs an actual random value to sign session cookies, and the
  # placeholder in .env.example is intentionally not a usable secret.
  SECRET="$(openssl rand -base64 32)"
  # Portable in-place edit: BSD sed (macOS) and GNU sed (Linux/Git Bash)
  # disagree on `-i` syntax, so write to a temp file instead of relying on it.
  awk -v secret="$SECRET" '{gsub(/^BETTER_AUTH_SECRET=.*/, "BETTER_AUTH_SECRET=" secret); print}' .env.local > .env.local.tmp
  mv .env.local.tmp .env.local
  echo "    Generated a fresh BETTER_AUTH_SECRET."
fi

# A .env.local from the Auth.js days: rename its variables for Better Auth
# (same secret value) and drop AUTH_TRUST_HOST, which Better Auth doesn't use.
if grep -q '^AUTH_SECRET=' .env.local && ! grep -q '^BETTER_AUTH_SECRET=' .env.local; then
  echo "==> Renaming the Auth.js settings in apps/web/.env.local for Better Auth..."
  awk '/^AUTH_TRUST_HOST=/ || /Auth.js won.t trust/ { next }
       { sub(/^AUTH_SECRET=/, "BETTER_AUTH_SECRET="); sub(/^NEXTAUTH_URL=/, "BETTER_AUTH_URL="); print }' \
    .env.local > .env.local.tmp
  mv .env.local.tmp .env.local
fi

# Report emails: the dev worker (docker-compose.dev.yml) renders them through
# this dev server with a fixed dev-only secret. A .env.local made before
# reports existed lacks the pair, so add the values from .env.example.
if ! grep -q '^LIMPET_INTERNAL_RENDER_SECRET=' .env.local; then
  echo "==> Adding the report render settings (LIMPET_INTERNAL_RENDER_SECRET, LIMPET_WEB_INTERNAL_URL) to apps/web/.env.local..."
  {
    echo ""
    grep -E '^LIMPET_(INTERNAL_RENDER_SECRET|WEB_INTERNAL_URL)=' .env.example
  } >> .env.local
fi

echo "==> Installing workspace dependencies (bun install at the repo root, only reinstalls if bun.lock changed)..."
(cd "$REPO_ROOT" && bun install)

echo "==> Starting the Next.js dev server (Turbopack, native — not Docker)..."
echo "    apps/web/next.config.ts already disables experimental.turbopackFileSystemCacheForDev;"
echo "    don't re-enable that without confirming hot reload still works, it's what caused"
echo "    stale builds to survive full dev-server restarts before it was found and disabled."
exec bun run dev
