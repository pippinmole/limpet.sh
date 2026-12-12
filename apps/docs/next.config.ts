import path from "node:path";

import { createMDX } from "fumadocs-mdx/next";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Self-hosted with Docker like apps/web: standalone output, traced from the
  // repo root, so server.js sits at .next/standalone/apps/docs/.
  output: "standalone",
  outputFileTracingRoot: path.join(__dirname, "../.."),
  // Core is the only section, so it is also the landing page.
  async redirects() {
    return [
      { source: "/", destination: "/docs/core", permanent: false },
      { source: "/docs", destination: "/docs/core", permanent: false },
    ];
  },
  // Markdown files sit beside the pages they mirror; app/llms.mdx serves them.
  async rewrites() {
    return [
      { source: "/docs/:path*.md", destination: "/llms.mdx/docs/:path*.md" },
      { source: "/docs/:path*.txt", destination: "/llms.mdx/docs/:path*.txt" },
    ];
  },
};

export default createMDX()(nextConfig);
