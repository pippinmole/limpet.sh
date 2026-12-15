"use client";

import * as React from "react";
import { Terminal } from "@upkeep/ui/components/chatcn/terminal";

/** Lines to print, each with the delay in ms before it appears. */
export type TerminalScript = [line: string, delayMs: number][];

const HOLD_MS = 5000;

export function AnimatedTerminal({
  script,
  command,
  cwd,
  height = 300,
  defaultWrap,
}: {
  script: TerminalScript;
  command: string;
  cwd?: string;
  height?: number;
  defaultWrap?: boolean;
}) {
  const [count, setCount] = React.useState(script.length);
  const [startedAt, setStartedAt] = React.useState<number>();
  const [durationMs, setDurationMs] = React.useState(0);

  React.useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    let timer: ReturnType<typeof setTimeout>;
    let start = 0;

    const step = (n: number) => {
      if (n === 0) {
        start = Date.now();
        setStartedAt(start);
      }

      setCount(n);

      if (n < script.length) {
        timer = setTimeout(() => step(n + 1), script[n]![1]);
      } else {
        setDurationMs(Date.now() - start);
        timer = setTimeout(() => step(0), HOLD_MS);
      }
    };

    timer = setTimeout(() => step(0), 400);

    return () => clearTimeout(timer);
  }, [script]);

  const running = count < script.length;

  return (
    <Terminal
      command={command}
      cwd={cwd}
      defaultWrap={defaultWrap}
      text={script
        .slice(0, count)
        .map(([line]) => line)
        .join("\n")}
      running={running}
      startedAt={startedAt}
      exitCode={running ? undefined : 0}
      durationMs={running || !durationMs ? undefined : durationMs}
      height={height}
      className="shadow-chatcn-xl"
    />
  );
}
