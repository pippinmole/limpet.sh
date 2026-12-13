import type { Metadata } from "next";
import Link from "next/link";

import { AuthShell } from "./login/auth-shell";

export const metadata: Metadata = { title: "Not found" };

// Every 404, including an organization the person isn't in. It has to read
// the same as one that doesn't exist, so it says nothing about the address.
export default function NotFound() {
  return (
    <AuthShell
      title="Page not found"
      description="It doesn't exist, or you don't have access to it."
      footer={
        <Link href="/" className="text-chatcn-fg font-medium hover:underline">
          Go to the start page
        </Link>
      }
    >
      <p className="text-chatcn-fg-muted text-sm">
        Check the address, or sign in with the account that has access.
      </p>
    </AuthShell>
  );
}
