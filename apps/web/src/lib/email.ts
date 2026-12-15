import { renderEmail, type AccountEmail } from "@upkeep/emails";
import { after } from "next/server";
import { createTransport } from "nodemailer";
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
  const host = env.SW_SMTP_HOST?.trim();

  if (!host) return null;

  const from = env.SW_SMTP_FROM?.trim();

  if (!z.email().safeParse(from).success || !from || /[\r\n]/.test(env.SW_SMTP_FROM ?? ""))
    throw new Error("SW_SMTP_FROM must be a single email address.");

  const rawPort = env.SW_SMTP_PORT?.trim() || "587";
  const port = Number(rawPort);

  if (!/^\d+$/.test(rawPort) || port < 1 || port > 65535)
    throw new Error("SW_SMTP_PORT must be a port between 1 and 65535.");

  const security = env.SW_SMTP_SECURITY?.trim() || "starttls";

  if (!["tls", "starttls", "none"].includes(security))
    throw new Error("SW_SMTP_SECURITY must be starttls, tls or none.");

  const user = env.SW_SMTP_USERNAME?.trim();
  const pass = env.SW_SMTP_PASSWORD?.trim() ? env.SW_SMTP_PASSWORD : undefined;

  if (Boolean(user) !== Boolean(pass))
    throw new Error("Set SW_SMTP_USERNAME and SW_SMTP_PASSWORD together.");

  if (user && security === "none")
    throw new Error("SW_SMTP_SECURITY must be tls or starttls to send credentials.");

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

export function emailConfigured(): boolean {
  return smtpConfig(process.env) !== null;
}

// Never expose delivery timing or log transport errors containing account links.
export function sendAccountEmail(to: string, message: AccountEmail): void {
  const config = smtpConfig(process.env);

  if (!config) return;

  const { from, ...options } = config;

  after(async () => {
    try {
      const mail = await renderEmail(message);

      await createTransport(options).sendMail({ from, to: { name: "", address: to }, ...mail });
    } catch {
      console.error("Account email delivery failed", message.kind);
    }
  });
}
