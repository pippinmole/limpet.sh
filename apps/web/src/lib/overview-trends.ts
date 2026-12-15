import { oneOf, type SearchParams } from "./search-params";
import type { Severity } from "./severity";

// The Overview graphs' ranges, time points and counting, without the
// database (queries-overview-trends.ts reads it). Safe for client components.
// All dates are UTC, like the rest of the dashboard.

export const TREND_RANGES = ["30d", "90d", "1y"] as const;
export type TrendRange = (typeof TREND_RANGES)[number];
export const TREND_RANGE_LABEL: Record<TrendRange, string> = {
  "30d": "Last 30 days",
  "90d": "Last 90 days",
  "1y": "Last year",
};
const RANGE_DAYS: Record<TrendRange, number> = { "30d": 30, "90d": 90, "1y": 365 };

// Host packages and container images are never summed: they are fixed
// differently (DOMAIN_MODEL.md §3.6).
export const TREND_SOURCES = ["packages", "images"] as const;
export type TrendSource = (typeof TREND_SOURCES)[number];
export const TREND_SOURCE_LABEL: Record<TrendSource, string> = {
  packages: "Host packages",
  images: "Container images",
};

export type TrendFilters = { range: TrendRange; source: TrendSource };
export const DEFAULT_TREND_FILTERS: TrendFilters = { range: "90d", source: "packages" };

export function parseTrendFilters(sp: SearchParams): TrendFilters {
  return {
    range: oneOf(sp, "range", TREND_RANGES) ?? DEFAULT_TREND_FILTERS.range,
    source: oneOf(sp, "show", TREND_SOURCES) ?? DEFAULT_TREND_FILTERS.source,
  };
}

// Stacked from the baseline up. "other" is unknown + negligible, so the
// stack's height is every open vulnerability.
export const TREND_SERIES = ["critical", "high", "medium", "low", "other"] as const;
export type TrendSeries = (typeof TREND_SERIES)[number];
export const TREND_SERIES_LABEL: Record<TrendSeries, string> = {
  critical: "Critical",
  high: "High",
  medium: "Medium",
  low: "Low",
  other: "Other",
};

export function trendSeries(severity: Severity | string): TrendSeries {
  return (TREND_SERIES as readonly string[]).includes(severity)
    ? (severity as TrendSeries)
    : "other";
}

export type TrendPoint = { at: number } & Record<TrendSeries, number>;
export type WeekFlow = { week: number; opened: number; fixed: number };

export const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;
const WEEK_MS = 7 * DAY_MS;

export function rangeStart(range: TrendRange, now: number): number {
  return now - RANGE_DAYS[range] * DAY_MS;
}

// When to count, oldest first: evenly spaced back from now, plus the start
// itself. History that begins inside the range starts the graph there, so
// days nobody was measuring aren't drawn as zero. Always two points at least.
export function trendPoints(start: number, now: number): number[] {
  const from = Math.min(start, now - 1);
  const span = now - from;
  const step =
    span <= 2 * DAY_MS
      ? HOUR_MS
      : span <= 14 * DAY_MS
        ? 6 * HOUR_MS
        : span <= 100 * DAY_MS
          ? DAY_MS
          : WEEK_MS;
  const points: number[] = [];

  for (let at = now; at > from; at -= step) points.push(at);

  points.push(from);

  return points.reverse();
}

// `bucket` is how many points lie at or before the change (Postgres'
// width_bucket), so the change shows from that index on.
export type SeverityDelta = { severity: string; bucket: number; delta: number };

export function accumulate(points: number[], deltas: SeverityDelta[]): TrendPoint[] {
  const out = points.map((at): TrendPoint => ({
    at,
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
    other: 0,
  }));

  for (const d of deltas) {
    const row = out[d.bucket];

    if (row) row[trendSeries(d.severity)] += d.delta;
  }

  for (let i = 1; i < out.length; i++) {
    for (const s of TREND_SERIES) out[i][s] += out[i - 1][s];
  }

  return out;
}

export function pointTotal(p: TrendPoint): number {
  return TREND_SERIES.reduce((sum, s) => sum + p[s], 0);
}

// Monday 00:00 UTC of the week containing `at` (1970-01-01 was a Thursday).
export function weekStart(at: number): number {
  const monday = 4 * DAY_MS;

  return Math.floor((at - monday) / WEEK_MS) * WEEK_MS + monday;
}

// Every week from `start` to now, with zeros where nothing happened. The
// first is whole even when the range starts inside it; the last is this week.
export function weekFlows(
  start: number,
  now: number,
  rows: { week: number; opened: number; fixed: number }[],
): WeekFlow[] {
  const byWeek = new Map(rows.map((r) => [r.week, r]));
  const out: WeekFlow[] = [];

  for (let week = weekStart(start); week <= now; week += WEEK_MS) {
    const r = byWeek.get(week);

    out.push({ week, opened: r?.opened ?? 0, fixed: r?.fixed ?? 0 });
  }

  return out;
}

// Up to `max` evenly spaced axis labels, kept off the very edges so they
// never get cut.
export function axisTicks(from: number, to: number, max = 5): number[] {
  const span = to - from;
  const unit = span <= 2 * DAY_MS ? HOUR_MS : DAY_MS;

  if (span < 2 * unit) return [];

  const step = Math.max(1, Math.ceil(span / unit / max)) * unit;
  const ticks: number[] = [];

  for (let at = Math.ceil(from / unit) * unit; at <= to; at += step) ticks.push(at);

  return ticks.filter((t) => t - from > span * 0.03 && to - t > span * 0.03);
}

const dayFmt = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  day: "numeric",
  month: "short",
});
const dayYearFmt = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  day: "numeric",
  month: "short",
  year: "numeric",
});
const timeFmt = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  hour: "2-digit",
  minute: "2-digit",
});

export const formatDay = (at: number) => dayFmt.format(at);
export const formatTime = (at: number) => timeFmt.format(at);

// A point's full label: the time only matters while points are hours apart.
export function formatPoint(at: number, span: number): string {
  return span <= 14 * DAY_MS
    ? `${dayFmt.format(at)}, ${timeFmt.format(at)} UTC`
    : dayYearFmt.format(at);
}
