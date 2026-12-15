import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { Cli } from "@/components/home/cli";
import { Features } from "@/components/home/features";
import { Footer } from "@/components/home/footer";
import { FrameDivider, FrameRails } from "@/components/home/frame";
import { Hero } from "@/components/home/hero";
import { Mcp } from "@/components/home/mcp";
import { Navbar } from "@/components/home/navbar";
import { Pricing } from "@/components/home/pricing";
import { installHasUsers } from "@/lib/auth";
import { isHosted } from "@/lib/settings";
import { getAccount, landingPath } from "@/lib/viewer";

// The root layout's title template does not apply to a page beside it, so spell it out.

const description =
  "Know which packages to patch, which ports are really exposed and which container images carry known CVEs, ranked by what attackers are exploiting.";

export function generateMetadata(): Metadata {
  const title = isHosted()
    ? "Security monitoring for your servers | Upkeep"
    : "Self-hosted security monitoring for your servers | Upkeep";

  return {
    title: { absolute: title },
    description,
    openGraph: { title, description, siteName: "upkeep.sh", type: "website" },
  };
}

export default async function Home() {
  const account = await getAccount();

  if (account) redirect(await landingPath(account.userId));

  const hosted = isHosted();
  const canSignUp = hosted || !(await installHasUsers());

  return (
    <div id="top" className="bg-chatcn-bg text-chatcn-fg relative min-h-svh">
      <FrameRails />
      <Navbar canSignUp={canSignUp} />
      <main>
        <Hero hosted={hosted} />
        <FrameDivider />
        <Cli hosted={hosted} />
        <FrameDivider />
        <Features />
        <FrameDivider />
        <Mcp />
        <FrameDivider />
        <Pricing hosted={hosted} />
      </main>
      <FrameDivider />
      <Footer />
    </div>
  );
}
