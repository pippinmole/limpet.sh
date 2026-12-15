"use client";

import Link from "next/link";

import { orgPath } from "@/lib/organizations/path";

import { useViewer } from "./viewer-context";

// Turns a path inside the organization ("/hosts") into its address
// (/dashboard/acme/hosts), for the organization being viewed. Server code uses
// orgPath(viewer.slug, path).
export function useOrgPath(): (path: string) => string {
  const { slug } = useViewer();

  return (path) => orgPath(slug, path);
}

// next/link to a page of the organization being viewed. Every link between
// the pages under app/dashboard/[org] is one of these, with the organization left out
// of href. Server components can render it too.
export function OrgLink({
  href,
  ...props
}: Omit<React.ComponentProps<typeof Link>, "href"> & { href: string }) {
  return <Link {...props} href={useOrgPath()(href)} />;
}
