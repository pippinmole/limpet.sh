import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { ChartBackdrop } from "./chart-backdrop";

test("the backdrop is hidden from assistive tech and cannot be reached", () => {
  const html = renderToStaticMarkup(<ChartBackdrop />);

  expect(html).toStartWith('<div aria-hidden="true" inert=""');
  expect(html).toContain("pointer-events-none");
  expect(html).not.toMatch(/<(a|button|input|h[1-6])\b|tabindex/);
});
