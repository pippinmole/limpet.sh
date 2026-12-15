import { createHash } from "node:crypto";
import { clientIp, trustedProxies } from "./client-ip";
import type { Db } from "./db";

export const THROTTLED = "Too many attempts. Try again in a few minutes.";

export async function hit(
  db: Db,
  key: string,
  limit: number,
  windowSeconds: number,
): Promise<{ ok: boolean; retryAfter: number }> {
  const { rows } = await db.query<{ ok: boolean; retryAfter: number }>(
    `WITH expired AS (
  DELETE FROM throttles WHERE key IN (
    SELECT key FROM throttles WHERE key <> $1 AND window_start < now()-interval '1 day'
    ORDER BY window_start LIMIT 100 FOR UPDATE SKIP LOCKED
  )
 )
 INSERT INTO throttles (key,window_start,count) VALUES ($1,now(),1)
 ON CONFLICT (key) DO UPDATE SET
  count=CASE WHEN throttles.window_start <= now()-make_interval(secs=>$3)
             THEN 1 ELSE throttles.count+1 END,
  window_start=CASE WHEN throttles.window_start <= now()-make_interval(secs=>$3)
                    THEN now() ELSE throttles.window_start END
 RETURNING count <= $2 AS ok,
  CASE WHEN count <= $2 THEN 0
       ELSE ceil(extract(epoch FROM window_start+make_interval(secs=>$3)-now()))::int END AS "retryAfter"`,
    [key, limit, windowSeconds],
  );

  return rows[0];
}

const limits = {
  signup: { ip: 5, address: 3 },
  signin: { ip: 30, address: 50 },
  verify: { ip: 10, address: 3 },
  reset: { ip: 10, address: 3 },
  invite: { ip: 30, address: 3 },
};

export async function attempt(
  db: Db,
  kind: keyof typeof limits,
  address: string,
  headers?: Headers,
): Promise<boolean> {
  const ip = headers && clientIp(headers, trustedProxies());
  const seconds = kind === "signin" ? 900 : 3600;
  const limit = limits[kind];
  const hash = (s: string) => createHash("sha256").update(s).digest("hex");

  if (ip && !(await hit(db, kind + ":ip:" + hash(ip), limit.ip, seconds)).ok) return false;

  let name = address.trim().toLowerCase();

  // Username and email are two ways to sign into the same account.
  if (kind === "signin" && !name.includes("@")) {
    const { rows } = await db.query<{ email: string }>(
      "SELECT email FROM users WHERE username=$1",
      [name],
    );

    name = rows[0]?.email.toLowerCase() ?? name;
  }

  const key = kind + ":address:" + hash(name);

  if (ip && kind === "signin" && !(await hit(db, key + ":" + hash(ip), 10, seconds)).ok)
    return false;

  return (await hit(db, key, limit.address, kind === "invite" ? 86400 : seconds)).ok;
}
