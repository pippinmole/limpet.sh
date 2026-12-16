import { renderEmail, type AccountEmail } from "@limpet/emails";
import { after } from "next/server";
import { createTransport } from "nodemailer";
import { smtpConfig } from "./smtp-config";

export { smtpConfig, type SmtpConfig } from "./smtp-config";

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
