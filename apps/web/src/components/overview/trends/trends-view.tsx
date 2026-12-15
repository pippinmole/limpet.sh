"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { type ReactNode, useOptimistic, useTransition } from "react";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  DEFAULT_TREND_FILTERS,
  TREND_RANGE_LABEL,
  TREND_RANGES,
  TREND_SOURCE_LABEL,
  TREND_SOURCES,
  type TrendFilters,
  type TrendRange,
  type TrendSource,
} from "@/lib/overview-trends";
import { cn } from "@/lib/utils";

// The two dropdowns and the graphs they control. The choice lives in the
// URL; the graphs (rendered on the server) dim while the next ones load.
export function TrendsView({ filters, children }: { filters: TrendFilters; children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [pending, startTransition] = useTransition();
  const [shown, setShown] = useOptimistic(filters);

  const choose = (next: TrendFilters) =>
    startTransition(() => {
      setShown(next);
      const qs = new URLSearchParams(searchParams);
      const put = (key: string, value: string, fallback: string) =>
        value === fallback ? qs.delete(key) : qs.set(key, value);

      put("range", next.range, DEFAULT_TREND_FILTERS.range);
      put("show", next.source, DEFAULT_TREND_FILTERS.source);
      const query = qs.toString();

      router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
    });

  return (
    <section aria-label="Trends" className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap gap-2">
        <Select
          value={shown.range}
          onValueChange={(v) => choose({ ...shown, range: v as TrendRange })}
        >
          <SelectTrigger aria-label="Date range">
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" align="start">
            {TREND_RANGES.map((r) => (
              <SelectItem key={r} value={r}>
                {TREND_RANGE_LABEL[r]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={shown.source}
          onValueChange={(v) => choose({ ...shown, source: v as TrendSource })}
        >
          <SelectTrigger aria-label="What to show">
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" align="start">
            {TREND_SOURCES.map((s) => (
              <SelectItem key={s} value={s}>
                {TREND_SOURCE_LABEL[s]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div
        aria-busy={pending}
        className={cn("flex min-w-0 flex-col gap-4 transition-opacity", pending && "opacity-50")}
      >
        {children}
      </div>
    </section>
  );
}
