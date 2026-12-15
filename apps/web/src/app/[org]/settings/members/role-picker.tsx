"use client";

import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { ROLE_DESCRIPTIONS, ROLE_LABELS, type Role } from "@/lib/roles";

// Only an owner inviting by email can offer ownership here.
const ORDER: Role[] = ["member", "admin"];
const INVITE_ROLES: Role[] = [...ORDER, "owner"];

// Roles as selectable cards, each with what it allows.
export function RolePicker({
  id,
  value,
  onChange,
  allowOwner = false,
}: {
  id: string;
  value: Role;
  allowOwner?: boolean;
  onChange: (r: Role) => void;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <span id={`${id}-label`} className="text-sm leading-none font-medium">
        Role
      </span>
      <RadioGroup
        id={id}
        value={value}
        onValueChange={(v) => onChange(v as Role)}
        aria-labelledby={`${id}-label`}
        className="grid-cols-1 gap-2 sm:grid-cols-2"
      >
        {(allowOwner ? INVITE_ROLES : ORDER).map((r) => (
          <label
            key={r}
            htmlFor={`${id}-${r}`}
            className="has-[[data-state=checked]]:border-chatcn-primary has-[[data-state=checked]]:bg-chatcn-fill/50 hover:bg-chatcn-fill/30 flex cursor-pointer items-start gap-3 rounded-md border p-3 transition-colors"
          >
            <RadioGroupItem id={`${id}-${r}`} value={r} className="mt-0.5" />
            <span className="flex flex-col gap-0.5">
              <span className="text-sm font-medium">{ROLE_LABELS[r]}</span>
              <span className="text-chatcn-fg-muted text-xs">{ROLE_DESCRIPTIONS[r]}</span>
            </span>
          </label>
        ))}
      </RadioGroup>
    </div>
  );
}
