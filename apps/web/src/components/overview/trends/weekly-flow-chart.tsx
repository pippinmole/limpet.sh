"use client";

import { useId } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

import { formatDay, type WeekFlow } from "@/lib/overview-trends";

import { AXIS_TICK, ChartTable, ChartTooltip, GRID_STROKE, Legend } from "./parts";

const SERIES = [
  { key: "opened", label: "New", color: "var(--chart-opened)" },
  { key: "fixed", label: "Fixed", color: "var(--chart-fixed)" },
] as const;

// Vulnerabilities found and fixed in each week.
export function WeeklyFlowChart({ weeks }: { weeks: WeekFlow[] }) {
  const id = useId();

  return (
    <>
      <Legend series={SERIES.map(({ label, color }) => ({ label, color }))} />
      <div className="h-52 min-w-0" aria-hidden>
        <ResponsiveContainer>
          <BarChart
            data={weeks}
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
              dataKey="week"
              tickFormatter={formatDay}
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
                const w = payload?.[0]?.payload as WeekFlow | undefined;

                return active && w ? (
                  <ChartTooltip
                    title={`Week of ${formatDay(w.week)}`}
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
        caption="New and fixed vulnerabilities per week"
        head={["Week of", "New", "Fixed"]}
        rows={weeks.map((w) => ({ key: w.week, cells: [formatDay(w.week), w.opened, w.fixed] }))}
      />
    </>
  );
}
