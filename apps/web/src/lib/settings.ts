import { trustedProxies } from "./client-ip";

import { parseKey } from "./sealed";
import { smtpConfig } from "./smtp-config";

type Environment = Record<string, string | undefined>;

export function isHosted(env: Environment = process.env): boolean {
  return env.LIMPET_HOSTED === "true";
}

export function ownerLimit(): number | null {
  return isHosted() ? 3 : null;
}

export function newOrganizationHostLimit(): number | null {
  return isHosted() ? 5 : null;
}

export function startupProblems(env: Environment): string[] {
  if (!isHosted(env)) return [];

  const problems: string[] = [];

  try {
    if (!smtpConfig(env))
      problems.push("Set LIMPET_SMTP_HOST and LIMPET_SMTP_FROM for hosted mode.");
  } catch (error) {
    if (!(error instanceof Error)) throw error;

    problems.push(error.message);
  }

  try {
    if (!parseKey(env.LIMPET_SECRETS_KEY)) throw new Error("Missing key");
  } catch {
    problems.push("Set LIMPET_SECRETS_KEY to a base64-encoded 32-byte key for hosted mode.");
  }

  try {
    parseKey(env.LIMPET_SECRETS_KEY_PREVIOUS);
  } catch {
    problems.push("LIMPET_SECRETS_KEY_PREVIOUS must be a base64-encoded 32-byte key.");
  }

  try {
    if (!trustedProxies(env.LIMPET_TRUSTED_PROXIES ?? "").length) {
      problems.push(
        "Set LIMPET_TRUSTED_PROXIES to your proxy addresses or ranges for hosted mode.",
      );
    }
  } catch (error) {
    if (!(error instanceof Error)) throw error;

    problems.push(error.message);
  }

  const privateNetworks = env.LIMPET_NOTIFY_ALLOW_PRIVATE_NETWORKS;

  if (privateNetworks && !/^(?:0|false)$/i.test(privateNetworks)) {
    problems.push("Turn off LIMPET_NOTIFY_ALLOW_PRIVATE_NETWORKS in hosted mode.");
  }

  return problems;
}
