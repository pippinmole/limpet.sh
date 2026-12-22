# Self-hosted like apps/web, and built the same way: see apps/web/Dockerfile
# for why each stage is there.
#
# Build from the repo root (the Turborepo workspace):
#   docker build -f apps/docs/Dockerfile .

FROM oven/bun:1.4.5-alpine@sha256:da816670775f4c2b4e990b6b1847cf5540dcdc721a42033dd331ce7a88ba6a3b AS base
WORKDIR /app

FROM base AS prune
# Keep in step with the root package.json's turbo devDependency.
RUN bun add --global turbo@2.11.14
COPY . .
RUN turbo prune docs --docker

FROM base AS installer
COPY --from=prune /app/out/json/ .
COPY --from=prune /app/out/bun.lock ./bun.lock
RUN bun install --frozen-lockfile
COPY --from=prune /app/out/full/ .
RUN bun run turbo run build --filter=docs

FROM node:24.24.0-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS runtime
WORKDIR /app
ENV NODE_ENV=production
RUN addgroup --system --gid 1001 nodejs && adduser --system --uid 1001 nextjs

# Standalone output is traced from the repo root (outputFileTracingRoot),
# so server.js lives at apps/docs/server.js inside it.
COPY --from=installer --chown=nextjs:nodejs /app/apps/docs/.next/standalone ./
COPY --from=installer --chown=nextjs:nodejs /app/apps/docs/.next/static ./apps/docs/.next/static

# Numeric, so runtimes that check for a non-root user can verify it.
USER 1001:1001
EXPOSE 3000
ENV PORT=3000
ENV HOSTNAME="0.0.0.0"
CMD ["node", "apps/docs/server.js"]
