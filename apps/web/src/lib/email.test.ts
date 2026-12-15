/// <reference types="bun" />
import { expect, mock, spyOn, test } from "bun:test";

let afterResponse: (() => Promise<void>) | undefined;
const sendMail = mock(async (_mail: unknown) => {
  throw new Error("https://secret-link");
});

mock.module("next/server", () => ({
  after: (fn: () => Promise<void>) => {
    afterResponse = fn;
  },
}));
mock.module("nodemailer", () => ({ createTransport: () => ({ sendMail }) }));
const { smtpConfig, emailConfigured, sendAccountEmail } = await import("./email");
const env = { SW_SMTP_HOST: "smtp.example.com", SW_SMTP_FROM: "from@example.com" };
const credentials = { SW_SMTP_USERNAME: "user", SW_SMTP_PASSWORD: "password" };

test("optional SMTP, mandatory STARTTLS by default", () => {
  expect(smtpConfig({ SW_SMTP_HOST: " " })).toBeNull();
  expect(smtpConfig({ ...env, SW_SMTP_PORT: "", SW_SMTP_SECURITY: "" })).toEqual({
    host: env.SW_SMTP_HOST,
    from: env.SW_SMTP_FROM,
    port: 587,
    secure: false,
    requireTLS: true,
    ignoreTLS: false,
  });
  expect(
    smtpConfig({ ...env, ...credentials, SW_SMTP_SECURITY: "tls", SW_SMTP_PORT: "465" }),
  ).toMatchObject({ port: 465, secure: true, auth: { user: "user", pass: "password" } });
  expect(smtpConfig({ ...env, SW_SMTP_SECURITY: "none" })).toMatchObject({
    secure: false,
    ignoreTLS: true,
    requireTLS: false,
  });
});
test("rejects bad SMTP settings", () => {
  for (const bad of ["", "a@b.com,b@c.com", "a@b.com\r\nBcc: b@c.com", "bad"])
    expect(() => smtpConfig({ ...env, SW_SMTP_FROM: bad })).toThrow("SW_SMTP_FROM");

  for (const bad of ["0", "65536", "-1", "1.5", "abc"])
    expect(() => smtpConfig({ ...env, SW_SMTP_PORT: bad })).toThrow("SW_SMTP_PORT");

  expect(() => smtpConfig({ ...env, SW_SMTP_SECURITY: "bad" })).toThrow("SW_SMTP_SECURITY");

  for (const bad of [
    { SW_SMTP_USERNAME: "user" },
    { SW_SMTP_PASSWORD: "password" },
    { ...credentials, SW_SMTP_SECURITY: "none" },
  ])
    expect(() => smtpConfig({ ...env, ...bad })).toThrow("SW_SMTP");
});
test("disabled skips, enabled schedules delivery and redacts errors", async () => {
  const log = spyOn(console, "error").mockImplementation(() => {});
  const old = process.env;

  try {
    process.env = { ...old, SW_SMTP_HOST: "" };
    const send = () =>
      sendAccountEmail("user@example.com", { kind: "verify-email", url: "https://secret-link" });

    expect(emailConfigured()).toBe(false);
    send();
    expect(afterResponse).toBeUndefined();
    process.env = { NODE_ENV: "test", ...env };
    expect(emailConfigured()).toBe(true);
    send();
    expect(sendMail).not.toHaveBeenCalled();
    await afterResponse!();
    expect(sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        from: env.SW_SMTP_FROM,
        to: { name: "", address: "user@example.com" },
        text: expect.stringContaining("https://secret-link"),
      }),
    );
    expect(log).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(log.mock.calls)).not.toContain("secret-link");
  } finally {
    process.env = old;
    log.mockRestore();
  }
});
