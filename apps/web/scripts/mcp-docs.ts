import { generateToolDocs, TOOL_DOCS_DIR, writeToolDocs } from "@/lib/mcp/docs";
import { MCP_TOOLS } from "@/lib/mcp/registry";

// `bun run mcp:docs`: writes the MCP tool reference into the docs site.
const files = await generateToolDocs(MCP_TOOLS);

await writeToolDocs(TOOL_DOCS_DIR, files);
console.log(`Wrote ${files.size} files to ${TOOL_DOCS_DIR}`);
