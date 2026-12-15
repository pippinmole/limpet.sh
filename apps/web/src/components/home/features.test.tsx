import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { Features } from "./features";

test("every feature card has a preview, hidden from assistive tech and labeled as example data", () => {
  const html = renderToStaticMarkup(<Features />);
  const cards = html.split("<li ").slice(1);

  expect(cards).toHaveLength(6);

  for (const card of cards) expect(card).toMatch(/^[^>]*><div aria-hidden="true"/);

  expect(html).toContain("Previews show example data.");
});
