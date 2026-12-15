import type { AccountEmail } from "./render";

export function invitation({
  organization,
  inviter,
  role,
  url,
}: Extract<AccountEmail, { kind: "invitation" }>) {
  return {
    subject: `Join ${organization.replace(/[\r\n]+/g, " ")} on upkeep.sh`,
    body: `${inviter} invited you to join ${organization} with the role of ${role}. This invitation expires in 7 days.`,
    link: { label: "View invitation", url },
  };
}
