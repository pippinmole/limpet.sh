import { TrendCard } from "./parts";

const FILL = "var(--chatcn-gray-400)";
const BARS = [60, 95, 45, 120, 80, 140, 70, 100, 55, 90];
const SERVERS = [90, 70, 52, 38, 26];

// The graphs' frames with neutral shapes and no numbers, blurred: what the
// Overview shows behind a popup until a server has reported.
export function BlankTrends() {
  return (
    <div aria-hidden inert className="flex flex-col gap-4 opacity-80 blur-[5px] select-none">
      <div className="flex gap-2">
        <div className="bg-chatcn-fill-active h-8 w-32 rounded-md" />
        <div className="bg-chatcn-fill-active h-8 w-36 rounded-md" />
      </div>
      <TrendCard title="Open vulnerabilities">
        <svg viewBox="0 0 800 270" preserveAspectRatio="none" className="h-80 w-full">
          <Grid width={800} lines={[1, 65, 130, 195, 260]} />
          <path fill={FILL} d="M0,90C120,60 200,120 300,95S440,40 520,70S700,130 800,120V260H0Z" />
        </svg>
      </TrendCard>
      <div className="grid gap-4 lg:grid-cols-2">
        <TrendCard title="New vs fixed per week">
          <svg viewBox="0 0 400 180" preserveAspectRatio="none" className="h-60 w-full">
            <Grid width={400} lines={[1, 60, 120, 179]} />
            {BARS.map((h, i) => (
              <rect key={i} fill={FILL} x={i * 40 + 9} y={180 - h} width={22} height={h} rx={3} />
            ))}
          </svg>
        </TrendCard>
        <TrendCard title="Servers to fix first">
          <div className="flex flex-1 flex-col justify-around gap-4">
            {SERVERS.map((w) => (
              <div
                key={w}
                className="bg-chatcn-border h-3.5 rounded-sm"
                style={{ width: `${w}%` }}
              />
            ))}
          </div>
        </TrendCard>
      </div>
    </div>
  );
}

function Grid({ width, lines }: { width: number; lines: number[] }) {
  return lines.map((y) => (
    <line key={y} x1={0} x2={width} y1={y} y2={y} stroke="var(--chatcn-gray-200)" />
  ));
}
