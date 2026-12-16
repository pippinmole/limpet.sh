import { Pool, type PoolClient, type QueryResultRow } from "pg";

// The dashboard reads Postgres directly rather than proxying through the
// Go ingest API — the API's job is the agent protocol and background
// workers (matching, scanning, alerting), not serving dashboard queries.
// Kept on globalThis so dev hot reloads reuse one pool.
const cache = globalThis as typeof globalThis & { _limpetPool?: Pool };

export const pool =
  cache._limpetPool ??
  new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 5,
  });

if (process.env.NODE_ENV !== "production") {
  cache._limpetPool = pool;
}

// What a function that runs its own transaction needs of a PoolClient: one
// connection, so the transaction holds.
export type Db = {
  query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<{ rows: R[] }>;
};

// Run a transaction-owning operation on one connection.
export async function withConnection<T>(change: (db: PoolClient) => Promise<T>): Promise<T> {
  const db = await pool.connect();

  try {
    return await change(db);
  } finally {
    db.release();
  }
}
