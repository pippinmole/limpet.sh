import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { Children, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { Navbar } from "@/components/home/navbar";
import { Pricing } from "@/components/home/pricing";
import * as auth from "@/lib/auth";
import * as viewer from "@/lib/viewer";

import Home from "./page";

mock.module("@limpet/ui/components/chatcn/menu", () => ({
  Menu: () => null,
  MenuContent: () => null,
  MenuItem: () => null,
  MenuRadioGroup: () => null,
  MenuRadioItem: () => null,
  MenuTrigger: () => null,
}));

const originalMode = process.env.LIMPET_HOSTED;

afterEach(() => {
  if (originalMode === undefined) delete process.env.LIMPET_HOSTED;
  else process.env.LIMPET_HOSTED = originalMode;
});

async function renderLanding(hosted: boolean, hasUsers: boolean) {
  process.env.LIMPET_HOSTED = String(hosted);
  using _account = spyOn(viewer, "getAccount").mockResolvedValue(null);
  using _users = spyOn(auth, "installHasUsers").mockResolvedValue(hasUsers);

  return renderToStaticMarkup(<>{landingSections(await Home())}</>);
}

// Render the sections that communicate deployment and sign-up choices.
// The production browser check covers the rest of the interactive page.
function landingSections(node: ReactNode): ReactNode {
  if (!isValidElement<{ children?: ReactNode }>(node)) return null;

  if (node.type === Navbar || node.type === Pricing) return node;

  return Children.map(node.props.children, landingSections);
}

test("hosted limpet.sh offers both deployment options and open sign-up", async () => {
  const html = await renderLanding(true, true);

  expect(html).toContain('href="/signup"');
  expect(html).toContain(">Hosted</h3>");
  expect(html).toContain(">Self-hosted</h3>");
  expect(html).toContain("Free, 5 servers per organization");
  expect(html).toContain("Free, unlimited servers");
  const cards = html
    .slice(html.indexOf('id="pricing"'))
    .split(/<h3[^>]*>/)
    .slice(1);

  expect(cards[0]).not.toContain("Your host data stays on infrastructure you control");
  expect(cards[1]).toContain("Your host data stays on infrastructure you control");
});

test("self-hosted sign-up remains open only until the first account exists", async () => {
  const html = await renderLanding(false, true);

  expect(html).not.toContain('href="/signup"');
  expect(html).not.toContain("Free, 5 servers per organization");
  expect(await renderLanding(false, false)).toContain('href="/signup"');
});
