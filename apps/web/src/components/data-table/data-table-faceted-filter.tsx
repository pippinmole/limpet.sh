"use client";
"use no memo";

import type { Column } from "@tanstack/react-table";
import { CirclePlusIcon } from "@upkeep/ui/lib/chatcn-icons";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Menu,
  MenuCheckboxItem,
  MenuContent,
  MenuGroup,
  MenuItem,
  MenuLabel,
  MenuSeparator,
  MenuTrigger,
} from "@upkeep/ui/components/chatcn/menu";

import type { DataTableFeatures } from "./features";

// Multi-select filter over one column. The column should use
// `filterFn: "arrHas"` (value equals one of the selected options).
export function DataTableFacetedFilter<TData extends object>({
  column,
  title,
  options,
  showCounts,
}: {
  column: Column<DataTableFeatures, TData, unknown>;
  title: string;
  options: { value: string; label: string }[];
  showCounts: boolean;
}) {
  const counts = showCounts ? column.getFacetedUniqueValues() : null;
  const raw = column.getFilterValue();
  const selected = new Set(Array.isArray(raw) ? (raw as string[]) : []);

  const toggle = (value: string, on: boolean) => {
    const next = new Set(selected);

    if (on) next.add(value);
    else next.delete(value);

    column.setFilterValue(next.size ? [...next] : undefined);
  };

  return (
    <Menu>
      <MenuTrigger render={<Button variant="outline" size="sm" className="h-9 border-dashed" />}>
        <CirclePlusIcon className="size-4" />
        {title}
        {selected.size > 0 && (
          <Badge variant="secondary" className="ml-1 rounded-sm px-1 font-normal">
            {selected.size > 2
              ? `${selected.size} selected`
              : options
                  .filter((o) => selected.has(o.value))
                  .map((o) => o.label)
                  .join(", ")}
          </Badge>
        )}
      </MenuTrigger>
      <MenuContent align="start" className="w-52">
        <MenuGroup>
          <MenuLabel>{title}</MenuLabel>
        </MenuGroup>
        <MenuSeparator />
        {options.map((o) => (
          <MenuCheckboxItem
            key={o.value}
            checked={selected.has(o.value)}
            onCheckedChange={(on) => toggle(o.value, on === true)}
          >
            <span className="flex-1">{o.label}</span>
            {counts && (
              <span className="text-chatcn-fg-muted ml-auto font-mono text-xs">
                {counts.get(o.value) ?? 0}
              </span>
            )}
          </MenuCheckboxItem>
        ))}
        {selected.size > 0 && (
          <>
            <MenuSeparator />
            <MenuItem onClick={() => column.setFilterValue(undefined)}>Clear filter</MenuItem>
          </>
        )}
      </MenuContent>
    </Menu>
  );
}
