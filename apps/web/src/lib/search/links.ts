// Destinations for search results, inside the organization. Plain functions
// with no imports, so the result mapping stays testable and client-safe. They
// mirror components/vuln/links.tsx (vulnHref) and
// components/docker-fleet/links.ts (repoHref), which pull in React and the
// database pool respectively.

export function vulnDetailHref(vulnKey: string): string {
  return `/vulnerabilities/${encodeURIComponent(vulnKey)}`;
}

export function packageHref(name: string): string {
  return `/packages/${encodeURIComponent(name)}`;
}

// Repository names contain slashes, one [...repo] segment each.
export function imageRepoHref(repo: string): string {
  return `/images/${repo.split("/").map(encodeURIComponent).join("/")}`;
}

// The filtered fleet lists, for "show everything matching".
export function listHref(list: "vulnerabilities" | "packages" | "images", q: string): string {
  return `/${list}?q=${encodeURIComponent(q)}`;
}
