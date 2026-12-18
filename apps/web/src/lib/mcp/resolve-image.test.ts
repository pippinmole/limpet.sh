/// <reference types="bun" />

import { expect, test } from "bun:test";

import type { HostFacts } from "@/lib/queries-data-status";

import { type MissDeps, whyImageMissing } from "./resolve-image";

const unread = (hostname: string): HostFacts => ({
  id: hostname,
  hostname,
  label: null,
  reports: [],
  latest: null,
  releaseAssessed: null,
  stored: {},
});

const deps = (over: Partial<MissDeps> = {}): MissDeps => ({
  lookupUninspected: async () => [],
  getHostFacts: async () => [],
  ...over,
});

test("on a host where it wasn't inspected: says where, and that it isn't clean", async () => {
  const why = await whyImageMissing(
    "ws",
    "app:1",
    deps({
      lookupUninspected: async () =>
        ["sha256:a", "sha256:b"].map((imageId) => ({
          id: "h1",
          hostname: "web-01",
          label: null,
          imageId,
        })),
    }),
  );

  expect(why).toMatchObject({ onHosts: true });
  expect(why!.text).toStartWith('"app:1" is on web-01, but hasn\'t been inspected there');
});

test("names the hosts whose images weren't read, up to a limit", async () => {
  const hosts = Array.from({ length: 12 }, (_, i) => unread(`h${i}`));
  const why = await whyImageMissing("ws", "app:1", deps({ getHostFacts: async () => hosts }));

  expect(why).toMatchObject({ onHosts: false });
  expect(why!.text).toContain("h0, h1");
  expect(why!.text).toEndWith("h9 and 2 more.");
});

test("every host read: nothing to add", async () => {
  expect(await whyImageMissing("ws", "app:1", deps())).toBeNull();
});
