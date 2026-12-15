"use client";

import { useId } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import {
  axisTicks,
  DAY_MS,
  formatDay,
  formatPoint,
  formatTime,
  pointTotal,
  TREND_SERIES,
  TREND_SERIES_LABEL,
  type TrendPoint,
  type TrendSeries,
} from "@/lib/overview-trends";

import { AXIS_TICK, ChartTable, ChartTooltip, GRID_STROKE, Legend } from "./parts";

const color = (s: TrendSeries) => `var(--chart-${s})`;

// Open vulnerabilities over time, stacked by severity.
export function OpenVulnsChart({ points }: { points: TrendPoint[] }) {
  const id = useId();
  const latest = points[points.length - 1];
  const from = points[0].at;
  const span = latest.at - from;
  // "Other" (no severity yet, or negligible) is only worth a legend entry
  // when there is some; the rest always show, so colours keep their place.
  const shown = TREND_SERIES.filter((s) => s !== "other" || points.some((p) => p.other > 0));
  const keys = (p: TrendPoint) =>
    shown.map((s) => ({ label: TREND_SERIES_LABEL[s], color: color(s), value: p[s] }));

  return (
    <>
      <Legend series={keys(latest)} />
      <div className="h-64 min-w-0 sm:h-72" aria-hidden>
        <ResponsiveContainer>
          <AreaChart
            data={points}
            margin={{ top: 8, right: 0, bottom: 0, left: 0 }}
            accessibilityLayer={false}
          >
            <defs>
              {shown.map((s) => (
                <linearGradient key={s} id={`${id}-${s}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={color(s)} stopOpacity={0.5} />
                  <stop offset="100%" stopColor={color(s)} stopOpacity={0.14} />
                </linearGradient>
              ))}
            </defs>
            <CartesianGrid vertical={false} stroke={GRID_STROKE} />
            <XAxis
              dataKey="at"
              type="number"
              scale="time"
              domain={["dataMin", "dataMax"]}
              ticks={axisTicks(from, latest.at)}
              tickFormatter={span <= 2 * DAY_MS ? formatTime : formatDay}
              tick={AXIS_TICK}
              tickLine={false}
              axisLine={false}
              tickMargin={10}
            />
            <YAxis
              allowDecimals={false}
              tickCount={5}
              width="auto"
              tick={AXIS_TICK}
              tickLine={false}
              axisLine={false}
              tickMargin={8}
            />
            <Tooltip
              cursor={{ stroke: "var(--chatcn-border-strong)", strokeWidth: 1 }}
              isAnimationActive={false}
              content={({ active, payload }) => {
                const p = payload?.[0]?.payload as TrendPoint | undefined;

                return active && p ? (
                  <ChartTooltip
                    title={formatPoint(p.at, span)}
                    series={keys(p)}
                    total={pointTotal(p)}
                  />
                ) : null;
              }}
            />
            {shown.map((s) => (
              <Area
                key={s}
                dataKey={s}
                stackId="open"
                type="monotone"
                stroke={color(s)}
                strokeWidth={1.5}
                fill={`url(#${id}-${s})`}
                fillOpacity={1}
                activeDot={{ r: 3.5, fill: color(s), stroke: "var(--chatcn-card)", strokeWidth: 2 }}
                animationDuration={500}
              />
            ))}
          </AreaChart>
        </ResponsiveContainer>
      </div>
      <ChartTable
        caption="Open vulnerabilities by severity over time"
        head={["Date", ...shown.map((s) => TREND_SERIES_LABEL[s]), "Total"]}
        rows={points.map((p) => ({
          key: p.at,
          cells: [formatPoint(p.at, span), ...shown.map((s) => p[s]), pointTotal(p)],
        }))}
      />
    </>
  );
}
