import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MCP_TOOLS } from "@/lib/mcp/registry";

const src = join(import.meta.dir, "../../../src");
const app = join(src, "app");
const org = join(app, "dashboard", "[org]");

function paths(root: string, file: string) {
  return [...new Bun.Glob("**/" + file + ".{ts,tsx,js,jsx}").scanSync({ cwd: root, dot: true })]
    .map((path) => "/" + path.slice(0, path.lastIndexOf("/") + 1).replace(/\/$/, ""))
    .sort();
}

export const pages = () => paths(org, "page");
export const globalPages = () =>
  paths(app, "page").filter((p) => p !== "/dashboard/[org]" && !p.startsWith("/dashboard/[org]/"));
export const routeHandlers = () => paths(app, "route");
export const mcpTools = () => MCP_TOOLS.map((tool) => tool.name).sort();

export function serverActions() {
  const names: string[] = [];

  for (const file of new Bun.Glob("**/*.{ts,tsx,js,jsx}").scanSync({ cwd: src, dot: true })) {
    if (/\.(test|spec)\.[jt]sx?$/.test(file)) continue;

    const source = readFileSync(join(src, file), "utf8");
    const directives = source.match(/(?:^|[;{])\s*["']use server["']/gm);

    if (!directives) continue;

    // Do not silently skip a new inline action: it needs a callable case.
    if (directives.length !== 1 || !/^\s*["']use server["']/.test(source))
      throw new Error("Check inline actions in " + file);

    const parser = new Bun.Transpiler({ loader: file.endsWith("x") ? "tsx" : "ts" });

    for (const name of parser.scan(source).exports)
      names.push(file.startsWith("app/dashboard/[org]/") ? name : file + "#" + name);
  }

  if (names.length !== new Set(names).size)
    throw new Error("Action names must identify unique cases");

  return names.sort();
}
