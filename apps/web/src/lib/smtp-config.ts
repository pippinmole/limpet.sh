import { z } from "zod";

export type SmtpConfig = {
  host: string;
  port: number;
  from: string;
  secure: boolean;
  requireTLS: boolean;
  ignoreTLS: boolean;
  auth?: { user: string; pass: string };
};

export function smtpConfig(env: Record<string, string | undefined>): SmtpConfig | null {
  const host = env.LIMPET_SMTP_HOST?.trim();

  if (!host) return null;

  const from = env.LIMPET_SMTP_FROM?.trim();

  if (!z.email().safeParse(from).success || !from || /[\r\n]/.test(env.LIMPET_SMTP_FROM ?? ""))
    throw new Error("LIMPET_SMTP_FROM must be a single email address.");

  const rawPort = env.LIMPET_SMTP_PORT?.trim() || "587";
  const port = Number(rawPort);

  if (!/^\d+$/.test(rawPort) || port < 1 || port > 65535)
    throw new Error("LIMPET_SMTP_PORT must be a port between 1 and 65535.");

  const security = env.LIMPET_SMTP_SECURITY?.trim() || "starttls";

  if (!["tls", "starttls", "none"].includes(security))
    throw new Error("LIMPET_SMTP_SECURITY must be starttls, tls or none.");

  const user = env.LIMPET_SMTP_USERNAME?.trim();
  const pass = env.LIMPET_SMTP_PASSWORD?.trim() ? env.LIMPET_SMTP_PASSWORD : undefined;

  if (Boolean(user) !== Boolean(pass))
    throw new Error("Set LIMPET_SMTP_USERNAME and LIMPET_SMTP_PASSWORD together.");

  if (user && security === "none")
    throw new Error("LIMPET_SMTP_SECURITY must be tls or starttls to send credentials.");

  return {
    host,
    port,
    from,
    secure: security === "tls",
    requireTLS: security === "starttls",
    ignoreTLS: security === "none",
    ...(user && pass ? { auth: { user, pass } } : {}),
  };
}
