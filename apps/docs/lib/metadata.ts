import { getBreadcrumbItems } from "fumadocs-core/breadcrumb";
import type { Metadata } from "next";

import { ogImageSize } from "@/components/og-image";
import { site } from "@/lib/site";
import { type DocsPage, getPageImage, source } from "@/lib/source";

/** The sidebar heading a page sits under, such as "Get started". */
export function getPageSection(page: DocsPage) {
  const name = getBreadcrumbItems(page.url, source.pageTree, { includeSeparator: true }).at(
    -1,
  )?.name;

  return typeof name === "string" ? name : undefined;
}

/** Everything search engines and link previews read from a docs page's <head>. */
export function getPageMetadata(page: DocsPage): Metadata {
  const { title } = page.data;
  const description = page.data.description ?? site.description;
  const socialTitle = `${title} | Upkeep`;
  const image = {
    url: getPageImage(page).url,
    ...ogImageSize,
    type: "image/png",
    alt: `${title}: ${description}`,
  };

  return {
    title,
    description,
    alternates: {
      canonical: page.url,
      types: { "text/markdown": `${page.url}.md` },
    },
    // Next.js replaces the root layout's openGraph instead of merging it, so this is the whole object.
    openGraph: {
      type: "article",
      url: page.url,
      title: socialTitle,
      description,
      siteName: site.name,
      locale: "en_US",
      section: getPageSection(page),
      images: [image],
    },
    twitter: {
      card: "summary_large_image",
      title: socialTitle,
      description,
      images: [image],
    },
    // Set per page, not in the root layout, where it would contradict the noindex of a 404.
    robots: {
      index: true,
      follow: true,
      "max-image-preview": "large",
      "max-snippet": -1,
    },
  };
}

/** schema.org data for a docs page, ready for a <script type="application/ld+json">. */
export function getPageJsonLd(page: DocsPage) {
  const url = `${site.docsUrl}${page.url}`;
  const home = `${site.docsUrl}/docs/core`;
  const publisher = {
    "@type": "Organization",
    name: site.name,
    url: site.websiteUrl,
    logo: `${site.docsUrl}/apple-icon.png`,
  };

  const graph: object[] = [
    {
      "@type": "TechArticle",
      headline: page.data.title,
      description: page.data.description ?? site.description,
      url,
      mainEntityOfPage: url,
      image: `${site.docsUrl}${getPageImage(page).url}`,
      inLanguage: "en-US",
      articleSection: getPageSection(page),
      author: publisher,
      publisher,
      isPartOf: { "@type": "WebSite", name: `${site.name} documentation`, url: home },
    },
  ];

  if (url !== home) {
    graph.push({
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Documentation", item: home },
        { "@type": "ListItem", position: 2, name: page.data.title, item: url },
      ],
    });
  }

  // Escaped so that page text can never close the script tag.
  return JSON.stringify({ "@context": "https://schema.org", "@graph": graph }).replace(
    /</g,
    "\\u003c",
  );
}
