import type { MetadataRoute } from "next";

import { site } from "@/lib/site";
import { docsLlms, source } from "@/lib/source";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const pages = source.getPages().map((page) => ({
    url: `${site.docsUrl}${page.url}`,
    changeFrequency: "weekly" as const,
    priority: 0.7,
  }));

  // llms.txt, llms-full.txt and the Markdown of each page.
  const files = (await docsLlms.files()).map((file) => ({
    url: `${site.docsUrl}${file}`,
    changeFrequency: "weekly" as const,
    priority: 0.3,
  }));

  return [...pages, ...files];
}
