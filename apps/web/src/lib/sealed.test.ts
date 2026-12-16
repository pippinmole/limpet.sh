import { test, expect, afterEach } from "bun:test";
import { seal, open, parseKey } from "./sealed";
import vectors from "./sealed.vectors.json";
const { LIMPET_SECRETS_KEY, LIMPET_SECRETS_KEY_PREVIOUS } = process.env;

afterEach(() => {
  for (const [k, v] of Object.entries({ LIMPET_SECRETS_KEY, LIMPET_SECRETS_KEY_PREVIOUS }))
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
});
test("open shared AES-GCM vectors, bind to workspace and rotate", () => {
  for (const v of vectors) {
    process.env.LIMPET_SECRETS_KEY = v.key;
    expect(open(v.sealed, v.workspace)).toBe(v.plain);
    expect(() => open(v.sealed, "other")).toThrow();
    expect(open(seal(v.plain, v.workspace), v.workspace)).toBe(v.plain);
    process.env.LIMPET_SECRETS_KEY_PREVIOUS = v.key;
    process.env.LIMPET_SECRETS_KEY = Buffer.alloc(32, 4).toString("base64");
    expect(open(v.sealed, v.workspace)).toBe(v.plain);
  }
});
test("no key leaves plain values alone and rejects sealed data", () => {
  delete process.env.LIMPET_SECRETS_KEY;
  delete process.env.LIMPET_SECRETS_KEY_PREVIOUS;
  expect(open("abc", "id")).toBe("abc");
  expect(seal("abc", "id")).toBe("abc");
  expect(() => open(vectors[0].sealed, "id")).toThrow("LIMPET_SECRETS_KEY is not set");
  expect(() => parseKey("bad")).toThrow();
});
