# Self-hosted (Dokploy), not Vercel — this relies on next.config.ts's
# `output: "standalone"`, which traces only the deps actually used at
# runtime into .next/standalone, instead of shipping full node_modules.
#
# Build from the repo root (the Turborepo workspace):
#   docker build -f apps/web/Dockerfile .
# Layout follows https://turborepo.dev/docs/guides/tools/docker: prune the
# workspace to `web` and its deps, install from the pruned manifests (a
# cached layer until a package.json or the lockfile changes), then build.

FROM oven/bun:1.4.5-alpine@sha256:da816670775f4c2b4e990b6b1847cf5540dcdc721a42033dd331ce7a88ba6a3b AS base
WORKDIR /app

FROM base AS prune
# Keep in step with the root package.json's turbo devDependency.
RUN bun add --global turbo@2.11.17
COPY . .
RUN turbo prune web --docker

FROM base AS installer
COPY --from=prune /app/out/json/ .
COPY --from=prune /app/out/bun.lock ./bun.lock
RUN bun install --frozen-lockfile
COPY --from=prune /app/out/full/ .
# Build-time-only values; real secrets are injected at runtime below.
# DATABASE_URL/BETTER_AUTH_SECRET aren't read during `next build` itself, but
# some libraries validate env at import time, so stub values keep the
# build hermetic and independent of production credentials.
ENV DATABASE_URL="postgres://build:build@localhost:5432/build"
# hadolint ignore=DL3064
ENV BETTER_AUTH_SECRET="build-time-placeholder-not-used-at-runtime"
RUN bun run turbo run build --filter=web

# Runtime stays on plain node: Next.js's standalone output's server.js is
# just a Node entrypoint, and node:24-alpine (current Active LTS) is
# smaller/more battle-tested for this than pulling bun in just to run it.
FROM node:24.24.0-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS runtime
WORKDIR /app
ENV NODE_ENV=production
# release.yml passes the release version. Read by src/lib/agent-image.ts.
ARG VERSION=dev
ENV LIMPET_BUILD_VERSION=$VERSION
RUN addgroup --system --gid 1001 nodejs && adduser --system --uid 1001 nextjs

# Standalone output is traced from the repo root (outputFileTracingRoot),
# so server.js lives at apps/web/server.js inside it.
COPY --from=installer /app/apps/web/public ./apps/web/public
COPY --from=installer --chown=nextjs:nodejs /app/apps/web/.next/standalone ./
COPY --from=installer --chown=nextjs:nodejs /app/apps/web/.next/static ./apps/web/.next/static

# Numeric, so runtimes that check for a non-root user can verify it.
USER 1001:1001
EXPOSE 3000
ENV PORT=3000
ENV HOSTNAME="0.0.0.0"
CMD ["node", "apps/web/server.js"]
