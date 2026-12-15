import { trustedProxies } from "./client-ip";

import { parseKey } from "./sealed";
import { smtpConfig } from "./smtp-config";

type Environment = Record<string, string | undefined>;

export function isHosted(env: Environment = process.env): boolean {
  return env.SW_HOSTED === "true";
}

// Creating additional organizations is opt-in on self-hosted installations.
export function multipleOrganizations(): boolean {
  return process.env.SW_MULTIPLE_ORGANIZATIONS === "true";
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
    if (!smtpConfig(env)) problems.push("Set SW_SMTP_HOST and SW_SMTP_FROM for hosted mode.");
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    problems.push(error.message);
  }
  try {
    if (!parseKey(env.SW_SECRETS_KEY)) throw new Error("Missing key");
  } catch {
    problems.push("Set SW_SECRETS_KEY to a base64-encoded 32-byte key for hosted mode.");
  }
  try {
    parseKey(env.SW_SECRETS_KEY_PREVIOUS);
  } catch {
    problems.push("SW_SECRETS_KEY_PREVIOUS must be a base64-encoded 32-byte key.");
  }
  try {
    if (!trustedProxies(env.SW_TRUSTED_PROXIES ?? "").length) {
      problems.push("Set SW_TRUSTED_PROXIES to your proxy addresses or ranges for hosted mode.");
    }
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    problems.push(error.message);
  }
  const privateNetworks = env.SW_NOTIFY_ALLOW_PRIVATE_NETWORKS;
  if (privateNetworks && !/^(?:0|false)$/i.test(privateNetworks)) {
    problems.push("Turn off SW_NOTIFY_ALLOW_PRIVATE_NETWORKS in hosted mode.");
  }
  return problems;
}
