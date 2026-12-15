// Dashboard address inside an organization: orgPath("acme", "/hosts?q=a") is
// "/dashboard/acme/hosts?q=a". With no path it is the organization's home,
// "/dashboard/acme". Organizations live under /dashboard so no slug can ever
// shadow a top-level route.
export function orgPath(slug: string, path = ""): string {
  return `/dashboard/${slug}${path === "/" ? "" : path}`;
}
