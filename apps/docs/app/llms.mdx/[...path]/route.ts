import { docsLlms } from "@/lib/source";

export const revalidate = false;
// Other paths are 404s, never cached responses.
export const dynamicParams = false;

export async function GET(_req: Request, { params }: RouteContext<"/llms.mdx/[...path]">) {
  const { path } = await params;

  return (await docsLlms.serve(`/${path.join("/")}`)) ?? new Response(null, { status: 404 });
}

export async function generateStaticParams() {
  const files = await docsLlms.files();

  return (
    files
      // /llms.txt and /llms-full.txt have their own routes.
      .filter((file) => !/^\/llms(-full)?\.txt$/.test(file))
      .map((file) => ({ path: decodeURI(file).slice(1).split("/") }))
  );
}
