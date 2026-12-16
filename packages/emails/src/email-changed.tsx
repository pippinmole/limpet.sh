export function emailChanged(newEmail: string) {
  return {
    subject: "Your limpet.sh email address was changed",
    body: `Your new email address is ${newEmail}. If you didn't make this change, contact your administrator immediately.`,
  };
}
