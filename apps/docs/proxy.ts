import { isMarkdownPreferred, rewritePath } from "fumadocs-core/negotiation";
import { type NextRequest, NextResponse } from "next/server";

const { rewrite: rewriteDocs } = rewritePath("/docs{/*path}", "/llms.mdx/docs{/*path}.md");

/** Serves a docs page as Markdown to clients that ask for it with `Accept: text/markdown`. */
export default function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const markdown =
    isMarkdownPreferred(request) && !/\.(md|txt)$/.test(pathname) && rewriteDocs(pathname);

  if (!markdown) return NextResponse.next();

  // Next.js overwrites `Vary`, so a shared cache has to be told about `Accept`: see README.md.
  return NextResponse.rewrite(new URL(markdown, request.nextUrl));
}

export const config = {
  matcher: "/docs/:path+",
};
