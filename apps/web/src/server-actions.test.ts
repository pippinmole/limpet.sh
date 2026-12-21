/// <reference types="bun" />

import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { type Node, type SourceFile, type Statement, SyntaxKind } from "typescript/ast";
import {
  isArrowFunction,
  isBlock,
  isExportAssignment,
  isExportDeclaration,
  isExpressionStatement,
  isFunctionDeclaration,
  isFunctionExpression,
  isIdentifier,
  isInterfaceDeclaration,
  isStringLiteral,
  isTypeAliasDeclaration,
  isVariableStatement,
} from "typescript/ast/is";
import { API } from "typescript/async";
import { createFileSystem } from "typescript/fs";

// Next turns every export of a "use server" file, and every function with
// "use server" in it, into something anyone can call over the network. So
// each one under app/dashboard/[org] has to be told which organization it is for
// (org: string, first), and can't work it out from something else.
// test/integration/actions.integration.ts checks what they do with it.

const ORG = join(import.meta.dir, "app/dashboard/[org]");

// Other ways to guess the organization.
const GUESSES = /referer|last_workspace_id|landingPath/gi;

type Checked = { actions: string[]; problems: string[] };
type Func = Node & { parameters: readonly Node[]; body?: Node };

const isDirective = (s: Statement | undefined) =>
  s !== undefined &&
  isExpressionStatement(s) &&
  isStringLiteral(s.expression) &&
  s.expression.text === "use server";

// Directives are the string statements a file or function body starts with.
function directive(statements: readonly Statement[]): Statement | undefined {
  for (const s of statements) {
    if (!isExpressionStatement(s) || !isStringLiteral(s.expression)) return undefined;

    if (isDirective(s)) return s;
  }

  return undefined;
}

// Exactly `org: string`: not optional, not defaulted, not `...org`.
const takesOrg = (fn: Func) => fn.parameters[0]?.getText() === "org: string";

// The server actions in one file, and what is wrong with them. An export it
// can't judge is a problem too.
function check(file: SourceFile): Checked {
  const actions: string[] = [];
  const problems: string[] = [];
  const known = new Set<Node>(); // directives in a place where they count

  const action = (name: string, fn: Func) => {
    actions.push(name);

    if (!takesOrg(fn)) problems.push(`${name}: the first parameter isn't org: string`);
  };

  const unknown = (s: Node) =>
    problems.push(`can't tell what this exports: ${s.getText().split("\n")[0]}`);

  const fileDirective = directive(file.statements);

  if (fileDirective) {
    known.add(fileDirective);

    for (const s of file.statements) {
      if (isExportDeclaration(s)) {
        if (!s.isTypeOnly) unknown(s);
      } else if (isExportAssignment(s)) {
        const e = s.expression;

        if (isArrowFunction(e) || isFunctionExpression(e)) action("default", e);
        else unknown(s);
      } else if (
        "modifiers" in s &&
        (s.modifiers as readonly Node[] | undefined)?.some(
          (m) => m.kind === SyntaxKind.ExportKeyword,
        )
      ) {
        if (isTypeAliasDeclaration(s) || isInterfaceDeclaration(s)) continue;

        if (isFunctionDeclaration(s)) action(s.name?.text ?? "default", s);
        else if (isVariableStatement(s)) {
          for (const d of s.declarationList.declarations) {
            const init = d.initializer;

            if (
              isIdentifier(d.name) &&
              init &&
              (isArrowFunction(init) || isFunctionExpression(init))
            )
              action(d.name.text, init);
            else unknown(d);
          }
        } else unknown(s);
      }
    }
  }

  const walk = (node: Node): void => {
    const body = (node as Partial<Func>).body;
    const own = body && isBlock(body) ? directive(body.statements) : undefined;

    if (own) {
      known.add(own);
      const name = (node as { name?: Node }).name?.getText() ?? "a function";

      if ("parameters" in node) action(`${name} (inline)`, node as Func);
      else unknown(node);
    }

    if (isExpressionStatement(node) && isDirective(node) && !known.has(node))
      problems.push('"use server" where it does nothing');

    node.forEachChild(walk);
  };

  walk(file);

  if (actions.length > 0 || fileDirective) {
    const guesses = new Set(file.text.match(GUESSES)?.map((g) => g.toLowerCase()));

    for (const g of guesses) problems.push(`mentions ${g}`);
  }

  return { actions, problems };
}

async function checkAll(files: Record<string, string>): Promise<Map<string, Checked>> {
  const at = (file: string) => `/src/${file}`;
  const sources = Object.entries(files).map(([f, s]) => [at(f), s] as const);
  const api = new API({ cwd: "/" });

  try {
    const snapshot = await api.createSnapshot({
      openProjects: ["/tsconfig.json"],
      fileSystem: createFileSystem([
        ...sources,
        [
          "/tsconfig.json",
          JSON.stringify({
            compilerOptions: { noLib: true, noResolve: true, types: [], jsx: "preserve" },
            files: sources.map(([f]) => f),
          }),
        ],
      ]),
    });
    const program = snapshot.getProjects()[0].program;
    const out = new Map<string, Checked>();

    for (const file of Object.keys(files)) {
      const source = await program.getSourceFile(at(file));

      if (!source) throw new Error(`${file} was not parsed`);

      out.set(file, check(source));
    }

    return out;
  } finally {
    await api.close();
  }
}

describe("the server actions under app/dashboard/[org]", () => {
  let checked: Map<string, Checked>;

  beforeAll(async () => {
    const files = [...new Bun.Glob("**/*.{ts,tsx}").scanSync(ORG)]
      .filter((f) => !/\.test\.tsx?$/.test(f))
      .map((f) => [f, readFileSync(join(ORG, f), "utf8")] as const)
      .filter(([, source]) => source.includes("use server"));

    checked = await checkAll(Object.fromEntries(files));
  });

  test("are in these files", () => {
    const found = [...checked].filter(([, c]) => c.actions.length > 0).map(([f]) => f);

    expect(found.sort()).toEqual([
      "actions.ts",
      "alert-rule-actions.ts",
      "manage-actions.ts",
      "notification-actions.ts",
      "settings/general/actions.ts",
      "settings/integrations/actions.ts",
      "settings/members/actions.ts",
    ]);
    expect([...checked.values()].flatMap((c) => c.actions).length).toBeGreaterThan(30);
  });

  test("each take the organization first", () => {
    const problems = [...checked].flatMap(([f, c]) => c.problems.map((p) => `${f}: ${p}`));

    expect(problems).toEqual([]);
  });
});

// The check itself, on every way to write an action.
describe("the check", () => {
  const FIRST = "the first parameter isn't org: string";
  const CASES: [source: string, actions: string[], problems: string[]][] = [
    [`"use server"; export async function a(org: string, id: string) {}`, ["a"], []],
    [`"use server"; export async function a() {}`, ["a"], [`a: ${FIRST}`]],
    [`"use server"; export async function a(id: string) {}`, ["a"], [`a: ${FIRST}`]],
    [`"use server"; export async function a(id: string, org: string) {}`, ["a"], [`a: ${FIRST}`]],
    [`"use server"; export async function a(org?: string) {}`, ["a"], [`a: ${FIRST}`]],
    [`"use server"; export async function a(org: string = "x") {}`, ["a"], [`a: ${FIRST}`]],
    [`"use server"; export async function a(org: unknown) {}`, ["a"], [`a: ${FIRST}`]],
    [`"use server"; export async function a(...org: string[]) {}`, ["a"], [`a: ${FIRST}`]],
    [`"use server"; export default async function (org: string) {}`, ["default"], []],
    [`"use server"; export default async function a(id: string) {}`, ["a"], [`a: ${FIRST}`]],
    [`"use server"; export default async (id: string) => {}`, ["default"], [`default: ${FIRST}`]],
    [`"use server"; export const a = async (org: string) => {}`, ["a"], []],
    [
      `"use server"; export const a = async (org: string) => {}, b = async function () {}`,
      ["a", "b"],
      [`b: ${FIRST}`],
    ],
    [
      `"use server"; export const a = wrap(async (org: string) => {});`,
      [],
      ["can't tell what this exports: a = wrap(async (org: string) => {})"],
    ],
    [
      `"use server"; async function a(org: string) {} export { a };`,
      [],
      ["can't tell what this exports: export { a };"],
    ],
    [
      `"use server"; export * from "./other";`,
      [],
      [`can't tell what this exports: export * from "./other";`],
    ],
    [
      `"use server"; const a = async () => {}; export default a;`,
      [],
      ["can't tell what this exports: export default a;"],
    ],
    [`"use server"; export type T = string; export interface I {} async function a() {}`, [], []],
    [`"use server"; export type { T } from "./other";`, [], []],
    [`"use strict"; "use server"; export async function a() {}`, ["a"], [`a: ${FIRST}`]],
    [
      `import "x"; "use server"; export async function a() {}`,
      [],
      ['"use server" where it does nothing'],
    ],
    [`export async function a() {}`, [], []],
    [
      `export default function Page() { async function save() { "use server"; } return <form action={save} />; }`,
      ["save (inline)"],
      [`save (inline): ${FIRST}`],
    ],
    [
      `export default () => <form action={async (data: FormData) => { "use server"; }} />;`,
      ["a function (inline)"],
      [`a function (inline): ${FIRST}`],
    ],
    [`const o = { async save(org: string) { "use server"; } };`, ["save (inline)"], []],
    [
      `"use server"; export async function a(org: string) { (await headers()).get("Referer"); }`,
      ["a"],
      ["mentions referer"],
    ],
    [
      `"use server"; export async function a(org: string) { landingPath(); sql("last_workspace_id"); }`,
      ["a"],
      ["mentions landingpath", "mentions last_workspace_id"],
    ],
  ];

  let results: Map<string, Checked>;

  beforeAll(async () => {
    results = await checkAll(Object.fromEntries(CASES.map(([source], i) => [`${i}.tsx`, source])));
  });

  test.each(CASES.map((c, i) => [c[0], i] as const))("%s", (_source, i) => {
    const [, actions, problems] = CASES[i];

    expect(results.get(`${i}.tsx`)).toEqual({ actions, problems });
  });
});
