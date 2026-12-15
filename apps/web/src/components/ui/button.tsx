import { buttonVariants as chatcnButtonVariants } from "@upkeep/ui/components/chatcn/button";
import { Slot as SlotPrimitive } from "radix-ui";
import * as React from "react";

import { cn } from "@/lib/utils";

// The chatcn button, keeping the dashboard's variant names and `asChild`.
const VARIANTS = {
  default: { variant: "solid" },
  outline: { variant: "outline" },
  ghost: { variant: "ghost" },
  secondary: { variant: "subtle" },
  destructive: {
    variant: "solid",
    className: "bg-chatcn-red text-white hover:bg-chatcn-red/90",
  },
  link: {
    variant: "ghost",
    className:
      "h-auto px-0 text-chatcn-fg underline-offset-4 hover:bg-transparent hover:underline active:scale-100",
  },
} as const;

const SIZES = {
  default: "md",
  sm: "sm",
  lg: "lg",
  icon: "icon-md",
  "icon-sm": "icon-xs",
  "icon-lg": "icon-lg",
} as const;

type ButtonVariantProps = {
  variant?: keyof typeof VARIANTS | null;
  size?: keyof typeof SIZES | null;
  className?: string;
};

function buttonVariants({ variant, size, className }: ButtonVariantProps = {}) {
  const v = VARIANTS[variant ?? "default"];

  return cn(
    chatcnButtonVariants({ variant: v.variant, size: SIZES[size ?? "default"] }),
    "className" in v && v.className,
    className,
  );
}

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>, Omit<ButtonVariantProps, "className"> {
  asChild?: boolean;
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? SlotPrimitive.Slot : "button";

    return (
      <Comp
        data-slot="button"
        className={buttonVariants({ variant, size, className })}
        ref={ref}
        {...props}
      />
    );
  },
);

Button.displayName = "Button";

export { Button, buttonVariants };
