import { cn } from "@/lib/utils";
import { LimpetMark } from "@/components/brand";

/** The limpet.sh mark and wordmark. */
export function Logo({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-2", className)}>
      <LimpetMark className="size-6 text-chatcn-fg" />
      <span className="chatcn-text-18 font-semibold tracking-tight text-chatcn-fg">
        limpet<span className="text-chatcn-fg-subtle">.sh</span>
      </span>
    </span>
  );
}
