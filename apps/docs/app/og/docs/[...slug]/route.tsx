import { notFound } from "next/navigation";
import { ImageResponse } from "next/og";

import { OgImage, ogImageSize } from "@/components/og-image";
import { getPageSection } from "@/lib/metadata";
import { getPageImage, source } from "@/lib/source";

export const revalidate = false;

export async function GET(_req: Request, { params }: RouteContext<"/og/docs/[...slug]">) {
  const { slug } = await params;
  const page = source.getPage(slug.slice(0, -1));

  if (!page) notFound();

  return new ImageResponse(
    <OgImage
      title={page.data.title}
      description={page.data.description}
      section={getPageSection(page)}
    />,
    ogImageSize,
  );
}

export function generateStaticParams() {
  return source.getPages().map((page) => ({
    slug: getPageImage(page).segments,
  }));
}
