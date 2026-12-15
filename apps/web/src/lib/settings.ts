import { isIP } from "node:net";

import { smtpConfig } from "./email";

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
  const key = env.SW_SECRETS_KEY?.trim();
  if (!key || !/^[A-Za-z0-9+/]{43}=$/.test(key) || Buffer.from(key, "base64").length !== 32) {
    problems.push("Set SW_SECRETS_KEY to a base64-encoded 32-byte key for hosted mode.");
  }
  const proxies = (env.SW_TRUSTED_PROXIES ?? "").split(",").map((entry) => entry.trim()).filter(Boolean);
  if (!proxies.length || proxies.some((entry) => {
    const [address, bits, extra] = entry.split("/");
    const family = isIP(address);
    return !family || extra !== undefined || (bits !== undefined && (!/^\d+$/.test(bits) || Number(bits) > (family === 4 ? 32 : 128)));
  })) problems.push("Set SW_TRUSTED_PROXIES to the trusted proxy addresses or ranges for hosted mode.");
  const privateNetworks = env.SW_NOTIFY_ALLOW_PRIVATE_NETWORKS;
  if (privateNetworks && !/^(?:0|false)$/i.test(privateNetworks)) {
    problems.push("Turn off SW_NOTIFY_ALLOW_PRIVATE_NETWORKS in hosted mode.");
  }
  return problems;
}
