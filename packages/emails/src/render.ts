import { createElement } from "react";
import { render } from "react-email";
import { Layout, type Content } from "./layout";
import { verifyEmail } from "./verify-email";
import { resetPassword } from "./reset-password";
import { invitation } from "./invitation";
import { passwordChanged } from "./password-changed";
import { emailChanged } from "./email-changed";

export type AccountEmail =
  | { kind: "verify-email"; url: string }
  | { kind: "reset-password"; url: string }
  | {
      kind: "invitation";
      url: string;
      organization: string;
      inviter: string;
      role: "owner" | "admin" | "member";
    }
  | { kind: "password-changed"; resetUrl: string }
  | { kind: "email-changed"; newEmail: string };

function content(message: AccountEmail): Content {
  switch (message.kind) {
    case "verify-email":
      return verifyEmail(message.url);
    case "reset-password":
      return resetPassword(message.url);
    case "invitation":
      return invitation(message);
    case "password-changed":
      return passwordChanged(message.resetUrl);
    case "email-changed":
      return emailChanged(message.newEmail);
  }
}

export async function renderEmail(message: AccountEmail) {
  const value = content(message);
  const { subject, body, link } = value;
  const html = await render(createElement(Layout, value));
  const text = [subject, body, link && `${link.label}: ${link.url}`].filter(Boolean).join("\n\n");

  return { subject, html, text };
}
