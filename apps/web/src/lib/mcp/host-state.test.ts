/// <reference types="bun" />

import { expect, test } from "bun:test";

import type { GapReason, HostSource, MissingData } from "./data-status";
import { hostStateOf, vulnCount } from "./host-state";

const gap = (
  source: HostSource,
  reason: GapReason,
  last_confirmed_at: string | null = null,
): MissingData => [{ source, reason, last_confirmed_at }];

const AT = "2026-10-04T10:00:00.000Z";

test("ok needs the data; a known problem stays what it is", () => {
  expect(hostStateOf("ok", [])).toBe("ok");
  expect(hostStateOf("ok", gap("advisories:host", "no_advisories"))).toBe("unknown");
  expect(hostStateOf("ok", gap("packages:host", "stale", AT))).toBe("unknown");
  expect(hostStateOf("critical", gap("packages:host", "not_reported"))).toBe("critical");
});

test("0 vulnerabilities is only a count when they can be known", () => {
  expect(vulnCount(0, [])).toBe(0);
  expect(vulnCount(0, gap("packages:host", "stale", AT))).toBe(0);
  expect(vulnCount(0, gap("reboot:host", "unavailable"))).toBe(0);
  expect(vulnCount(0, gap("packages:host", "not_reported"))).toBeNull();
  expect(vulnCount(0, gap("advisories:host", "no_advisories"))).toBeNull();
  expect(vulnCount(3, gap("advisories:host", "no_advisories"))).toBe(3);
});
