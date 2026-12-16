import type { SVGProps } from "react";

import { LIMPET_COLORS, LIMPET_PIXELS } from "@/components/limpet-pixels";

/** The limpet.sh mark, the same as apps/web's LimpetMark. 16 pixels square, so it's sharpest at multiples of 16. */
export function Logo(props: SVGProps<SVGSVGElement>) {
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
