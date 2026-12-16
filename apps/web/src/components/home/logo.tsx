import { cn } from "@/lib/utils";
import { AnimatedLimpetMark, LimpetMark } from "@/components/brand";

/** The limpet.sh mark and wordmark. `animated` is for one prominent place per page. */
export function Logo({ className, animated = false }: { className?: string; animated?: boolean }) {
  return (
    <span className={cn("inline-flex items-center gap-2", className)}>
      {animated ? <AnimatedLimpetMark /> : <LimpetMark className="size-8" />}
      <span className="chatcn-text-18 font-semibold tracking-tight text-chatcn-fg">
        limpet<span className="text-chatcn-fg-subtle">.sh</span>
      </span>
    </span>
  );
}
