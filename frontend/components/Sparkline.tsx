import type { PricePoint } from "@/lib/types";

const WIDTH = 84;
const HEIGHT = 26;
const PAD = 2;
const MAX_DRAWN = 120;
const FULL_AFTER = 60; // points needed before the line spans the full width

interface SparklineProps {
  ticker: string;
  points: readonly PricePoint[];
  rising: boolean;
}

export function Sparkline({ ticker, points, rising }: SparklineProps) {
  const stride = Math.ceil(points.length / MAX_DRAWN);
  // Count back from the newest point, so the line always ends at the current price.
  const values = points.filter((_, i) => (points.length - 1 - i) % stride === 0).map((p) => p.value);
  const min = Math.min(...values);
  const range = Math.max(...values) - min;
  const step = (WIDTH - 2 * PAD) / (Math.max(values.length, FULL_AFTER) - 1);
  const coords = values.map((value, i) => {
    const level = range > 0 ? (value - min) / range : 0.5;
    return [PAD + i * step, HEIGHT - PAD - level * (HEIGHT - 2 * PAD)];
  });
  const end = coords.at(-1);
  const color = rising ? "var(--color-up)" : "var(--color-down)";

  return (
    <svg
      data-testid={`watchlist-sparkline-${ticker}`}
      width={WIDTH}
      height={HEIGHT}
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      role="img"
      aria-label={`${ticker} price since the page opened`}
      className="block"
    >
      <polyline
        points={coords.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ")}
        fill="none"
        stroke={color}
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      {end && <circle cx={end[0]} cy={end[1]} r="2" fill={color} />}
    </svg>
  );
}
