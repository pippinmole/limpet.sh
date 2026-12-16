import { Logo } from "@/components/logo";
import { site } from "@/lib/site";

/** The size social networks expect. */
export const ogImageSize = { width: 1200, height: 630 };

// The dark theme's colors as hex: ImageResponse reads neither CSS variables nor oklch.
const color = {
  background: "#0a0a0a",
  foreground: "#ededed",
  muted: "#a1a1a1",
  subtle: "#7c7c7c",
  border: "#2a2a2a",
  node: "#454545",
};

const INSET = 48;
const FOOTER = 96;

/** The social preview image of a docs page, drawn by ImageResponse: flexbox and inline styles only. */
export function OgImage({
  title,
  description,
  section,
}: {
  title: string;
  description?: string;
  section?: string;
}) {
  const { width, height } = ogImageSize;
  const lines = [INSET, height - INSET - FOOTER, height - INSET];

  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        position: "relative",
        backgroundColor: color.background,
        color: color.foreground,
      }}
    >
      <PixelMark />

      {/* The boxed grid of the limpet.sh home page: two rails, and lines with square nodes. */}
      {[INSET, width - INSET].map((x) => (
        <div
          key={x}
          style={{
            position: "absolute",
            left: x,
            top: 0,
            width: 1,
            height,
            backgroundColor: color.border,
          }}
        />
      ))}
      {lines.map((y) => (
        <div
          key={y}
          style={{
            position: "absolute",
            left: 0,
            top: y,
            width,
            height: 1,
            backgroundColor: color.border,
          }}
        />
      ))}
      {lines.flatMap((y) =>
        [INSET, width - INSET].map((x) => (
          <div
            key={`${x}-${y}`}
            style={{
              position: "absolute",
              left: x - 6,
              top: y - 6,
              width: 13,
              height: 13,
              border: `1px solid ${color.node}`,
              backgroundColor: color.background,
            }}
          />
        )),
      )}

      <div
        style={{
          position: "absolute",
          left: INSET + 48,
          top: INSET,
          width: 640,
          height: height - 2 * INSET - FOOTER,
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
        }}
      >
        {section && (
          <div style={{ fontSize: 26, color: color.subtle, marginBottom: 20 }}>{section}</div>
        )}
        {/* Long text gets a smaller size and one more line, then ends in an ellipsis. */}
        <div
          style={{
            display: "block",
            wordBreak: "break-word",
            letterSpacing: "-0.02em",
            ...(title.length > 24
              ? { fontSize: 56, lineHeight: 1.1, lineClamp: 3 }
              : { fontSize: 80, lineHeight: 1.05, lineClamp: 2 }),
          }}
        >
          {title}
        </div>
        {description && (
          <div
            style={{
              display: "block",
              wordBreak: "break-word",
              lineHeight: 1.4,
              ...(description.length > 120
                ? { fontSize: 26, lineClamp: 4 }
                : { fontSize: 30, lineClamp: 3 }),
              color: color.muted,
              marginTop: 26,
            }}
          >
            {description}
          </div>
        )}
      </div>

      <div
        style={{
          position: "absolute",
          left: INSET + 48,
          right: INSET + 48,
          bottom: INSET,
          height: FOOTER,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          fontSize: 28,
        }}
      >
        <div style={{ display: "flex", alignItems: "center" }}>
          <Logo width={38} height={38} color={color.foreground} />
          <div style={{ marginLeft: 16 }}>{site.name}</div>
        </div>
        <div style={{ color: color.subtle }}>{new URL(site.docsUrl).host}</div>
      </div>
    </div>
  );
}

const CELL = 14;
const MARK = { x: 59, y: 8, cells: 22 };

/** The home page's field of pixels, with the pixels that fall inside the limpet.sh mark lit up. */
function PixelMark() {
  const { width, height } = ogImageSize;
  const pixels = [];

  for (let row = 0; row * CELL < height; row++) {
    for (let col = 0; col * CELL < width; col++) {
      const noise = random(col, row);
      const lit = insideMark(
        ((col - MARK.x + 0.5) / MARK.cells) * 32,
        ((row - MARK.y + 0.5) / MARK.cells) * 32,
      );
      // The field fades out to the left, behind the text.
      const fade = Math.max(0, (col * CELL) / width - 0.45);
      const opacity = lit ? 0.45 + noise * 0.55 : fade * (0.15 + noise * 0.35);

      if (opacity < 0.02) continue;

      const size = lit ? 6 : 2;

      pixels.push(
        <rect
          key={`${col}-${row}`}
          x={col * CELL + (CELL - size) / 2}
          y={row * CELL + (CELL - size) / 2}
          width={size}
          height={size}
          fill={color.foreground}
          fillOpacity={opacity.toFixed(2)}
        />,
      );
    }
  }

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      style={{ position: "absolute", left: 0, top: 0 }}
    >
      {pixels}
    </svg>
  );
}

/** Whether a point is in the mark, in the 32x32 units of components/logo.tsx. */
function insideMark(x: number, y: number) {
  const inRoundedRect = (left: number, top: number, w: number, h: number, r: number) => {
    if (x < left || x > left + w || y < top || y > top + h) return false;

    const dx = Math.max(left + r - x, 0, x - (left + w - r));
    const dy = Math.max(top + r - y, 0, y - (top + h - r));

    return Math.hypot(dx, dy) <= r;
  };

  return (
    inRoundedRect(1, 1, 30, 30, 8) &&
    !inRoundedRect(10, 14, 5, 9, 2.5) &&
    !inRoundedRect(17, 8, 5, 15, 2.5)
  );
}

/** A fixed pseudo-random number from 0 to 1 per cell, so every build draws the same image. */
function random(x: number, y: number) {
  const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;

  return n - Math.floor(n);
}
