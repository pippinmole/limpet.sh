import { RootProvider } from "fumadocs-ui/provider/next";
import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";

import "./global.css";
import { site } from "@/lib/site";

const inter = Inter({
  subsets: ["latin"],
});

const title = "Documentation | Upkeep";

export const metadata: Metadata = {
  metadataBase: new URL(site.docsUrl),
  title: {
    default: title,
    template: "%s | Upkeep",
  },
  description: site.description,
  applicationName: site.name,
  openGraph: {
    title,
    description: site.description,
    siteName: site.name,
    type: "website",
  },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#0a0a0a" },
  ],
};

export default function Layout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={inter.className} suppressHydrationWarning>
      <body className="flex min-h-screen flex-col">
        <RootProvider>{children}</RootProvider>
      </body>
    </html>
  );
}
