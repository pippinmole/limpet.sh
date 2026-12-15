import { Pool } from "pg";

// The dashboard reads Postgres directly rather than proxying through the
// Go ingest API — the API's job is the agent protocol and background
// workers (matching, scanning, alerting), not serving dashboard queries.
// Kept on globalThis so dev hot reloads reuse one pool.
const cache = globalThis as typeof globalThis & { _swPool?: Pool };

export const pool =
  cache._swPool ??
  new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 5,
  });

if (process.env.NODE_ENV !== "production") {
  cache._swPool = pool;
}
