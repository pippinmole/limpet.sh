// Draws the limpet.sh logo in every format from the pixel maps below. After changing them, run from the repo root:
//
//   bun scripts/brand.ts
//
// Each character is one pixel: "." is empty, letters are looked up in `palette`.
import { writeFileSync } from "node:fs";
import { crc32, deflateSync } from "node:zlib";

const palette: Record<string, string> = {
  R: "#f08a4b", // shell
  W: "#ffe0b0", // stripes
  T: "#b5552a", // shaded edge
  F: "#f7c9b0", // foot
  K: "#2a1c08", // eyes
  S: "#69758a", // rock
  N: "#465064", // pits in the rock
  A: "#3aa7c9", // water
  U: "#7fd3e6", // ripples
  O: "#e6f8fb", // foam
};

const px = (map: string) =>
  map
    .trim()
    .split("\n")
    .map((row) => row.trim());

const shell = px(`
  .........RR.....
  .......RRWRR....
  ......RRWRWRT...
  ....RRRWRRRWRT..
  ...RRWWRRRRWRT..
  ..RRWRRRRRRRWRT.
  .RRWRRRRRRRRWRT.
  RRWRRRRRRRRRRWRT
  RR.RR.RRRR.RR.RT`);
const eyesOpen = px(`
  KK..KK
  KK..KK`);
const eyesShut = px(`
  ......
  KK..KK`);
const foot = px(`
  FFFFFFFFFFFFFF
  FFFFFFFFFFFFFF`);
const rock = px(`
  .SSSSSSSSSSSSSS.
  SSSNSSSSSSSNNSSS
  SSSSSSNNSSSSSSSN
  .NSSSSSSSSSNNNN.`);
const wave = px(`
  .....OOOO......................
  ...OOAAAAOO....................
  ..OAAAAAAAAOO..................
  .OAOOAAAAAAAAOO................
  .O..OAAAAAAAAAAOO..............
  ....AAAAAAAAAAAAAOO............
  ...OAAAAAAAAAAAAAAAOO..........
  ...AAAAAUAAAAAAAAAAAAOO........
  ..OAAAAAAAAUUAAAAAAAAAAOOO.....
  ..AAAAUUAAAAAAAAUUAAAAAAAAOOO..
  .OAAAAAAAAUUAAAAAAAAUUAAAAAAAOO
  .AAAUAAAAAAAAAUUAAAAAAAUUAAAAAA`);

type Layer = [map: string[], x: number, y: number];
type Grid = string[][];

const WIDTH = 24;
const HEIGHT = 16;
const WAVE_Y = 4;

const poses = {
  up: [
    [rock, 4, 12],
    [foot, 5, 10],
    [shell, 4, 2],
    [eyesOpen, 10, 7],
  ],
  down: [
    [rock, 4, 12],
    [foot, 5, 10],
    [shell, 4, 3],
    [eyesOpen, 10, 8],
  ],
  shut: [
    [rock, 4, 12],
    [foot, 5, 10],
    [shell, 4, 3],
    [eyesShut, 10, 8],
  ],
} satisfies Record<string, Layer[]>;

type Step = { ms: number; pose: keyof typeof poses; waveX?: number };

// Still for six seconds, then a wave breaks over the limpet, which clamps down until it has passed.
const steps: Step[] = [
  { ms: 6000, pose: "up" },
  { ms: 110, pose: "up", waveX: 21 },
  { ms: 110, pose: "up", waveX: 17 },
  { ms: 110, pose: "down", waveX: 13 },
  ...[9, 5, 1, -3, -7, -11, -15, -19, -23, -27].map((waveX): Step => ({
    ms: 110,
    pose: "shut",
    waveX,
  })),
  { ms: 350, pose: "shut" },
  { ms: 150, pose: "down" },
  { ms: 120, pose: "up" },
];

/** Paints layers in order onto an empty grid; whatever falls outside it is cut off. */
function paint(layers: Layer[], width: number, height: number): Grid {
  const grid: Grid = Array.from({ length: height }, () => Array<string>(width).fill("."));

  for (const [map, left, top] of layers)
    map.forEach((row, r) =>
      [...row].forEach((key, c) => {
        if (key !== "." && grid[top + r]?.[left + c]) grid[top + r][left + c] = key;
      }),
    );

  return grid;
}

// ---- SVG

/** One path per color, made of horizontal runs. */
function paths(grid: Grid) {
  const runs = new Map<string, string>();

  grid.forEach((row, y) => {
    for (let x = 0; x < row.length;) {
      let n = 1;

      while (row[x + n] === row[x]) n++;

      if (row[x] !== ".") runs.set(row[x], `${runs.get(row[x]) ?? ""}M${x} ${y}h${n}v1h-${n}z`);

      x += n;
    }
  });

  return [...runs].map(([key, d]) => `<path fill="${palette[key]}" d="${d}"/>`).join("");
}

const svg = (width: number, height: number, body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width * 16}" height="${height * 16}" shape-rendering="crispEdges">${body}</svg>\n`;

function animatedSvg() {
  const total = steps.reduce((sum, s) => sum + s.ms, 0);

  // Every value holds until the next keyframe (step-end), so nothing slides between pixels.
  const keyframes = (name: string, css: (step: Step) => string) => {
    let at = 0;
    let previous = "";
    let body = "";

    for (const step of steps) {
      const value = css(step);

      if (value !== previous) body += `${+((at / total) * 100).toFixed(3)}%{${value}}`;

      previous = value;
      at += step.ms;
    }

    return `@keyframes ${name}{${body}}`;
  };

  const names = Object.keys(poses) as (keyof typeof poses)[];
  const offscreen = WIDTH;
  const style = [
    ...names.filter((n) => n !== "up").map((n) => `.${n}{visibility:hidden}`),
    `.wave{transform:translateX(${offscreen}px)}`,
    `@media (prefers-reduced-motion:no-preference){`,
    ...[...names, "wave"].map((n) => `.${n}{animation:${n} ${total}ms step-end infinite}`),
    `}`,
    ...names.map((n) => keyframes(n, (s) => `visibility:${s.pose === n ? "visible" : "hidden"}`)),
    keyframes("wave", (s) => `transform:translateX(${s.waveX ?? offscreen}px)`),
  ].join("");

  const groups = names.map((n) => `<g class="${n}">${paths(paint(poses[n], WIDTH, HEIGHT))}</g>`);
  const water = paths(paint([[wave, 0, WAVE_Y]], wave[0].length, HEIGHT));

  return svg(
    WIDTH,
    HEIGHT,
    `<style>${style}</style>${groups.join("")}<g class="wave">${water}</g>`,
  );
}

// ---- PNG and ICO

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/** The grid centered on a square of `size` pixels, transparent unless there's a background. */
function png(grid: Grid, size: number, cell: number, background?: string) {
  const inset = (size - grid.length * cell) / 2;
  const raw = Buffer.alloc(size * (size * 4 + 1)); // a filter byte (0), then RGBA, per row

  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const key = grid[Math.floor((y - inset) / cell)]?.[Math.floor((x - inset) / cell)] ?? ".";
      const color = palette[key] ?? background;

      if (color) raw.set([...rgb(color), 255], y * (size * 4 + 1) + 1 + x * 4);
    }

  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);

    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);

    return out;
  };

  const header = Buffer.alloc(13);

  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 6], 8); // 8 bits per channel, RGBA

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function ico(images: { size: number; data: Buffer }[]) {
  const header = Buffer.alloc(6 + images.length * 16);
  let offset = header.length;

  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);

  images.forEach(({ size, data }, i) => {
    const at = 6 + i * 16;

    header.set([size, size], at);
    header.writeUInt16LE(1, at + 4);
    header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(data.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += data.length;
  });

  return Buffer.concat([header, ...images.map((i) => i.data)]);
}

// ---- GIF

/** The animation, looping forever on a transparent background. */
function gif(cell: number) {
  const keys = [".", ...Object.keys(palette)];
  const bits = 4; // up to 16 colors
  const u16 = (n: number) => [n & 255, n >> 8];
  const size = [...u16(WIDTH * cell), ...u16(HEIGHT * cell)];
  const colors = Array.from({ length: 1 << bits }, (_, i) => rgb(palette[keys[i]] ?? "#000000"));
  const out = [
    ...Buffer.from("GIF89a"),
    ...size,
    ...[0x80 | (bits - 1), 0, 0],
    ...colors.flat(),
    ...[0x21, 0xff, 11, ...Buffer.from("NETSCAPE2.0"), 3, 1, 0, 0, 0],
  ];

  for (const { ms, pose, waveX } of steps) {
    const layers: Layer[] = [...poses[pose]];

    if (waveX !== undefined) layers.push([wave, waveX, WAVE_Y]);

    const pixels = paint(layers, WIDTH, HEIGHT).flatMap((row) => {
      const line = row.flatMap((key) => Array<number>(cell).fill(keys.indexOf(key)));

      return Array.from({ length: cell }, () => line).flat();
    });
    const data = lzw(pixels, bits);

    // Clear to transparent before the next frame; color 0 is the transparent one.
    out.push(0x21, 0xf9, 4, (2 << 2) | 1, ...u16(ms / 10), 0, 0);
    out.push(0x2c, 0, 0, 0, 0, ...size, 0, bits);

    for (let i = 0; i < data.length; i += 255) {
      const block = data.slice(i, i + 255);

      out.push(block.length, ...block);
    }

    out.push(0);
  }

  return Buffer.from([...out, 0x3b]);
}

function lzw(pixels: number[], bits: number) {
  const clear = 1 << bits;
  const out: number[] = [];
  let table = new Map<string, number>();
  let width = bits + 1;
  let next = clear + 2;
  let buffer = 0;
  let filled = 0;

  const emit = (code: number) => {
    buffer |= code << filled;

    for (filled += width; filled >= 8; filled -= 8) {
      out.push(buffer & 255);
      buffer >>= 8;
    }
  };

  emit(clear);

  let prefix = pixels[0];

  for (const pixel of pixels.slice(1)) {
    const key = `${prefix},${pixel}`;
    const known = table.get(key);

    if (known !== undefined) {
      prefix = known;
      continue;
    }

    emit(prefix);
    prefix = pixel;

    if (next === 4096) {
      emit(clear);
      table = new Map();
      width = bits + 1;
      next = clear + 2;
    } else {
      if (next === 1 << width) width++;

      table.set(key, next++);
    }
  }

  emit(prefix);
  emit(clear + 1);

  if (filled > 0) out.push(buffer & 255);

  return out;
}

// ---- Files

// The still pose, centered on a square.
const mark = paint(
  poses.up.map(([map, x, y]): Layer => [map, x - 4, y - 1]),
  16,
  16,
);
const markSvg = svg(16, 16, paths(mark));
const favicon = ico([16, 32, 48].map((size) => ({ size, data: png(mark, size, size / 16) })));
const appleIcon = png(mark, 180, 9, "#ffffff"); // iOS paints transparent icons black

const used = Object.entries(palette).filter(([key]) => mark.flat().includes(key));
const pixels = `// Generated by scripts/brand.ts: edit the artwork there.

export const LIMPET_COLORS: Record<string, string> = {
${used.map(([key, color]) => `  ${key}: "${color}",`).join("\n")}
};

/** The limpet.sh mark, one character per pixel: a key of LIMPET_COLORS, or "." for none. */
export const LIMPET_PIXELS = [
${mark.map((row) => `  "${row.join("")}",`).join("\n")}
];
`;

const files: Record<string, string | Buffer> = {
  "apps/web/public/brand/limpet-mark.svg": markSvg,
  "apps/web/public/brand/limpet-mark-512.png": png(mark, 512, 32),
  "apps/web/public/brand/limpet-mark-1024.png": png(mark, 1024, 64),
  "apps/web/public/brand/limpet-animated.svg": animatedSvg(),
  "apps/web/public/brand/limpet-animated.gif": gif(20),
  "apps/web/src/components/brand/limpet-pixels.ts": pixels,
  "apps/docs/components/limpet-pixels.ts": pixels,
};

for (const app of ["apps/web/src/app", "apps/docs/app"]) {
  files[`${app}/icon.svg`] = markSvg;
  files[`${app}/favicon.ico`] = favicon;
  files[`${app}/apple-icon.png`] = appleIcon;
}

for (const [path, data] of Object.entries(files)) {
  writeFileSync(new URL(`../${path}`, import.meta.url), data);
  console.log(path, Buffer.byteLength(data));
}
