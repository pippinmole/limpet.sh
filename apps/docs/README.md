# docs

The documentation site for limpet.sh, served at `docs.limpet.sh`. Built with [Next.js](https://nextjs.org) and
[Fumadocs](https://fumadocs.dev); the theme and layout started from the docs app in
[another MIT-licensed project](./LICENSE.md).

```sh
bun install       # from the repo root
bun run dev       # in apps/docs, http://localhost:3002
bun run build
```

## Add a page

Put an `.mdx` file in `content/docs/core/`. Its path is its URL: `content/docs/core/install.mdx` is
`/docs/core/install`.

```mdx
---
title: Install the agent
description: Shown under the title, in search results and in llms.txt.
icon: Download
---

Write Markdown here.
```

- `title` is required. `icon` is a [Lucide](https://lucide.dev/icons) icon name.
- Set `full: true` in the frontmatter for a wide page without a table of contents.
- Link to other pages by file path (`[Install](./install.mdx)`) or by URL (`/docs/core/install`).
- The sidebar lists new pages automatically, in alphabetical order. To set the order, name them in
  `content/docs/core/meta.json` before the `"..."` entry. A subfolder becomes a sidebar group, and can have its
  own `meta.json`.

`content/docs/core/mcp-tools/` is generated from the MCP tool definitions in `apps/web`. Don't edit it: run
`bun run mcp:docs` in `apps/web`, which rewrites the whole folder, and commit the result.

These components work in any page without an import: `Callout`, `Card`/`Cards`, `Steps`/`Step`, `Tabs`/`Tab`,
`Accordions`/`Accordion`, `Files`/`Folder`/`File`, `TypeTable` and `ImageZoom`. Add more in `mdx-components.tsx`.

To add a second section beside Core, create `content/docs/<name>/` with a `meta.json` that sets `"root": true`, and
add the folder to `content/docs/meta.json`.

## Generated from the pages

Every page is picked up by all of these, with nothing to update by hand:

- `/llms.txt`, `/llms-full.txt` and `/docs/core/llms-full.txt`, for AI agents
- `/docs/<page>.md`, the Markdown of a page, also served at the page's own URL for `Accept: text/markdown`
- `/sitemap.xml`, which lists the pages and the files above
- `/og/docs/<page>/image.png`, the social preview image, drawn by `components/og-image.tsx`
- The canonical link, social tags and schema.org data in each page's `<head>`, from `lib/metadata.ts`
- `/api/search`, the search index

A page's own URL answers with HTML or Markdown depending on the `Accept` header, but Next.js does not let us send
`Vary: Accept`. If a CDN caches the HTML, add `Accept` to its cache key for `/docs/*`.

## Dependencies

`zod` is not imported here. It is listed so that `fumadocs-ui` and `fumadocs-mdx` resolve the same version of it;
otherwise Bun installs `fumadocs-core` twice, and `page.data` loses its types.

The site's name, domain and GitHub URL are in `lib/site.ts`.

## Docker

```sh
docker build -f apps/docs/Dockerfile .   # from the repo root
```
