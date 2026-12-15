import { expect, test } from "bun:test";
import { renderEmail, type AccountEmail } from "./render";

const url = "https://example.com/verify?token=" + "abcd".repeat(80) + "&next=%2Faccount";
const newEmail = "new@example.com";
const cases: [AccountEmail, string, string[]][] = [
  [{ kind: "verify-email", url }, "Verify your email address", [url]],
  [{ kind: "reset-password", url }, "Reset your upkeep.sh password", [url]],
  [
    { kind: "invitation", url, organization: "Acme", inviter: "Jo", role: "admin" },
    "Join Acme on upkeep.sh",
    [url, "Jo", "Acme", "admin"],
  ],
  [{ kind: "password-changed", resetUrl: url }, "Your upkeep.sh password was changed", [url]],
  [{ kind: "email-changed", newEmail }, "Your upkeep.sh email address was changed", [newEmail]],
];

for (const [message, subject, content] of cases) {
  test(message.kind, async () => {
    const mail = await renderEmail(message);

    expect(mail.subject).toBe(subject);

    for (const part of content) {
      expect(mail.text).toContain(part);
      expect(mail.html).toContain(part.replaceAll("&", "&amp;"));
    }
  });
}

test("invitation names are text, never markup or headers", async () => {
  const mail = await renderEmail({
    kind: "invitation",
    url,
    organization: "<b>x</b>\r\nBcc: a@b.c",
    inviter: "Jo",
    role: "member",
  });

  expect(mail.subject).not.toMatch(/[\r\n]/);
  expect(mail.html).toContain("&lt;b&gt;x&lt;/b&gt;");
  expect(mail.html).not.toContain("<b>x</b>");
});
