import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { channelType } from "./notifiers";

const prefix = "sealed:v1:";

export function parseKey(value?: string): Buffer | null {
  if (!value) return null;

  const key = Buffer.from(value, "base64");

  if (key.length !== 32 || key.toString("base64") !== value)
    throw new Error("Expected a 32-byte key encoded in base64.");

  return key;
}

export function seal(plain: string, workspaceId: string): string {
  const key = parseKey(process.env.LIMPET_SECRETS_KEY);

  if (!key) {
    if (process.env.LIMPET_SECRETS_KEY_PREVIOUS) throw new Error("LIMPET_SECRETS_KEY is not set");

    return plain;
  }

  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);

  cipher.setAAD(Buffer.from(workspaceId));

  return (
    prefix +
    Buffer.concat([nonce, cipher.update(plain), cipher.final(), cipher.getAuthTag()]).toString(
      "base64",
    )
  );
}

export function open(value: string, workspaceId: string): string {
  if (!value.startsWith(prefix)) return value;

  const key = parseKey(process.env.LIMPET_SECRETS_KEY);

  if (!key) throw new Error("LIMPET_SECRETS_KEY is not set");

  const body = Buffer.from(value.slice(prefix.length), "base64");

  if (body.length >= 28) {
    for (const candidate of [key, parseKey(process.env.LIMPET_SECRETS_KEY_PREVIOUS)]) {
      if (!candidate) continue;

      try {
        const cipher = createDecipheriv("aes-256-gcm", candidate, body.subarray(0, 12));

        cipher.setAAD(Buffer.from(workspaceId));
        cipher.setAuthTag(body.subarray(-16));

        return Buffer.concat([cipher.update(body.subarray(12, -16)), cipher.final()]).toString(
          "utf8",
        );
      } catch {
        /* Try the previous key during rotation. */
      }
    }
  }

  throw new Error("Cannot decrypt channel value.");
}

// Secret fields are always write-only. Only admins editing a channel need
// the sensitive fields that stay in the config, such as a webhook URL.
export function channelConfig(
  type: string,
  workspaceId: string,
  config: Record<string, string>,
  mode: "seal" | "open" | "hide",
) {
  const result = { ...config };

  for (const field of channelType(type)?.fields ?? []) {
    if (!field.sealed || !Object.hasOwn(result, field.key)) continue;

    if (mode === "hide") delete result[field.key];
    else result[field.key] = (mode === "open" ? open : seal)(result[field.key], workspaceId);
  }

  return result;
}

export function channelSecrets(workspaceId: string, secrets: Record<string, string>) {
  return Object.fromEntries(Object.entries(secrets).map(([k, v]) => [k, seal(v, workspaceId)]));
}
