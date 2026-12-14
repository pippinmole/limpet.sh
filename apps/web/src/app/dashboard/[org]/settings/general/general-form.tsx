"use client";

import { OrganizationForm } from "@/components/organization-form";
import { useViewer } from "@/components/viewer-context";

import { saveOrganization } from "./actions";

export function GeneralForm({ workspaceId, name }: { workspaceId: string; name: string }) {
  const { slug, isOwner } = useViewer();

  return (
    <OrganizationForm
      initial={{ name, slug }}
      readOnly={!isOwner}
      save={(input) => saveOrganization(slug, workspaceId, input)}
    />
  );
}
