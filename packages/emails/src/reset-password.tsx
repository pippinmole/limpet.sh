export function resetPassword(url: string) {
  return {
    subject: "Reset your upkeep.sh password",
    body: "Use this link within one hour to choose a new password. If you didn't request a reset, you can ignore this message.",
    link: { label: "Reset password", url },
  };
}
