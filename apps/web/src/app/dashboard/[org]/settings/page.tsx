import { redirect } from "next/navigation";

import { settingsSections } from "@/components/layout/settings-sections";
import { orgPath } from "@/lib/organizations/path";
import { requireViewer } from "@/lib/viewer";

// No settings overview yet: open the first section.
export default async function SettingsPage({ params }: { params: Promise<{ org: string }> }) {
  const { slug } = await requireViewer((await params).org);

  redirect(orgPath(slug, settingsSections[0].url));
}
