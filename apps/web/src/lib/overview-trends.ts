import { oneOf, type SearchParams } from "./search-params";
import type { Severity } from "./severity";

// The Overview graphs' ranges, time points and counting, without the
// database (queries-overview-trends.ts reads it). Safe for client components.
// All dates are UTC, like the rest of the dashboard.

export const MCP_TREND_RANGES = ["30d", "90d", "1y"] as const;
export const TREND_RANGES = [
  "1h",
  "3h",
  "6h",
  "12h",
  "24h",
  "3d",
  "7d",
  "14d",
  "30d",
  "60d",
  "90d",
  "180d",
  "1y",
] as const;
export type TrendRange = (typeof TREND_RANGES)[number];

export function trendRangeLabel(range: TrendRange): string {
  if (range === "1y") return "Last year";

  if (range === "1h") return "Last hour";

  return `Last ${parseInt(range, 10)} ${range.endsWith("h") ? "hours" : "days"}`;
}

// Host packages and container images are never summed: they are fixed
// differently (DOMAIN_MODEL.md §3.6).
export const TREND_SOURCES = ["packages", "images"] as const;
export type TrendSource = (typeof TREND_SOURCES)[number];
export const TREND_SOURCE_LABEL: Record<TrendSource, string> = {
  packages: "Host packages",
  images: "Container images",
};

export type TrendFilters = { range: TrendRange; source: TrendSource };
export const DEFAULT_TREND_FILTERS: TrendFilters = { range: "24h", source: "packages" };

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
export type TrendFlow = { at: number; opened: number; fixed: number };

const MINUTE_MS = 60_000;

export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;
const WEEK_MS = 7 * DAY_MS;

function rangeDuration(range: TrendRange): number {
  if (range === "1y") return 365 * DAY_MS;

  return parseInt(range, 10) * (range.endsWith("h") ? HOUR_MS : DAY_MS);
}

export function rangeStart(range: TrendRange, now: number): number {
  return now - rangeDuration(range);
}

function pointStep(span: number) {
  if (span <= HOUR_MS) return MINUTE_MS;

  if (span <= 3 * HOUR_MS) return 5 * MINUTE_MS;

  if (span <= 12 * HOUR_MS) return 15 * MINUTE_MS;

  if (span <= 3 * DAY_MS) return HOUR_MS;

  if (span <= 14 * DAY_MS) return 6 * HOUR_MS;

  if (span <= 100 * DAY_MS) return DAY_MS;

  return WEEK_MS;
}

// When to count, oldest first: evenly spaced back from now, plus the start
// itself. Always two points at least.
export function trendPoints(start: number, now: number): number[] {
  const from = Math.min(start, now - 1);
  const step = pointStep(now - from);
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

// Short ranges use rolling intervals so the first bar starts exactly at
// the selected time. Longer ranges keep the full first calendar week.
export function flowInterval(range: TrendRange) {
  if (range === "1h") return { step: 5 * MINUTE_MS, label: "5 minutes" };

  const span = rangeDuration(range);

  if (span <= 6 * HOUR_MS) return { step: 15 * MINUTE_MS, label: "15 minutes" };

  if (span <= DAY_MS) return { step: HOUR_MS, label: "hour" };

  if (span <= 14 * DAY_MS) return { step: DAY_MS, label: "day" };

  return { step: WEEK_MS, label: "week" };
}

export function flowStarts(range: TrendRange, now: number): number[] {
  const start = rangeStart(range, now);
  const { step } = flowInterval(range);
  const first = step === WEEK_MS ? weekStart(start) : start;
  const starts: number[] = [];

  for (let at = first; at < now; at += step) starts.push(at);

  return starts;
}

// Up to `max` evenly spaced axis labels, kept off the very edges so they
// never get cut.
export function axisTicks(from: number, to: number, max = 5): number[] {
  const span = to - from;
  const unit = span <= 3 * HOUR_MS ? MINUTE_MS : span <= 2 * DAY_MS ? HOUR_MS : DAY_MS;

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

// A point's full label: the time only matters for short ranges.
export function formatPoint(at: number, span: number): string {
  return span <= 14 * DAY_MS
    ? `${dayFmt.format(at)}, ${timeFmt.format(at)} UTC`
    : dayYearFmt.format(at);
}
