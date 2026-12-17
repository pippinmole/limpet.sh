/// <reference types="bun" />

import { describe, expect, test } from "bun:test";

import type { AttentionItem } from "@/lib/attention";
import type { EstateHealth } from "@/lib/queries-overview";

import { BASE, fakeDataStatus, resultText, testCtx, testDeps, WORKSPACE } from "../test-utils";
import { attentionTool } from "./attention";

const estate: EstateHealth = {
  hosts: [],
  signals: {} as EstateHealth["signals"],
};

function item(key: string, over: Partial<AttentionItem> = {}): AttentionItem {
  return {
    key,
    severity: "high",
    tone: "danger",
    icon: "vuln",
    title: `${key} title`,
    why: `${key} why`,
    count: 1,
    href: `/${key}`,
    ...over,
  };
}

function tool(items: AttentionItem[], status = fakeDataStatus(), notAssessed = 0) {
  return attentionTool({
    getDataStatus: status.getDataStatus,
    countUnassessedImages: async () => notAssessed,
    getEstateHealth: async (ws) => {
      expect(ws).toBe(WORKSPACE);

      return estate;
    },
    getAttentionItems: async (ws, e) => {
      expect(ws).toBe(WORKSPACE);
      expect(e).toBe(estate); // the same estate, as on the Overview

      return items;
    },
  });
}

describe("list_attention_items", () => {
  test("the Overview's items in its order, with links", async () => {
    const { deps, logged } = testDeps();
    const res = await tool([
      item("kev", { severity: "critical", subject: "web-01, web-02" }),
      item("stale", { severity: "medium", count: null }),
    ]).call({}, testCtx, deps);

    expect(res.structuredContent).toEqual({
      notes: [],
      data_status: expect.any(Array),
      images_not_assessed: 0,
      items: [
        {
          key: "kev",
          severity: "critical",
          title: "kev title",
          subject: "web-01, web-02",
          why: "kev why",
          count: 1,
          dashboard_url: `${BASE}/dashboard/acme/kev`,
        },
        {
          key: "stale",
          severity: "medium",
          title: "stale title",
          subject: null,
          why: "stale why",
          count: null,
          dashboard_url: `${BASE}/dashboard/acme/stale`,
        },
      ],
      total: 2,
      next_cursor: null,
      dashboard_url: `${BASE}/dashboard/acme`,
    });
    expect(logged[0]).toMatchObject({ arguments: { limit: 15 }, resultItems: 2 });
    expect(resultText(res)).toContain("- [critical] kev title (web-01, web-02): kev why");
  });

  test("limit and next_cursor", async () => {
    const { deps } = testDeps();
    const items = Array.from({ length: 4 }, (_, i) => item(`k${i}`));
    const res = await tool(items).call({ limit: 3 }, testCtx, deps);

    expect(res.structuredContent).toMatchObject({ total: 4, next_cursor: expect.any(String) });
    expect((res.structuredContent as { items: unknown[] }).items).toHaveLength(3);
    const bad = await tool(items).call({ limit: 101 }, testCtx, deps);

    expect(bad.isError).toBe(true);
  });

  test("nothing to do", async () => {
    const { deps } = testDeps();
    const res = await tool([]).call({}, testCtx, deps);

    expect(resultText(res)).toStartWith("Nothing needs attention (");
  });

  test("nothing to do, but hosts weren't read or images not assessed: says so first", async () => {
    const { deps } = testDeps();
    const status = fakeDataStatus("not_enabled");
    const unread = resultText(await tool([], status).call({}, testCtx, deps));

    expect(status.asked).toEqual([
      [
        ["packages:host", "advisories:host", "reboot:host", "images:docker", "containers:docker"],
        null,
      ],
    ]);
    expect(unread).toStartWith("Missing or out-of-date data");
    expect(unread).toContain("Nothing needs attention in the data limpet.sh has");

    const images = await tool([], fakeDataStatus(), 2).call({}, testCtx, deps);

    expect(images.structuredContent).toMatchObject({ images_not_assessed: 2 });
    expect(resultText(images)).toStartWith("2 images aren't assessed");
    expect(resultText(images)).toContain("Nothing needs attention in the data limpet.sh has");
  });

  test("a note says that items may be missing, only when something isn't known", async () => {
    const result = async (...args: Parameters<typeof tool>) =>
      (await tool(...args).call({}, testCtx, testDeps().deps)).structuredContent as {
        notes: string[];
      };

    expect((await result([item("kev")])).notes).toEqual([]);
    expect((await result([], fakeDataStatus("stale"))).notes).toEqual([
      expect.stringContaining("Items may be missing"),
    ]);
    expect((await result([], undefined, 2)).notes).toEqual([
      expect.stringContaining("Items may be missing"),
    ]);
  });
});
