import { revalidatePath } from "next/cache";

// Called by every server action under app/dashboard/[org] after a change. It clears
// the pages of all organizations, not just the one that changed: no page
// data is cached between requests, so that only costs the caller's browser
// a fresh render. Not in a "use server" file, where it would be an action
// anyone could call.
export function refreshOrganization(): void {
  revalidatePath("/dashboard/[org]", "layout");
}
