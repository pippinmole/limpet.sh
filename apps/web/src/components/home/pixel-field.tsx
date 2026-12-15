"use client";

import * as React from "react";

const CELL = 14;
const SIZE = 2;

// A grid of pixels that twinkle; a soft glow follows the pointer.
export function PixelField({ className }: { className?: string }) {
  const ref = React.useRef<HTMLCanvasElement>(null);

  React.useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");

    if (!canvas || !ctx) return;

    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let cols = 0;
    let rows = 0;
    let seeds = new Float32Array(0);
    let color = "currentColor";
    let accent = color;
    const pointer = { x: -1e4, y: -1e4 };
    let frame = 0;
    let raf = 0;

    const readColors = () => {
      const style = getComputedStyle(canvas);

      color = style.color;
      accent = style.getPropertyValue("--chatcn-accent").trim() || color;
    };

    const resize = () => {
      const dpr = window.devicePixelRatio || 1;
      const { width, height } = canvas.getBoundingClientRect();

      canvas.width = width * dpr;
      canvas.height = height * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      cols = Math.ceil(width / CELL);
      rows = Math.ceil(height / CELL);
      seeds = Float32Array.from({ length: cols * rows }, () => Math.random());
      readColors();
    };

    const draw = (t: number) => {
      // Theme can flip at any time; re-read colors about once a second.
      if (++frame % 60 === 0) readColors();

      ctx.clearRect(0, 0, canvas.width, canvas.height);

      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
          const s = seeds[y * cols + x]!;
          const px = x * CELL;
          const py = y * CELL;
          const twinkle = still ? 0.5 : 0.5 + 0.5 * Math.sin(t / 900 + s * 40);
          const d = Math.hypot(px - pointer.x, py - pointer.y);
          const glow = Math.max(0, 1 - d / 160);

          if (s > 0.985 || glow > 0) {
            ctx.fillStyle = accent;
            ctx.globalAlpha = Math.max(s > 0.985 ? twinkle * 0.9 : 0, glow * 0.8);
          } else {
            ctx.fillStyle = color;
            ctx.globalAlpha = 0.08 + twinkle * 0.14 * s;
          }

          ctx.fillRect(px, py, SIZE, SIZE);
        }
      }

      ctx.globalAlpha = 1;

      if (!still) raf = requestAnimationFrame(draw);
    };

    const onMove = (e: PointerEvent) => {
      const r = canvas.getBoundingClientRect();

      pointer.x = e.clientX - r.left;
      pointer.y = e.clientY - r.top;
    };

    resize();
    raf = requestAnimationFrame(draw);
    const ro = new ResizeObserver(() => {
      resize();

      if (still) draw(0);
    });

    ro.observe(canvas);
    window.addEventListener("pointermove", onMove);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      window.removeEventListener("pointermove", onMove);
    };
  }, []);

  return <canvas ref={ref} aria-hidden="true" className={className} />;
}
