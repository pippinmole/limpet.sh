"use client";

import { useId } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

import {
  DAY_MS,
  formatDay,
  formatPoint,
  formatTime,
  flowInterval,
  type TrendRange,
  type TrendFlow,
} from "@/lib/overview-trends";

import { AXIS_TICK, ChartTable, ChartTooltip, GRID_STROKE, Legend } from "./parts";

const SERIES = [
  { key: "opened", label: "New", color: "var(--chart-opened)" },
  { key: "fixed", label: "Fixed", color: "var(--chart-fixed)" },
] as const;

export function FlowChart({ flows, range }: { flows: TrendFlow[]; range: TrendRange }) {
  const id = useId();
  const { label, step } = flowInterval(range);
  const weekly = label === "week";
  const title = (at: number) =>
    weekly
      ? `Week of ${formatDay(at)}`
      : `${formatPoint(at, step)} – ${formatPoint(at + step, step)}`;

  return (
    <>
      <Legend series={SERIES.map(({ label, color }) => ({ label, color }))} />
      <div className="h-52 min-w-0" aria-hidden>
        <ResponsiveContainer>
          <BarChart
            data={flows}
            margin={{ top: 8, right: 0, bottom: 0, left: 0 }}
            barGap={2}
            barCategoryGap="22%"
            accessibilityLayer={false}
          >
            <defs>
              {SERIES.map((s) => (
                <linearGradient key={s.key} id={`${id}-${s.key}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={s.color} />
                  <stop offset="100%" stopColor={s.color} stopOpacity={0.55} />
                </linearGradient>
              ))}
            </defs>
            <CartesianGrid vertical={false} stroke={GRID_STROKE} />
            <XAxis
              dataKey="at"
              tickFormatter={step >= DAY_MS ? formatDay : formatTime}
              minTickGap={36}
              tick={AXIS_TICK}
              tickLine={false}
              axisLine={false}
              tickMargin={10}
            />
            <YAxis
              allowDecimals={false}
              tickCount={4}
              width="auto"
              tick={AXIS_TICK}
              tickLine={false}
              axisLine={false}
              tickMargin={8}
            />
            <Tooltip
              cursor={{ fill: "var(--chatcn-fill)" }}
              isAnimationActive={false}
              content={({ active, payload }) => {
                const w = payload?.[0]?.payload as TrendFlow | undefined;

                return active && w ? (
                  <ChartTooltip
                    title={title(w.at)}
                    series={SERIES.map((s) => ({ ...s, value: w[s.key] }))}
                  />
                ) : null;
              }}
            />
            {SERIES.map((s) => (
              <Bar
                key={s.key}
                dataKey={s.key}
                fill={`url(#${id}-${s.key})`}
                radius={[4, 4, 0, 0]}
                maxBarSize={14}
                animationDuration={500}
              />
            ))}
          </BarChart>
        </ResponsiveContainer>
      </div>
      <ChartTable
        caption={`New and fixed vulnerabilities per ${label}`}
        head={[weekly ? "Week of" : "Time interval", "New", "Fixed"]}
        rows={flows.map((w) => ({ key: w.at, cells: [title(w.at), w.opened, w.fixed] }))}
      />
    </>
  );
}
