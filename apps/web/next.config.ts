import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  reactCompiler: true,
  // The chatcn components ship as TypeScript source from the private workspace package.
  transpilePackages: ["@upkeep/ui"],
  // We self-host via Docker on Dokploy, not Vercel — standalone output
  // produces a minimal server bundle (only the deps actually used) so
  // the production image doesn't need the full node_modules tree.
  output: "standalone",
  // Monorepo: trace from the repo root so hoisted node_modules land in the
  // standalone bundle (server.js then sits at .next/standalone/apps/web/).
  outputFileTracingRoot: path.join(__dirname, "../.."),
  // Turbopack's dev filesystem cache (.next/dev/cache/turbopack, default
  // on since Next 16.1) was found to serve stale compiled output across
  // both a Docker bind mount AND a native run — edits stopped showing up
  // at all, even after a full dev-server restart, until this was disabled
  // and the stale .next dir removed. New/experimental feature, don't
  // re-enable without confirming edits actually hot-reload again first.
  experimental: {
    turbopackFileSystemCacheForDev: false,
  },
};

export default nextConfig;
