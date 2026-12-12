import { RootProvider } from "fumadocs-ui/provider/next";
import type { Metadata } from "next";
import { Inter } from "next/font/google";

import "./global.css";
import { site } from "@/lib/site";

const inter = Inter({
  subsets: ["latin"],
});

const title = `${site.name} documentation`;

export const metadata: Metadata = {
  metadataBase: new URL(site.docsUrl),
  title: {
    default: title,
    template: `%s | ${site.name}`,
  },
  description: site.description,
  openGraph: {
    title,
    description: site.description,
    siteName: site.name,
    type: "website",
  },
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
