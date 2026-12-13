// Dashboard address inside an organization: orgPath("acme", "/hosts?q=a") is
// "/acme/hosts?q=a". With no path it is the organization's home, "/acme".
export function orgPath(slug: string, path = ""): string {
  return `/${slug}${path === "/" ? "" : path}`;
}
