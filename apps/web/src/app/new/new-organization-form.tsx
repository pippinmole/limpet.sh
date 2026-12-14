"use client";

import { OrganizationForm } from "@/components/organization-form";

import { createNewOrganization } from "./actions";

export function NewOrganizationForm() {
  return <OrganizationForm save={createNewOrganization} />;
}
