import * as React from "react";
import { cn } from "@/lib/utils";

const Input = React.forwardRef<HTMLInputElement, React.ComponentProps<"input">>(
  ({ className, type, ...props }, ref) => {
    return (
      <input
        type={type}
        className={cn(
          "rounded-chatcn-md border-chatcn-border bg-chatcn-card text-chatcn-fg file:text-chatcn-fg placeholder:text-chatcn-fg-subtle hover:border-chatcn-border-hover focus-visible:shadow-chatcn-input-focus chatcn-text-14 flex h-8 w-full border px-2.5 py-1 transition-[border-color,box-shadow] duration-150 file:border-0 file:bg-transparent file:text-sm file:font-medium focus-visible:border-transparent focus-visible:outline-hidden disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-chatcn-red-border max-md:text-base",
          className,
        )}
        ref={ref}
        {...props}
      />
    );
  },
);

Input.displayName = "Input";

export { Input };
