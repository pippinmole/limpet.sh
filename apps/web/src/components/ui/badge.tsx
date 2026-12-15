import * as React from "react";
import { Slot as SlotPrimitive } from "radix-ui";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

// chatcn tones: a tinted fill, a matching border and the solid color for text.
const badgeVariants = cva(
  "chatcn-focus inline-flex items-center gap-1 rounded-chatcn-sm border px-1.5 py-0.5 chatcn-text-12 font-medium whitespace-nowrap [&>svg]:size-3 [&>svg]:shrink-0",
  {
    variants: {
      variant: {
        default: "border-transparent bg-chatcn-primary text-chatcn-primary-fg",
        secondary: "border-transparent bg-chatcn-fill text-chatcn-fg",
        destructive: "border-chatcn-red-border bg-chatcn-red-bg text-chatcn-red",
        outline: "border-chatcn-border text-chatcn-fg",
        success: "border-chatcn-green-border bg-chatcn-green-bg text-chatcn-green",
        warning: "border-chatcn-amber-border bg-chatcn-amber-bg text-chatcn-amber",
        danger: "border-chatcn-red-border bg-chatcn-red-bg text-chatcn-red",
        info: "border-chatcn-blue-border bg-chatcn-blue-bg text-chatcn-blue",
        neutral: "border-transparent bg-chatcn-fill text-chatcn-fg-muted",
        dashed: "border-dashed border-chatcn-border-strong text-chatcn-fg-muted",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>, VariantProps<typeof badgeVariants> {
  asChild?: boolean;
}

function Badge({ className, variant, asChild = false, ...props }: BadgeProps) {
  const Comp = asChild ? SlotPrimitive.Slot : "span";

  return (
    <Comp data-slot="badge" className={cn(badgeVariants({ variant }), className)} {...props} />
  );
}

export { Badge, badgeVariants };
