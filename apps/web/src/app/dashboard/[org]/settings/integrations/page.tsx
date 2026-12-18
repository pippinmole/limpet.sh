import type { Metadata } from "next";

import { mcpResourceUrl } from "@/lib/auth";
import { requireViewer } from "@/lib/viewer";

import { ConnectClient } from "./connect-client";

export const metadata: Metadata = { title: "Integrations" };

export default async function ConnectPage({ params }: { params: Promise<{ org: string }> }) {
  await requireViewer((await params).org);

  return <ConnectClient url={mcpResourceUrl()} />;
}
