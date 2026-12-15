/// <reference types="bun" />

import { describe, expect, test } from "bun:test";

import {
  accumulate,
  axisTicks,
  DAY_MS,
  HOUR_MS,
  parseTrendFilters,
  pointTotal,
  rangeStart,
  trendPoints,
  weekFlows,
  weekStart,
} from "./overview-trends";

const NOW = Date.parse("2026-12-13T13:30:00Z"); // a Sunday

describe("parseTrendFilters", () => {
  test("defaults, valid values, and anything else back to the default", () => {
    expect(parseTrendFilters({})).toEqual({ range: "90d", source: "packages" });
    expect(parseTrendFilters({ range: "1y", show: "images" })).toEqual({
      range: "1y",
      source: "images",
    });
    expect(parseTrendFilters({ range: "5y", show: ["both"] })).toEqual({
      range: "90d",
      source: "packages",
    });
  });
});

describe("trendPoints", () => {
  test("daily over 90 days, weekly over a year, both ending now", () => {
    const quarter = trendPoints(rangeStart("90d", NOW), NOW);

    expect(quarter).toHaveLength(91);
    expect(quarter[0]).toBe(NOW - 90 * DAY_MS);
    expect(quarter.at(-1)).toBe(NOW);
    const year = trendPoints(rangeStart("1y", NOW), NOW);

    expect(year).toHaveLength(54);
    expect(year[0]).toBe(NOW - 365 * DAY_MS);
  });

  test("young history gets finer points and starts where it starts", () => {
    const start = NOW - 5 * HOUR_MS - 1000;
    const points = trendPoints(start, NOW);

    expect(points).toHaveLength(7);
    expect(points[0]).toBe(start);
  });

  test("always two points, in order, even when the history starts now", () => {
    for (const start of [NOW, NOW + 5000, NOW - 1]) {
      expect(trendPoints(start, NOW)).toEqual([NOW - 1, NOW]);
    }
  });
});

describe("accumulate", () => {
  test("running totals per severity; unknown and negligible fold into other", () => {
    const points = accumulate(
      [1, 2, 3],
      [
        { severity: "critical", bucket: 0, delta: 2 },
        { severity: "critical", bucket: 2, delta: -1 },
        { severity: "unknown", bucket: 1, delta: 3 },
        { severity: "negligible", bucket: 1, delta: 1 },
        { severity: "high", bucket: 3, delta: 9 }, // after the last point
      ],
    );

    expect(points.map((p) => p.critical)).toEqual([2, 2, 1]);
    expect(points.map((p) => p.other)).toEqual([0, 4, 4]);
    expect(points.map(pointTotal)).toEqual([2, 6, 5]);
  });
});

describe("weeks", () => {
  test("start on Monday, UTC", () => {
    const monday = Date.parse("2026-12-07T00:00:00Z");

    expect(weekStart(NOW)).toBe(monday);
    expect(weekStart(monday)).toBe(monday);
    expect(weekStart(monday - 1)).toBe(monday - 7 * DAY_MS);
  });

  test("quiet weeks are zero, not missing", () => {
    const flows = weekFlows(NOW - 14 * DAY_MS, NOW, [
      { week: Date.parse("2026-11-30T00:00:00Z"), opened: 4, fixed: 1 },
    ]);

    expect(flows.map((f) => [f.opened, f.fixed])).toEqual([
      [0, 0],
      [4, 1],
      [0, 0],
    ]);
  });
});

describe("axisTicks", () => {
  test("a handful inside the range, none for a span too short to label", () => {
    const from = rangeStart("90d", NOW);
    const ticks = axisTicks(from, NOW);

    expect(ticks.length).toBeGreaterThanOrEqual(3);
    expect(ticks.length).toBeLessThanOrEqual(5);
    expect(ticks.every((t) => t > from && t < NOW && t % DAY_MS === 0)).toBe(true);
    expect(axisTicks(NOW - 60_000, NOW)).toEqual([]);
  });
});
