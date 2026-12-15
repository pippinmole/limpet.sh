import { cn } from "@/lib/utils";

// The boxed grid: two rails on the content edges, dividers between sections, square nodes where they meet.
// Rails sit at min(100rem, 100% - 4rem), wider than the max-w-6xl content, to leave a gutter. Hidden below xl, where the content runs edge to edge.
// Stacking: rails (20), then dividers and nodes (30), all under the sticky navbar (40), which draws its own rails.

function Node({ className }: { className?: string }) {
  return (
    <span
      className={cn("absolute size-2 border border-chatcn-border-strong bg-chatcn-bg", className)}
    />
  );
}

/** Corner nodes on a horizontal line; place inside a `relative` element whose top or bottom edge is the line. */
export function FrameNodes({ edge = "top" }: { edge?: "top" | "bottom" }) {
  const y = edge === "top" ? "top-0 -translate-y-1/2" : "bottom-0 translate-y-1/2";

  return (
    <div
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute inset-x-0 z-30 mx-auto hidden max-w-[min(100rem,calc(100%-4rem))] xl:block",
        edge === "top" ? "top-0" : "bottom-0",
      )}
    >
      <Node className={cn("left-0 -translate-x-1/2", y)} />
      <Node className={cn("right-0 translate-x-1/2", y)} />
    </div>
  );
}

export function FrameRails() {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-y-0 left-1/2 z-20 hidden w-full max-w-[min(100rem,calc(100%-4rem))] -translate-x-1/2 border-x border-chatcn-border xl:block"
    />
  );
}

export function FrameDivider() {
  return (
    <div aria-hidden="true" className="relative z-30 border-t border-chatcn-border">
      <FrameNodes />
    </div>
  );
}
