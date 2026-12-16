"use client";
"use no memo";

import type { ReactTable } from "@tanstack/react-table";
import { Settings2Icon } from "@limpet/ui/lib/chatcn-icons";

import { Button } from "@/components/ui/button";
import {
  Menu,
  MenuCheckboxItem,
  MenuContent,
  MenuGroup,
  MenuLabel,
  MenuSeparator,
  MenuTrigger,
} from "@limpet/ui/components/chatcn/menu";

import type { DataTableFeatures } from "./features";

// Column visibility toggle. Labels come from the column's `header` when it's
// a string, else the column id.
export function DataTableViewOptions<TData extends object>({
  table,
}: {
  table: ReactTable<DataTableFeatures, TData>;
}) {
  const columns = table.getAllLeafColumns().filter((c) => c.getCanHide());

  if (columns.length === 0) return null;

  return (
    <Menu>
      {/* Icon-only below lg; the aria-label matches the visible text. */}
      <MenuTrigger
        render={<Button variant="outline" size="sm" className="ml-auto h-9" aria-label="Columns" />}
      >
        <Settings2Icon className="size-4" />
        <span className="hidden lg:inline">Columns</span>
      </MenuTrigger>
      <MenuContent align="end" className="w-44">
        <MenuGroup>
          <MenuLabel>Toggle columns</MenuLabel>
        </MenuGroup>
        <MenuSeparator />
        {columns.map((column) => {
          const header = column.columnDef.header;

          return (
            <MenuCheckboxItem
              key={column.id}
              checked={column.getIsVisible()}
              onCheckedChange={(on) => column.toggleVisibility(on === true)}
            >
              {typeof header === "string" ? header : column.id}
            </MenuCheckboxItem>
          );
        })}
      </MenuContent>
    </Menu>
  );
}
