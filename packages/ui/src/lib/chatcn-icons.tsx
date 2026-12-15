import {
  type CSSProperties,
  createElement,
  type ForwardRefExoticComponent,
  forwardRef,
  type RefAttributes,
  type SVGAttributes,
} from "react";

/** Shape elements an icon may contain. */
export type IconElement = "path" | "circle" | "rect" | "ellipse" | "line" | "polyline" | "polygon";

/** An icon's drawing: a flat list of [element, attributes] pairs, lucide compatible. */
export type IconNode = ReadonlyArray<readonly [IconElement, Readonly<Record<string, string>>]>;

export interface IconProps extends SVGAttributes<SVGSVGElement> {
  /** Width and height. Number means px. Default 24. */
  size?: number | string;
  /** Stroke width in viewBox units (24 grid). Default 1.5. */
  strokeWidth?: number | string;
  /** Keep the rendered stroke at `strokeWidth` px at any size. */
  absoluteStrokeWidth?: boolean;
  /** Stroke color. Default currentColor. */
  color?: string;
  /** Accessible name. Renders <title> and sets role="img"; without it the icon is aria-hidden. */
  title?: string;
  /**
   * Draw the icon stroke by stroke (needs `chatcn-icons/draw.css` imported once, or the chatcn
   * theme, which carries the same rules). `"hover"`: when the icon is hovered or focused.
   * `"parent"` (or `true`): when the nearest `button`, `a`, `[role=button]` or
   * `[data-icon-trigger]` is. `"mount"`: once, when it appears. Reduced motion keeps the icon
   * still. Without the prop nothing is added.
   */
  draw?: boolean | IconDraw;
}

/** When an icon draws itself. */
export type IconDraw = "hover" | "parent" | "mount";

export type Icon = ForwardRefExoticComponent<IconProps & RefAttributes<SVGSVGElement>>;

/** Drop-in aliases for code migrating from lucide-react. */
export type LucideIcon = Icon;
export type LucideProps = IconProps;

const toPascal = (name: string): string =>
  name
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");

/**
 * Builds a React icon component from an icon node.
 * `name` is the kebab-case icon name, used for the class `chatcn-icon-<name>` and displayName.
 */
export function createIcon(name: string, iconNode: IconNode): Icon {
  const Component = forwardRef<SVGSVGElement, IconProps>(function ChatcnIcon(
    {
      size = 24,
      strokeWidth = 1.5,
      absoluteStrokeWidth = false,
      color = "currentColor",
      title,
      draw,
      className,
      children,
      ...rest
    },
    ref,
  ) {
    const stroke = absoluteStrokeWidth
      ? (Number(strokeWidth) * 24) / Number.parseFloat(String(size))
      : strokeWidth;
    const labelled = Boolean(title || rest["aria-label"] || rest["aria-labelledby"]);
    const drawMode = draw === true ? "parent" : draw || undefined;

    return createElement(
      "svg",
      {
        ref,
        xmlns: "http://www.w3.org/2000/svg",
        width: size,
        height: size,
        viewBox: "0 0 24 24",
        fill: "none",
        stroke: color,
        strokeWidth: stroke,
        strokeLinecap: "round",
        strokeLinejoin: "round",
        "data-slot": "icon",
        className: className
          ? `chatcn-icon chatcn-icon-${name} ${className}`
          : `chatcn-icon chatcn-icon-${name}`,
        ...(labelled ? { role: "img" } : { "aria-hidden": true }),
        ...(drawMode ? { "data-draw": drawMode } : null),
        ...rest,
      },
      title ? createElement("title", null, title) : null,
      ...iconNode.map(([tag, attrs], i) =>
        createElement(
          tag,
          drawMode
            ? // Path order is draw order: each path's index staggers it (draw.css caps it at 3).
              { key: i, ...attrs, pathLength: 1, style: { "--ci-i": i } as CSSProperties }
            : { key: i, ...attrs },
        ),
      ),
      children,
    );
  });

  Component.displayName = `${toPascal(name)}Icon`;

  return Component;
}

export const ArchiveIcon: Icon = createIcon("archive", [
  [
    "path",
    { d: "M4.75 3.5h14.5a2 2 0 0 1 2 2v1a2 2 0 0 1-2 2H4.75a2 2 0 0 1-2-2v-1a2 2 0 0 1 2-2" },
  ],
  ["path", { d: "M4.5 11.5v6.75a2.5 2.5 0 0 0 2.5 2.5h10a2.5 2.5 0 0 0 2.5-2.5V11.5" }],
  ["path", { d: "M10 12.75h4" }],
]);

export const ArrowDownIcon: Icon = createIcon("arrow-down", [
  ["path", { d: "m5.5 12.5 4.73 4.73a2.5 2.5 0 0 0 3.54 0l4.73-4.73" }],
  ["path", { d: "M12 5v9" }],
]);

export const ArrowLeftIcon: Icon = createIcon("arrow-left", [
  ["path", { d: "m11.5 5.5-4.73 4.73a2.5 2.5 0 0 0 0 3.54l4.73 4.73" }],
  ["path", { d: "M19 12h-9" }],
]);

export const ArrowRightIcon: Icon = createIcon("arrow-right", [
  ["path", { d: "m12.5 18.5 4.73-4.73a2.5 2.5 0 0 0 0-3.54L12.5 5.5" }],
  ["path", { d: "M5 12h9" }],
]);

export const ArrowUpIcon: Icon = createIcon("arrow-up", [
  ["path", { d: "m18.5 11.5-4.73-4.73a2.5 2.5 0 0 0-3.54 0L5.5 11.5" }],
  ["path", { d: "M12 19v-9" }],
]);

export const BanIcon: Icon = createIcon("ban", [
  ["path", { d: "M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0" }],
  ["path", { d: "m7.76 7.76 8.48 8.48" }],
]);

export const BellIcon: Icon = createIcon("bell", [
  [
    "path",
    {
      d: "M6 12.53V9.5a6 6 0 0 1 12 0v3.03a2 2 0 0 0 .21.89l.7 1.41A1.5 1.5 0 0 1 17.57 17H6.43a1.5 1.5 0 0 1-1.34-2.17l.7-1.41a2 2 0 0 0 .21-.89",
    },
  ],
  ["path", { d: "M14 20a2.5 2.5 0 0 1-4 0" }],
]);

export const BellRingIcon: Icon = createIcon("bell-ring", [
  [
    "path",
    {
      d: "M6 12.53V9.5a6 6 0 0 1 12 0v3.03a2 2 0 0 0 .21.89l.7 1.41A1.5 1.5 0 0 1 17.57 17H6.43a1.5 1.5 0 0 1-1.34-2.17l.7-1.41a2 2 0 0 0 .21-.89",
    },
  ],
  ["path", { d: "M14 20a2.5 2.5 0 0 1-4 0" }],
  ["path", { d: "M2.82 7.04a9.5 9.5 0 0 1 2.82-4.6" }],
  ["path", { d: "M18.36 2.44a9.5 9.5 0 0 1 2.82 4.6" }],
]);

export const BotIcon: Icon = createIcon("bot", [
  ["path", { d: "M7 8h10a3 3 0 0 1 3 3v6.5a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V11a3 3 0 0 1 3-3" }],
  ["path", { d: "M11.1 4.5a.9.9 0 1 0 1.8 0 .9.9 0 1 0-1.8 0" }],
  ["path", { d: "M9 12.75V15" }],
  ["path", { d: "M15 12.75V15" }],
]);

export const BoxIcon: Icon = createIcon("box", [
  [
    "path",
    {
      d: "m13 2.68 6.57 3.79a2 2 0 0 1 1 1.73v7.6a2 2 0 0 1-1 1.73L13 21.32a2 2 0 0 1-2 0l-6.57-3.79a2 2 0 0 1-1-1.73V8.2a2 2 0 0 1 1-1.73L11 2.68a2 2 0 0 1 2 0",
    },
  ],
  ["path", { d: "M6.25 8.7 11 11.43a2 2 0 0 0 2 0l4.75-2.73" }],
  ["path", { d: "M12 11.7v6.9" }],
]);

export const BugIcon: Icon = createIcon("bug", [
  ["path", { d: "M12 9a5 5 0 0 1 5 5v2a5 5 0 0 1-5 5 5 5 0 0 1-5-5v-2a5 5 0 0 1 5-5" }],
  ["path", { d: "M9 6.5a3 3 0 0 1 6 0" }],
  ["path", { d: "M12 12.5V18" }],
  ["path", { d: "M2.75 15H7" }],
  ["path", { d: "M21.25 15H17" }],
  ["path", { d: "m3.75 10 3.75 2.25" }],
  ["path", { d: "m20.25 10-3.75 2.25" }],
  ["path", { d: "m3.75 20.5 3.75-2.25" }],
  ["path", { d: "m20.25 20.5-3.75-2.25" }],
]);

export const CalendarPlusIcon: Icon = createIcon("calendar-plus", [
  ["path", { d: "M11 4.75h2" }],
  [
    "path",
    {
      d: "M18.98 4.92A3 3 0 0 1 21 7.75V18a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V7.75a3 3 0 0 1 2.02-2.83",
    },
  ],
  ["path", { d: "M8 2.5V7" }],
  ["path", { d: "M16 2.5V7" }],
  ["path", { d: "M6.25 10.25h11.5" }],
  ["path", { d: "M9.25 15.5h5.5" }],
  ["path", { d: "M12 12.75v5.5" }],
]);

export const CheckIcon: Icon = createIcon("check", [
  ["path", { d: "m4.5 12.75 3.23 3.23a2.5 2.5 0 0 0 3.54 0l8.48-8.48" }],
]);

export const ChevronDownIcon: Icon = createIcon("chevron-down", [
  ["path", { d: "m6 9.25 4.23 4.23a2.5 2.5 0 0 0 3.54 0L18 9.25" }],
]);

export const ChevronLeftIcon: Icon = createIcon("chevron-left", [
  ["path", { d: "m14.75 6-4.23 4.23a2.5 2.5 0 0 0 0 3.54L14.75 18" }],
]);

export const ChevronRightIcon: Icon = createIcon("chevron-right", [
  ["path", { d: "m9.25 18 4.23-4.23a2.5 2.5 0 0 0 0-3.54L9.25 6" }],
]);

export const ChevronUpIcon: Icon = createIcon("chevron-up", [
  ["path", { d: "m18 14.75-4.23-4.23a2.5 2.5 0 0 0-3.54 0L6 14.75" }],
]);

export const ChevronsLeftIcon: Icon = createIcon("chevrons-left", [
  ["path", { d: "m10.83 7-3.59 3.59a2 2 0 0 0 0 2.82L10.83 17" }],
  ["path", { d: "m17.33 7-3.59 3.59a2 2 0 0 0 0 2.82L17.33 17" }],
]);

export const ChevronsRightIcon: Icon = createIcon("chevrons-right", [
  ["path", { d: "m13.17 7 3.59 3.59a2 2 0 0 1 0 2.82L13.17 17" }],
  ["path", { d: "m6.67 7 3.59 3.59a2 2 0 0 1 0 2.82L6.67 17" }],
]);

export const ChevronsUpDownIcon: Icon = createIcon("chevrons-up-down", [
  ["path", { d: "m7.5 9 3.09-3.09a2 2 0 0 1 2.82 0L16.5 9" }],
  ["path", { d: "m7.5 15 3.09 3.09a2 2 0 0 0 2.82 0L16.5 15" }],
]);

export const CircleIcon: Icon = createIcon("circle", [
  ["path", { d: "M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0" }],
]);

export const CircleCheckIcon: Icon = createIcon("circle-check", [
  ["path", { d: "M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0" }],
  ["path", { d: "m8 12.25 1.51 1.51a1.75 1.75 0 0 0 2.48 0l4.26-4.26" }],
]);

export const CirclePlusIcon: Icon = createIcon("circle-plus", [
  ["path", { d: "M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0" }],
  ["path", { d: "M8 12h8" }],
  ["path", { d: "M12 8v8" }],
]);

export const CircleXIcon: Icon = createIcon("circle-x", [
  ["path", { d: "M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0" }],
  ["path", { d: "m9 9 6 6" }],
  ["path", { d: "m15 9-6 6" }],
]);

export const ClockIcon: Icon = createIcon("clock", [
  ["path", { d: "M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0" }],
  ["path", { d: "M12 6.75v4.26a1.75 1.75 0 0 0 .85 1.5l2.9 1.74" }],
]);

export const Columns2Icon: Icon = createIcon("columns-2", [
  ["path", { d: "M6 3h12a3 3 0 0 1 3 3v12a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3" }],
  ["path", { d: "M12 6.25v11.5" }],
]);

export const CopyIcon: Icon = createIcon("copy", [
  [
    "path",
    {
      d: "M11.5 9h7a2.5 2.5 0 0 1 2.5 2.5v7a2.5 2.5 0 0 1-2.5 2.5h-7A2.5 2.5 0 0 1 9 18.5v-7A2.5 2.5 0 0 1 11.5 9",
    },
  ],
  ["path", { d: "M6 15h-.5A2.5 2.5 0 0 1 3 12.5v-7A2.5 2.5 0 0 1 5.5 3h7A2.5 2.5 0 0 1 15 5.5V6" }],
]);

export const CpuIcon: Icon = createIcon("cpu", [
  ["path", { d: "M8 5h8a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3" }],
  [
    "path",
    {
      d: "M10.75 9.25h2.5a1.5 1.5 0 0 1 1.5 1.5v2.5a1.5 1.5 0 0 1-1.5 1.5h-2.5a1.5 1.5 0 0 1-1.5-1.5v-2.5a1.5 1.5 0 0 1 1.5-1.5",
    },
  ],
  ["path", { d: "M9.5 2.5V5" }],
  ["path", { d: "M9.5 19v2.5" }],
  ["path", { d: "M2.5 9.5H5" }],
  ["path", { d: "M19 9.5h2.5" }],
  ["path", { d: "M14.5 2.5V5" }],
  ["path", { d: "M14.5 19v2.5" }],
  ["path", { d: "M2.5 14.5H5" }],
  ["path", { d: "M19 14.5h2.5" }],
]);

export const DownloadIcon: Icon = createIcon("download", [
  ["path", { d: "M3.5 15v2.5a3 3 0 0 0 3 3h11a3 3 0 0 0 3-3V15" }],
  ["path", { d: "m7.5 10.5 3.09 3.09a2 2 0 0 0 2.82 0l3.09-3.09" }],
  ["path", { d: "M12 3.5v7" }],
]);

export const EllipsisIcon: Icon = createIcon("ellipsis", [
  ["path", { d: "M4.9 12a.6.6 0 1 0 1.2 0 .6.6 0 1 0-1.2 0" }],
  ["path", { d: "M11.4 12a.6.6 0 1 0 1.2 0 .6.6 0 1 0-1.2 0" }],
  ["path", { d: "M17.9 12a.6.6 0 1 0 1.2 0 .6.6 0 1 0-1.2 0" }],
]);

export const ExternalLinkIcon: Icon = createIcon("external-link", [
  ["path", { d: "M10.5 6.5h-4a3 3 0 0 0-3 3v8a3 3 0 0 0 3 3h8a3 3 0 0 0 3-3v-4" }],
  ["path", { d: "M14.5 3.5H18A2.5 2.5 0 0 1 20.5 6v3.5" }],
  ["path", { d: "m10.5 13.5 6.46-6.46" }],
]);

export const EyeIcon: Icon = createIcon("eye", [
  [
    "path",
    {
      d: "M2.77 11.36a10.19 10.19 0 0 1 18.46 0 1.5 1.5 0 0 1 0 1.28 10.19 10.19 0 0 1-18.46 0 1.5 1.5 0 0 1 0-1.28",
    },
  ],
  ["path", { d: "M9 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0" }],
]);

export const FileTextIcon: Icon = createIcon("file-text", [
  [
    "path",
    {
      d: "M7 2.5h5.88a1.5 1.5 0 0 1 1.06.44l5.12 5.12a1.5 1.5 0 0 1 .44 1.06V19a2.5 2.5 0 0 1-2.5 2.5H7A2.5 2.5 0 0 1 4.5 19V5A2.5 2.5 0 0 1 7 2.5",
    },
  ],
  ["path", { d: "M13.5 3.25v3.5a1.75 1.75 0 0 0 1.75 1.75h3.5" }],
  ["path", { d: "M8.25 12.5h7.5" }],
  ["path", { d: "M8.25 16.5h7.5" }],
  ["path", { d: "M8.25 8.5H10" }],
]);

export const GithubIcon: Icon = createIcon("github", [
  [
    "path",
    {
      d: "M9.75 21.25v-3.5C6.5 17 4.5 14.75 4.5 11c0-1.25.35-2.4 1-3.35L5.25 3.5 9 5.4c1-.25 2-.4 3-.4s2 .15 3 .4l3.75-1.9-.25 4.15c.65.95 1 2.1 1 3.35 0 3.75-2 6-5.25 6.75v3.5",
    },
  ],
  ["path", { d: "M9.75 19.25c-3 1-3.5-1.5-5.5-1.5" }],
]);

export const HistoryIcon: Icon = createIcon("history", [
  ["path", { d: "M5.49 17.46A8.5 8.5 0 1 0 6.54 5.49" }],
  ["path", { d: "m8.21 8.65-2.94-.26a2 2 0 0 1-1.82-2.16l.26-2.94" }],
  ["path", { d: "M12 8v3.14a1.5 1.5 0 0 0 .74 1.29L15 13.75" }],
]);

export const HourglassIcon: Icon = createIcon("hourglass", [
  ["path", { d: "M5.5 2.75h13" }],
  ["path", { d: "M5.5 21.25h13" }],
  ["path", { d: "M7.25 5.75v.46a2.5 2.5 0 0 0 .73 1.77l8.04 8.04a2.5 2.5 0 0 1 .73 1.77v.46" }],
  ["path", { d: "M16.75 5.75v.46a2.5 2.5 0 0 1-.73 1.77l-1.9 1.9" }],
  ["path", { d: "m9.88 14.12-1.9 1.9a2.5 2.5 0 0 0-.73 1.77v.46" }],
]);

export const InfoIcon: Icon = createIcon("info", [
  ["path", { d: "M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0" }],
  ["path", { d: "M12 11.25v5.25" }],
  ["path", { d: "M12 7.75h.01" }],
]);

export const KeyRoundIcon: Icon = createIcon("key-round", [
  ["path", { d: "M9.25 8.75a6 6 0 1 0 12 0 6 6 0 1 0-12 0" }],
  ["path", { d: "m11 13-7.75 7.75" }],
  ["path", { d: "m5.75 18.25 2 2" }],
  ["path", { d: "M16 7.25a.75.75 0 1 0 1.5 0 .75.75 0 1 0-1.5 0" }],
]);

export const KeyboardIcon: Icon = createIcon("keyboard", [
  ["path", { d: "M5.5 5h13a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3h-13a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3" }],
  ["path", { d: "M6.5 9.25h.01" }],
  ["path", { d: "M6.5 12.25h.01" }],
  ["path", { d: "M10.17 9.25h.01" }],
  ["path", { d: "M10.17 12.25h.01" }],
  ["path", { d: "M13.83 9.25h.01" }],
  ["path", { d: "M13.83 12.25h.01" }],
  ["path", { d: "M17.5 9.25h.01" }],
  ["path", { d: "M17.5 12.25h.01" }],
  ["path", { d: "M8 15.5h8" }],
]);

export const LaptopIcon: Icon = createIcon("laptop", [
  [
    "path",
    {
      d: "M7 4.5h10A2.5 2.5 0 0 1 19.5 7v6a2.5 2.5 0 0 1-2.5 2.5H7A2.5 2.5 0 0 1 4.5 13V7A2.5 2.5 0 0 1 7 4.5",
    },
  ],
  ["path", { d: "M2.75 19.25h18.5" }],
]);

export const LayoutGridIcon: Icon = createIcon("layout-grid", [
  ["path", { d: "M5.5 3.5h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2h-3a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2" }],
  ["path", { d: "M15.5 3.5h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2h-3a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2" }],
  ["path", { d: "M5.5 13.5h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2h-3a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2" }],
  ["path", { d: "M15.5 13.5h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2h-3a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2" }],
]);

export const LoaderCircleIcon: Icon = createIcon("loader-circle", [
  ["path", { d: "M12 3a9 9 0 1 1-9 9" }],
]);

export const LockIcon: Icon = createIcon("lock", [
  ["path", { d: "M7 10.5h10a3 3 0 0 1 3 3V18a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3v-4.5a3 3 0 0 1 3-3" }],
  ["path", { d: "M8 7.5V7a4 4 0 0 1 4-4 4 4 0 0 1 4 4v.5" }],
]);

export const LogOutIcon: Icon = createIcon("log-out", [
  ["path", { d: "M9.5 3h-3a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3h3" }],
  ["path", { d: "m16.5 16.5 3.09-3.09a2 2 0 0 0 0-2.82L16.5 7.5" }],
  ["path", { d: "M9.25 12h7.25" }],
]);

export const MailIcon: Icon = createIcon("mail", [
  ["path", { d: "M5.75 5h12.5a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H5.75a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3" }],
  ["path", { d: "m3.75 7.5 6.86 4.58a2.5 2.5 0 0 0 2.78 0l6.86-4.58" }],
]);

export const MegaphoneIcon: Icon = createIcon("megaphone", [
  [
    "path",
    {
      d: "M5 6.5h4.76a1.5 1.5 0 0 0 .47-.08l8.3-2.76a1.5 1.5 0 0 1 1.97 1.42v9.84a1.5 1.5 0 0 1-1.97 1.42l-8.3-2.76a1.5 1.5 0 0 0-.47-.08H5a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2",
    },
  ],
  ["path", { d: "m5.75 16.5.74 3.33A1.5 1.5 0 0 0 7.95 21h.03a1.5 1.5 0 0 0 1.48-1.75L9 16.5" }],
]);

export const MenuIcon: Icon = createIcon("menu", [
  ["path", { d: "M4 6h16" }],
  ["path", { d: "M4 12h16" }],
  ["path", { d: "M4 18h16" }],
]);

export const MinusIcon: Icon = createIcon("minus", [["path", { d: "M5 12h14" }]]);

export const ModelIcon: Icon = createIcon("model", [
  ["path", { d: "M6 3h12a3 3 0 0 1 3 3v12a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3" }],
  [
    "path",
    {
      d: "m12.88 7.88 3.24 3.24a1.25 1.25 0 0 1 0 1.76l-3.24 3.24a1.25 1.25 0 0 1-1.76 0l-3.24-3.24a1.25 1.25 0 0 1 0-1.76l3.24-3.24a1.25 1.25 0 0 1 1.76 0",
    },
  ],
]);

export const MonitorIcon: Icon = createIcon("monitor", [
  [
    "path",
    { d: "M5.75 3.5h12.5a3 3 0 0 1 3 3v6.75a3 3 0 0 1-3 3H5.75a3 3 0 0 1-3-3V6.5a3 3 0 0 1 3-3" },
  ],
  ["path", { d: "M8 20.25h8" }],
]);

export const MoonIcon: Icon = createIcon("moon", [
  ["path", { d: "M11.47 3.27a8.75 8.75 0 1 0 9.26 9.26 6.75 6.75 0 0 1-9.26-9.26" }],
]);

export const NetworkIcon: Icon = createIcon("network", [
  [
    "path",
    {
      d: "M10.75 3h2.5A1.75 1.75 0 0 1 15 4.75v2a1.75 1.75 0 0 1-1.75 1.75h-2.5A1.75 1.75 0 0 1 9 6.75v-2A1.75 1.75 0 0 1 10.75 3",
    },
  ],
  [
    "path",
    {
      d: "M4.25 15.5h2.5a1.75 1.75 0 0 1 1.75 1.75v2.5a1.75 1.75 0 0 1-1.75 1.75h-2.5a1.75 1.75 0 0 1-1.75-1.75v-2.5a1.75 1.75 0 0 1 1.75-1.75",
    },
  ],
  [
    "path",
    {
      d: "M17.25 15.5h2.5a1.75 1.75 0 0 1 1.75 1.75v2.5a1.75 1.75 0 0 1-1.75 1.75h-2.5a1.75 1.75 0 0 1-1.75-1.75v-2.5a1.75 1.75 0 0 1 1.75-1.75",
    },
  ],
  ["path", { d: "M5.5 12.75a1.5 1.5 0 0 1 1.5-1.5h10a1.5 1.5 0 0 1 1.5 1.5" }],
]);

export const PackageIcon: Icon = createIcon("package", [
  [
    "path",
    {
      d: "m13 2.68 6.57 3.79a2 2 0 0 1 1 1.73v7.6a2 2 0 0 1-1 1.73L13 21.32a2 2 0 0 1-2 0l-6.57-3.79a2 2 0 0 1-1-1.73V8.2a2 2 0 0 1 1-1.73L11 2.68a2 2 0 0 1 2 0",
    },
  ],
  ["path", { d: "M6.25 8.7 11 11.43a2 2 0 0 0 2 0l4.75-2.73" }],
  ["path", { d: "M12 11.7v6.9" }],
  ["path", { d: "m7.75 4.6 8.55 4.9" }],
]);

export const PanelLeftIcon: Icon = createIcon("panel-left", [
  ["path", { d: "M6 3h12a3 3 0 0 1 3 3v12a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3" }],
  ["path", { d: "M9 6.25v11.5" }],
]);

export const PencilIcon: Icon = createIcon("pencil", [
  [
    "path",
    {
      d: "m3.79 18.63.87-2.6a1.5 1.5 0 0 1 .36-.58l9.65-9.65a2.5 2.5 0 0 1 3.53 0 2.5 2.5 0 0 1 0 3.53l-9.65 9.65a1.5 1.5 0 0 1-.58.36l-2.6.87a1.25 1.25 0 0 1-1.58-1.58",
    },
  ],
  ["path", { d: "m13.25 7.21 3.54 3.54" }],
]);

export const PlugIcon: Icon = createIcon("plug", [
  [
    "path",
    { d: "M7.5 8.5h9A1.5 1.5 0 0 1 18 10v1a6 6 0 0 1-6 6 6 6 0 0 1-6-6v-1a1.5 1.5 0 0 1 1.5-1.5" },
  ],
  ["path", { d: "M9.5 2.75V5.5" }],
  ["path", { d: "M14.5 2.75V5.5" }],
  ["path", { d: "M12 17v4.25" }],
]);

export const PlusIcon: Icon = createIcon("plus", [
  ["path", { d: "M5 12h14" }],
  ["path", { d: "M12 5v14" }],
]);

export const RefreshCcwIcon: Icon = createIcon("refresh-ccw", [
  ["path", { d: "M19.63 13.34A7.76 7.76 0 0 0 9.1 4.81" }],
  ["path", { d: "M10.11 7.95 7.55 6.87a1.88 1.88 0 0 1-.99-2.47l1.09-2.55" }],
  ["path", { d: "M4.37 10.66a7.76 7.76 0 0 0 10.53 8.53" }],
  ["path", { d: "m13.89 16.05 2.56 1.08a1.88 1.88 0 0 1 .99 2.47l-1.09 2.55" }],
]);

export const RefreshCwIcon: Icon = createIcon("refresh-cw", [
  ["path", { d: "M4.37 13.34A7.76 7.76 0 0 1 14.9 4.81" }],
  ["path", { d: "m13.89 7.95 2.56-1.08a1.88 1.88 0 0 0 .99-2.47l-1.09-2.55" }],
  ["path", { d: "M19.63 10.66A7.76 7.76 0 0 1 9.1 19.19" }],
  ["path", { d: "m10.11 16.05-2.56 1.08a1.88 1.88 0 0 0-.99 2.47l1.09 2.55" }],
]);

export const RotateCwIcon: Icon = createIcon("rotate-cw", [
  ["path", { d: "M18.51 17.46a8.5 8.5 0 1 1-1.05-11.97" }],
  ["path", { d: "m15.79 8.65 2.94-.26a2 2 0 0 0 1.82-2.16l-.26-2.94" }],
]);

export const ScrollTextIcon: Icon = createIcon("scroll-text", [
  [
    "path",
    {
      d: "M5.5 7a2 2 0 1 1 2-2v13.5A2.5 2.5 0 0 0 10 21h7a2.5 2.5 0 0 0 2.5-2.5v-13A2.5 2.5 0 0 0 17 3H5.5",
    },
  ],
  ["path", { d: "M11 8.5h5" }],
  ["path", { d: "M11 12.5h5" }],
  ["path", { d: "M11 16.5h3" }],
]);

export const SearchIcon: Icon = createIcon("search", [
  ["path", { d: "M4 10.75a6.75 6.75 0 1 0 13.5 0 6.75 6.75 0 1 0-13.5 0" }],
  ["path", { d: "m15.75 15.75 4.5 4.5" }],
]);

export const SearchXIcon: Icon = createIcon("search-x", [
  ["path", { d: "M4 10.75a6.75 6.75 0 1 0 13.5 0 6.75 6.75 0 1 0-13.5 0" }],
  ["path", { d: "m15.75 15.75 4.5 4.5" }],
  ["path", { d: "m8.25 8.25 5 5" }],
  ["path", { d: "m13.25 8.25-5 5" }],
]);

export const SendIcon: Icon = createIcon("send", [
  [
    "path",
    {
      d: "m19.9 5.69-3.91 11.26a1.5 1.5 0 0 1-2.79.12l-1.72-3.8a1.5 1.5 0 0 0-.75-.75l-3.8-1.72a1.5 1.5 0 0 1 .12-2.79L18.31 4.1a1.25 1.25 0 0 1 1.59 1.59",
    },
  ],
  ["path", { d: "m11.25 12.75 5-5" }],
]);

export const ServerIcon: Icon = createIcon("server", [
  [
    "path",
    {
      d: "M5.5 3h13A2.5 2.5 0 0 1 21 5.5V8a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 8V5.5A2.5 2.5 0 0 1 5.5 3",
    },
  ],
  [
    "path",
    {
      d: "M5.5 13.5h13A2.5 2.5 0 0 1 21 16v2.5a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 18.5V16a2.5 2.5 0 0 1 2.5-2.5",
    },
  ],
  ["path", { d: "M7 6.75h.01" }],
  ["path", { d: "M7 17.25h.01" }],
]);

export const SettingsIcon: Icon = createIcon("settings", [
  [
    "path",
    {
      d: "m9.17 5.26.2-.98a1.5 1.5 0 0 1 1.47-1.21h2.32a1.5 1.5 0 0 1 1.47 1.21l.2.98a1.5 1.5 0 0 0 .72 1.01l-.37-.21a1.5 1.5 0 0 0 1.24.12l.95-.32a1.5 1.5 0 0 1 1.79.67l1.16 2.01a1.5 1.5 0 0 1-.31 1.88l-.76.66a1.5 1.5 0 0 0-.52 1.13v-.42a1.5 1.5 0 0 0 .52 1.13l.76.66a1.5 1.5 0 0 1 .31 1.88l-1.16 2.01a1.5 1.5 0 0 1-1.79.67l-.95-.32a1.5 1.5 0 0 0-1.24.12l.37-.21a1.5 1.5 0 0 0-.72 1.01l-.2.98a1.5 1.5 0 0 1-1.47 1.21h-2.32a1.5 1.5 0 0 1-1.47-1.21l-.2-.98a1.5 1.5 0 0 0-.72-1.01l.37.21a1.5 1.5 0 0 0-1.24-.12l-.95.32a1.5 1.5 0 0 1-1.79-.67l-1.16-2.01a1.5 1.5 0 0 1 .31-1.88l.76-.66a1.5 1.5 0 0 0 .52-1.13v.42a1.5 1.5 0 0 0-.52-1.13l-.76-.66a1.5 1.5 0 0 1-.31-1.88l1.16-2.01a1.5 1.5 0 0 1 1.79-.67l.95.32a1.5 1.5 0 0 0 1.24-.12l-.37.21a1.5 1.5 0 0 0 .72-1.01",
    },
  ],
  ["path", { d: "M9.25 12a2.75 2.75 0 1 0 5.5 0 2.75 2.75 0 1 0-5.5 0" }],
]);

export const Settings2Icon: Icon = createIcon("settings-2", [
  ["path", { d: "M5.75 7a2.75 2.75 0 1 0 5.5 0 2.75 2.75 0 1 0-5.5 0" }],
  ["path", { d: "M14.25 7H21" }],
  ["path", { d: "M12.75 17a2.75 2.75 0 1 0 5.5 0 2.75 2.75 0 1 0-5.5 0" }],
  ["path", { d: "M3 17h6.75" }],
]);

export const ShieldAlertIcon: Icon = createIcon("shield-alert", [
  [
    "path",
    {
      d: "m13.63 3.31 5.02 1.73A2 2 0 0 1 20 6.93v5.32C20 17 16.5 20 12 21.5 7.5 20 4 17 4 12.25V6.93a2 2 0 0 1 1.35-1.89l5.02-1.73a5 5 0 0 1 3.26 0",
    },
  ],
  ["path", { d: "M12 7.75v4.75" }],
  ["path", { d: "M12 16h.01" }],
]);

export const ShieldCheckIcon: Icon = createIcon("shield-check", [
  [
    "path",
    {
      d: "m13.63 3.31 5.02 1.73A2 2 0 0 1 20 6.93v5.32C20 17 16.5 20 12 21.5 7.5 20 4 17 4 12.25V6.93a2 2 0 0 1 1.35-1.89l5.02-1.73a5 5 0 0 1 3.26 0",
    },
  ],
  ["path", { d: "m8.5 12 1.26 1.26a1.75 1.75 0 0 0 2.48 0l3.51-3.51" }],
]);

export const SquareTerminalIcon: Icon = createIcon("square-terminal", [
  ["path", { d: "M6 3h12a3 3 0 0 1 3 3v12a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3" }],
  ["path", { d: "m7.5 8.75 1.87 1.87a1.25 1.25 0 0 1 0 1.76L7.5 14.25" }],
  ["path", { d: "M12.5 15.25h4" }],
]);

export const SunIcon: Icon = createIcon("sun", [
  ["path", { d: "M8 12a4 4 0 1 0 8 0 4 4 0 1 0-8 0" }],
  ["path", { d: "M19 12h2.25" }],
  ["path", { d: "m16.95 16.95 1.59 1.59" }],
  ["path", { d: "M12 19v2.25" }],
  ["path", { d: "m7.05 16.95-1.59 1.59" }],
  ["path", { d: "M5 12H2.75" }],
  ["path", { d: "M7.05 7.05 5.46 5.46" }],
  ["path", { d: "M12 5V2.75" }],
  ["path", { d: "m16.95 7.05 1.59-1.59" }],
]);

export const Trash2Icon: Icon = createIcon("trash-2", [
  ["path", { d: "M3.5 6h17" }],
  ["path", { d: "M10 3h4" }],
  ["path", { d: "m5.75 9.25.6 9.41A2.5 2.5 0 0 0 8.85 21h6.3a2.5 2.5 0 0 0 2.5-2.34l.6-9.41" }],
  ["path", { d: "M10 11.5V17" }],
  ["path", { d: "M14 11.5V17" }],
]);

export const TriangleAlertIcon: Icon = createIcon("triangle-alert", [
  [
    "path",
    {
      d: "m13.74 4.64 6.95 12.17a2 2 0 0 1-1.74 2.99H5.05a2 2 0 0 1-1.74-2.99l6.95-12.17a2 2 0 0 1 3.48 0",
    },
  ],
  ["path", { d: "M12 9.25V13" }],
  ["path", { d: "M12 16.25h.01" }],
]);

export const UsersIcon: Icon = createIcon("users", [
  ["path", { d: "M13 7.75a4 4 0 1 1-8 0 4 4 0 1 1 8 0" }],
  ["path", { d: "M2.5 21v-1.5a4 4 0 0 1 4-4h5a4 4 0 0 1 4 4V21" }],
  ["path", { d: "M15.52 3.76a3.5 3.5 0 0 1 3.73 3.49 3.5 3.5 0 0 1-3.21 3.49" }],
  ["path", { d: "M21.25 21v-3.75a3.75 3.75 0 0 0-3.75-3.75" }],
]);

export const WrapTextIcon: Icon = createIcon("wrap-text", [
  ["path", { d: "M3 6h18" }],
  ["path", { d: "M3 12h15a3 3 0 0 1 0 6h-1.5" }],
  ["path", { d: "m15 15.5-1.62 1.62a1.25 1.25 0 0 0 0 1.76L15 20.5" }],
  ["path", { d: "M3 18h5.5" }],
]);

export const XIcon: Icon = createIcon("x", [
  ["path", { d: "m6 6 12 12" }],
  ["path", { d: "m18 6-3.88 3.88" }],
  ["path", { d: "M9.88 14.12 6 18" }],
]);
