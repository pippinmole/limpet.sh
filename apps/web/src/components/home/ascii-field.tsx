"use client";

import * as React from "react";

const RAMP = " :-=+*#";
const CHAR_W = 7.8; // 13px monospace advance, close enough to size the grid
const LINE_H = 14;
const FPS = 12;

// Slowly drifting interference pattern; values land roughly in [-1, 1].
function field(x: number, y: number, t: number) {
  return (
    (Math.sin(x * 0.045 + t * 0.6) +
      Math.sin(y * 0.11 - t * 0.4) +
      Math.sin(x * 0.03 + y * 0.09 + t * 0.5) +
      Math.sin(Math.hypot(x * 0.5 - 60, y - 20) * 0.12 - t)) /
    4
  );
}

function frame(cols: number, rows: number, t: number) {
  let out = "";

  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const v = Math.max(0, field(x, y, t) + 0.15) / 1.15;

      out += RAMP[Math.min(RAMP.length - 1, Math.floor(v * RAMP.length))];
    }

    if (y < rows - 1) out += "\n";
  }

  return out;
}

const preClass =
  "absolute inset-0 m-0 overflow-hidden font-mono text-[13px] leading-[14px] whitespace-pre select-none";

// Animated ASCII noise behind a section; the page's frame dividers draw its edges.
export function AsciiField({ className }: { className?: string }) {
  const ref = React.useRef<HTMLDivElement>(null);
  const body = React.useRef<HTMLPreElement>(null);

  React.useEffect(() => {
    const el = ref.current;
    const pre = body.current;

    if (!el || !pre) return;

    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let cols = 0;
    let rows = 0;
    let raf = 0;
    let last = 0;

    const draw = (now: number) => {
      pre.textContent = frame(cols, rows, now / 1000);
    };

    const loop = (now: number) => {
      if (now - last > 1000 / FPS) {
        last = now;
        draw(now);
      }

      raf = requestAnimationFrame(loop);
    };

    const resize = () => {
      const { width, height } = el.getBoundingClientRect();

      cols = Math.ceil(width / CHAR_W);
      rows = Math.ceil(height / LINE_H);
      draw(performance.now());
    };

    const ro = new ResizeObserver(resize);

    ro.observe(el);
    // Only animate while on screen.
    const io = new IntersectionObserver(([entry]) => {
      cancelAnimationFrame(raf);

      if (entry?.isIntersecting && !still) raf = requestAnimationFrame(loop);
    });

    io.observe(el);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
    };
  }, []);

  return (
    <div ref={ref} aria-hidden="true" className={`pointer-events-none ${className ?? ""}`}>
      <pre ref={body} className={`${preClass} opacity-[0.09]`} />
    </div>
  );
}
