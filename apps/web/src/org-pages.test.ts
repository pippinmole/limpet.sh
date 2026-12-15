/// <reference types="bun" />

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Every page, layout and route handler under app/dashboard/[org] checks for itself
// that the person is in that organization: a layout's check isn't repeated
// when someone moves between its pages, and nothing runs before these.
// test/integration/addresses.integration.ts checks what each one answers.

const ORG = join(import.meta.dir, "app/dashboard/[org]");

// The checks, given the organization from the address. resolve and loadReport
// are a page's own: they are entry points below and must call one of these.
const ORGANIZATION = /\{[^;]*\borg\b[^;]*(?:\}|\]) = await|\(await (?:ctx\.)?params\)\.org\b/;
const GATE =
  /\b(?:requireViewer|getViewer|requireHost|resolve|loadReport)\((?:org\b|\(await (?:ctx\.)?params\)\.org\b)/;

const entries = [...new Bun.Glob("**/{page,layout,route,default,template}.{ts,tsx}").scanSync(ORG)];

// Layouts that show only a heading and tabs, nothing of the organization's.
const STATIC_LAYOUTS = [
  "alerts/layout.tsx",
  "settings/integrations/layout.tsx",
  "settings/layout.tsx",
];

// The source of each exported function that Next runs for a request, and of
// the local checks they share.
function entryPoints(source: string): { name: string; body: string }[] {
  const starts = [
    ...source.matchAll(
      /^export (?:default )?(?:async )?function (\w+)|^export (?:default|const \w+ = (?:async )?[(f])|^(?:const|async function) (resolve|loadReport)\b/gm,
    ),
  ];

  return starts.map((m) => {
    const end = source.slice(m.index).search(/\n\}(?:\);)?\n/);
    const body = source.slice(m.index, end === -1 ? undefined : m.index + end);

    return { name: m[1] ?? m[2] ?? m[0], body };
  });
}

test("the scan finds the pages", () => {
  expect(entries.filter((f) => f.endsWith("page.tsx")).length).toBeGreaterThan(30);
  expect(entries.some((f) => f.endsWith("route.ts"))).toBe(true);
});

test("a layout that checks nothing loads nothing", () => {
  for (const file of STATIC_LAYOUTS) {
    const source = readFileSync(join(ORG, file), "utf8");

    expect(source).not.toMatch(/\basync\b|\bawait\b|queries|lib\/db"/);
  }
});

describe.each(entries.filter((f) => !STATIC_LAYOUTS.includes(f)))("%s", (file) => {
  const points = entryPoints(readFileSync(join(ORG, file), "utf8"));

  test("has something to check", () => expect(points.length).toBeGreaterThan(0));

  test.each(points.map((p) => [p.name, p.body]))("%s checks the organization", (name, body) => {
    // ok rather than toMatch: a failure would print the whole function
    if (name !== "resolve" && name !== "loadReport") {
      expect({ file, name, ok: ORGANIZATION.test(body) }).toEqual({ file, name, ok: true });
    }

    expect({ file, name, ok: GATE.test(body) }).toEqual({ file, name, ok: true });
  });
});
