export function verifyEmail(url: string) {
  return {
    subject: "Verify your email address",
    body: "Confirm that this email address belongs to you. If you didn't request this, you can ignore this message.",
    link: { label: "Verify email address", url },
  };
}
