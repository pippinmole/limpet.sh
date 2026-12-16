import type { SVGProps } from "react";

/** The limpet.sh mark, the same shape as apps/web's LimpetMark. */
export function Logo(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 32 32" fill="currentColor" aria-hidden="true" {...props}>
      <path
        fillRule="evenodd"
        d="M9 1h14a8 8 0 0 1 8 8v14a8 8 0 0 1-8 8H9a8 8 0 0 1-8-8V9a8 8 0 0 1 8-8zM10 16.5a2.5 2.5 0 0 1 5 0v4a2.5 2.5 0 0 1-5 0zM17 10.5a2.5 2.5 0 0 1 5 0v10a2.5 2.5 0 0 1-5 0z"
      />
    </svg>
  );
}
