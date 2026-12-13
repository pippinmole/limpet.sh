import type { ReactNode } from "react";

import { Card, CardDescription, CardHeader } from "@/components/ui/card";
import { cn } from "@/lib/utils";

// What the Overview's graphs share: the card around one, its legend, its
// tooltip, and the axis look.

export const AXIS_TICK = { fill: "var(--chatcn-fg-subtle)", fontSize: 12 };
export const GRID_STROKE = "var(--chatcn-gray-200)";

export function TrendCard({
  title,
  description,
  className,
  children,
}: {
  title: string;
  description?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Card className={cn("min-w-0 gap-4 py-5", className)}>
      <CardHeader className="px-5">
        <h2 className="leading-none font-semibold">{title}</h2>
        <CardDescription className="min-h-5">{description}</CardDescription>
      </CardHeader>
      <div className="flex min-w-0 flex-1 flex-col gap-4 px-5">{children}</div>
    </Card>
  );
}

export type SeriesKey = { label: string; color: string; value?: number };

export function Legend({ series }: { series: SeriesKey[] }) {
  return (
    <ul className="text-chatcn-fg-muted flex flex-wrap gap-x-5 gap-y-1 text-sm">
      {series.map((s) => (
        <li key={s.label} className="flex items-center gap-2">
          <Swatch color={s.color} />
          {s.label}
          {s.value !== undefined && (
            <span className="text-chatcn-fg font-medium tabular-nums">
              {s.value.toLocaleString("en-US")}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

function Swatch({ color }: { color: string }) {
  return (
    <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ backgroundColor: color }} />
  );
}

export function ChartTooltip({
  title,
  series,
  total,
}: {
  title: string;
  series: SeriesKey[];
  total?: number;
}) {
  return (
    <div className="bg-chatcn-surface shadow-chatcn-md rounded-chatcn-lg min-w-40 px-3 py-2.5 text-xs">
      <p className="text-chatcn-fg-muted mb-2">{title}</p>
      <ul className="flex flex-col gap-1.5">
        {series.map((s) => (
          <li key={s.label} className="flex items-center gap-2">
            <Swatch color={s.color} />
            {s.label}
            <span className="ml-auto pl-6 font-medium tabular-nums">
              {s.value?.toLocaleString("en-US")}
            </span>
          </li>
        ))}
      </ul>
      {total !== undefined && (
        <p className="mt-2 flex justify-between border-t pt-2 font-medium">
          Total <span className="tabular-nums">{total.toLocaleString("en-US")}</span>
        </p>
      )}
    </div>
  );
}

// The same numbers as text, for screen readers.
export function ChartTable({
  caption,
  head,
  rows,
}: {
  caption: string;
  head: string[];
  rows: { key: number; cells: (string | number)[] }[];
}) {
  return (
    <div className="sr-only">
      <table>
        <caption>{caption}</caption>
        <thead>
          <tr>
            {head.map((h) => (
              <th key={h} scope="col">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              {r.cells.map((c, i) => (
                <td key={head[i]}>{c}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function NothingToShow({ children }: { children: ReactNode }) {
  return (
    <p className="text-chatcn-fg-muted flex min-h-40 flex-1 items-center justify-center text-center text-sm text-balance">
      {children}
    </p>
  );
}
