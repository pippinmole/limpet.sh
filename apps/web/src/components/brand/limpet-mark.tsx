import type { SVGProps } from "react";

/** The limpet.sh mark: two pills, short then tall, cut out of a rounded tile. Same shape as public/brand/. */
export function LimpetMark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 32 32" fill="currentColor" aria-hidden="true" {...props}>
      <path
        fillRule="evenodd"
        d="M9 1h14a8 8 0 0 1 8 8v14a8 8 0 0 1-8 8H9a8 8 0 0 1-8-8V9a8 8 0 0 1 8-8zM10 16.5a2.5 2.5 0 0 1 5 0v4a2.5 2.5 0 0 1-5 0zM17 10.5a2.5 2.5 0 0 1 5 0v10a2.5 2.5 0 0 1-5 0z"
      />
    </svg>
  );
}
