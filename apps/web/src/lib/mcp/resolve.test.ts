/// <reference types="bun" />

import { describe, expect, test } from "bun:test";

import {
  notInspectedField,
  notInspectedOf,
  parseImageRef,
  renderNotInspected,
  repoForms,
  resolveHost,
  resolveImage,
  type ImageDeps,
  type ResolvedHost,
  type ResolvedImage,
} from "./resolve";
import { testCtx } from "./test-utils";
import { ToolError } from "./tool";

const web = (id: string, label: string | null = null): ResolvedHost => ({
  id,
  hostname: "web-01",
  label,
});

describe("resolveHost", () => {
  test("one match: that host", async () => {
    expect(await resolveHost("ws", "web-01", async () => [web("a")])).toEqual(web("a"));
  });

  test("no match: a tool error naming the reference", async () => {
    const err = await resolveHost("ws", "nope", async () => []).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ToolError);
    expect((err as Error).message).toContain('"nope"');
  });

  test("an ambiguous hostname: a tool error listing the candidates' ids", async () => {
    const err = await resolveHost("ws", "web-01", async () => [web("a", "eu"), web("b")]).catch(
      (e: unknown) => e,
    );

    expect(err).toBeInstanceOf(ToolError);
    expect((err as Error).message).toContain("web-01 (eu): a; web-01: b");
  });
});

const img = (arch: string, refs = ["app:1"]): ResolvedImage => ({
  key: { imageId: "sha256:abc", os: "linux", arch, variant: "" },
  refs,
});

const deps = (
  lookup: ImageDeps["lookup"],
  whyMissing: ImageDeps["whyMissing"] = async () => null,
  uninspected: ImageDeps["uninspected"] = async () => [],
): ImageDeps => ({ lookup, whyMissing, uninspected });

const uninspected: ImageDeps["uninspected"] = async () => [
  { ...web("a"), imageId: "sha256:abc" },
  { ...web("b", "eu"), imageId: "sha256:def" },
  { ...web("b", "eu"), imageId: "sha256:123" },
];

describe("resolveImage", () => {
  test("one match: that image; the platform reaches the lookup", async () => {
    let seen: unknown;
    const found = await resolveImage(
      "ws",
      "app:1",
      "linux/arm64",
      deps(async (_ws, _ref, p) => {
        seen = p;

        return [img("arm64")];
      }),
    );

    expect(found).toEqual({ ...img("arm64"), notInspectedOn: [] });
    expect(seen).toEqual({ os: "linux", arch: "arm64", variant: "" });
  });

  test("also another image elsewhere, not inspected: names those hosts", async () => {
    const found = await resolveImage(
      "ws",
      "app:1",
      null,
      deps(async () => [img("amd64")], undefined, uninspected),
    );

    // Host a has the image that was found.
    expect(found.notInspectedOn).toEqual([web("b", "eu")]);

    const field = notInspectedOf(found, testCtx);

    expect(field).toMatchObject({ hosts: [{ id: "b", label: "eu" }], more_hosts: 0 });
    expect(renderNotInspected(notInspectedField.parse(field))[0]).toStartWith(
      "The same reference is a different image on web-01 (eu), which hasn't been inspected",
    );
  });

  test("several, and one that wasn't inspected: the error says so", async () => {
    const err = await resolveImage(
      "ws",
      "app:1",
      null,
      deps(async () => [img("amd64"), img("arm64")], undefined, uninspected),
    ).catch((e: unknown) => e);

    expect((err as Error).message).toEndWith(
      "It also matches an image that hasn't been inspected on web-01 (eu).",
    );
  });

  test("no match: a tool error naming the reference and pointing at list_images", async () => {
    const err = await resolveImage(
      "ws",
      "nope:1",
      null,
      deps(async () => []),
    ).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ToolError);
    expect((err as Error).message).toContain('reference "nope:1"');
    expect((err as Error).message).toContain("list_images");
  });

  test("no match, but hosts weren't read: says the image can still be there", async () => {
    const err = await resolveImage(
      "ws",
      "nope:1",
      null,
      deps(
        async () => [],
        async () => ({ onHosts: false, text: "It can still be on db-01." }),
      ),
    ).catch((e: unknown) => e);

    expect((err as Error).message).toContain(
      "on this workspace's hosts in the data limpet.sh has. It can still be on db-01. list_images",
    );
  });

  test("on a host but not inspected: never says there is no such image", async () => {
    const err = await resolveImage(
      "ws",
      "app:1",
      null,
      deps(
        async () => [],
        async () => ({ onHosts: true, text: '"app:1" is on web-01, but not inspected.' }),
      ),
    ).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ToolError);
    expect((err as Error).message).toBe('"app:1" is on web-01, but not inspected.');
  });

  test("several: a tool error listing each candidate's id and platform", async () => {
    const err = await resolveImage(
      "ws",
      "sha256:abc",
      null,
      deps(async () => [img("amd64"), img("arm64", [])]),
    ).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ToolError);
    expect((err as Error).message).toContain(
      "app:1 (linux/amd64): sha256:abc platform linux/amd64; abc (linux/arm64): sha256:abc platform linux/arm64",
    );
  });

  test("a malformed platform is refused before the lookup", async () => {
    let called = false;
    const err = await resolveImage(
      "ws",
      "app:1",
      "amd64",
      deps(async () => {
        called = true;

        return [];
      }),
    ).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ToolError);
    expect((err as Error).message).toContain("os/arch[/variant]");
    expect(called).toBe(false);
  });
});

describe("image references", () => {
  test("Docker Hub names match with or without docker.io/ and library/", () => {
    expect(repoForms("nginx").toSorted()).toEqual(
      ["docker.io/library/nginx", "docker.io/nginx", "library/nginx", "nginx"].toSorted(),
    );
    expect(repoForms("docker.io/library/nginx")).toContain("nginx");
    expect(repoForms("org/app")).toEqual(["org/app", "docker.io/org/app"]);
  });

  test("other registries keep their host", () => {
    expect(repoForms("ghcr.io/org/app")).toEqual(["ghcr.io/org/app"]);
    expect(repoForms("localhost:5000/app")).toEqual(["localhost:5000/app"]);
  });

  test("tag, digest and bare repository references", () => {
    expect(parseImageRef("nginx:1.27").tags).toContain("nginx:1.27");
    expect(parseImageRef("localhost:5000/app")).toEqual({
      tags: [],
      digests: [],
      repos: ["localhost:5000/app"],
    });
    expect(parseImageRef("ghcr.io/org/app@sha256:ff")).toEqual({
      tags: [],
      digests: ["ghcr.io/org/app@sha256:ff"],
      repos: [],
    });
  });
});
