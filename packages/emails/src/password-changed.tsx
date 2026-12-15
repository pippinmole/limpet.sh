export function passwordChanged(url: string) {
  return {
    subject: "Your upkeep.sh password was changed",
    body: "If you didn't change your password, reset it now to secure your account.",
    link: { label: "Request a password reset", url },
  };
}
