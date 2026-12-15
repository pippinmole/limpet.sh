import { createHash, randomBytes } from "node:crypto";
import { headers } from "next/headers";
import { attempt, THROTTLED } from "./throttle";
import { appBaseUrl } from "./auth";
import { withConnection, type Db } from "./db";
import { emailConfigured, sendAccountEmail } from "./email";
import { inTransaction, lockUsers, refuse, type Result } from "./organizations/transaction";
import type { Account } from "./viewer";

const unavailable = "That email address is unavailable.";
const invalid = "This confirmation is invalid or expired.";
const prefix = (id: string) => "change-email:" + id + ":";

function identifier(id: string, token: string) {
  return prefix(id) + createHash("sha256").update(token).digest("hex");
}

// Serialize address changes with deletion, and invalidate any outstanding
// password reset links that went to the previous address.
async function replace(
  db: Db,
  account: Account,
  email: string,
  verified: boolean,
): Promise<Result> {
  const { rows } = await db.query(
    `UPDATE users SET email=$2,email_verified=$3,updated_at=now()
 WHERE id=$1 AND email=$4 AND disabled_at IS NULL AND NOT must_change_password RETURNING id`,
    [account.userId, email, verified, account.email],
  );

  if (!rows.length) return refuse(invalid);

  await db.query(
    "DELETE FROM verifications WHERE identifier LIKE $1 OR (identifier LIKE 'reset-password:%' AND value=$2)",
    [prefix(account.userId) + "%", account.userId],
  );

  return { ok: true };
}

async function change(account: Account, run: (db: Db) => Promise<Result>) {
  try {
    return await withConnection((db) =>
      inTransaction(db, async () => {
        await lockUsers(db, [account.userId]);

        return run(db);
      }),
    );
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "23505")
      return refuse(unavailable);

    throw error;
  }
}

export async function beginEmailChange(account: Account, email: string) {
  const pending = emailConfigured();
  const token = "change-" + randomBytes(32).toString("base64url");
  const result = await change(account, async (db) => {
    const existing = await db.query("SELECT 1 FROM users WHERE lower(email)=$1", [email]);

    if (existing.rows.length) return refuse(unavailable);

    if (!pending) return replace(db, account, email, false);

    if (!(await attempt(db, "verify", email, await headers()))) return refuse(THROTTLED);

    // An opaque single-use confirmation is bound to both addresses and the
    // original account. Only the digest is kept on the server.
    await db.query("DELETE FROM verifications WHERE identifier LIKE $1", [
      prefix(account.userId) + "%",
    ]);
    await db.query(
      `INSERT INTO verifications(identifier,value,expires_at) VALUES ($1,$2,now()+interval '1 hour')`,
      [identifier(account.userId, token), JSON.stringify({ from: account.email, to: email })],
    );

    return { ok: true };
  });

  if (result.ok && pending) {
    const url = new URL("/verify-email", appBaseUrl());

    url.searchParams.set("token", token);
    sendAccountEmail(email, { kind: "verify-email", url: url.href });
  }

  return { ...result, pending };
}

export async function confirmEmailChange(account: Account, token: string) {
  let email = "";
  const result = await change(account, async (db) => {
    const { rows } = await db.query<{ value: string }>(
      "DELETE FROM verifications WHERE identifier=$1 AND expires_at>now() RETURNING value",
      [identifier(account.userId, token)],
    );

    if (!rows[0]) return refuse(invalid);

    const { from, to } = JSON.parse(rows[0].value);

    if (from !== account.email) return refuse(invalid);

    email = to;

    return replace(db, account, email, true);
  });

  if (result.ok) sendAccountEmail(account.email, { kind: "email-changed", newEmail: email });

  return result.ok;
}
