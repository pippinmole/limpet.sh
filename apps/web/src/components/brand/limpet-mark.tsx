import type { SVGProps } from "react";

import { cn } from "@/lib/utils";

import { LIMPET_COLORS, LIMPET_PIXELS } from "./limpet-pixels";

/** The limpet.sh mark: a limpet on its rock. 16 pixels square, so it's sharpest at multiples of 16. */
export function LimpetMark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 16 16" shapeRendering="crispEdges" aria-hidden="true" {...props}>
      {LIMPET_PIXELS.flatMap((row, y) =>
        [...row].map((key, x) =>
          key === "." ? null : (
            <rect key={`${x}-${y}`} x={x} y={y} width={1} height={1} fill={LIMPET_COLORS[key]} />
          ),
        ),
      )}
    </svg>
  );
}

/**
 * The mark at 32px, with a wave breaking over it every few seconds. It stays still for people who prefer reduced
 * motion. The image is wider than the mark to make room for the wave; the negative margins take that room back.
 */
export function AnimatedLimpetMark({ className }: { className?: string }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element -- next/image doesn't optimize SVG
    <img
      src="/brand/limpet-animated.svg"
      alt=""
      width={48}
      height={32}
      className={cn("-mx-2 h-8 w-12 max-w-none", className)}
    />
  );
}
