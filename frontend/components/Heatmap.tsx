"use client";

import { hierarchy, treemap } from "d3-hierarchy";
import { useState } from "react";
import { formatMoney, formatPrice, formatSignedMoney, formatSignedPercent } from "@/lib/format";
import { useSize } from "@/lib/hooks";
import { pnlState, type LivePosition } from "@/lib/portfolio";
import { EmptyState, Panel } from "./Panel";

const FULL_COLOR_AT = 3; // percent gain or loss that gets the full color
const FILL = { profit: "var(--color-up-fill)", loss: "var(--color-down-fill)" };

/** Neutral at zero, deeper green or red with a larger gain or loss. */
function cellColor(position: LivePosition): string {
  const state = pnlState(position.unrealized_pnl);
  if (state === "flat") return "var(--color-flat)";
  const strength = Math.min(Math.abs(position.unrealized_pnl_percent) / FULL_COLOR_AT, 1);
  return `color-mix(in oklab, ${FILL[state]} ${Math.round(45 + 55 * strength)}%, var(--color-flat))`;
}

function layout(positions: LivePosition[], width: number, height: number) {
  const root = hierarchy<{ children?: LivePosition[] } | LivePosition>({ children: positions })
    .sum((node) => ("market_value" in node ? node.market_value : 0))
    .sort((a, b) => b.value! - a.value!);
  return treemap<{ children?: LivePosition[] } | LivePosition>().size([width, height]).paddingInner(2).round(true)(root)
    .children!;
}

interface HeatmapProps {
  positions: LivePosition[] | null;
  onSelect: (ticker: string) => void;
}

export function Heatmap({ positions, onSelect }: HeatmapProps) {
  const { ref, width, height } = useSize<HTMLDivElement>();
  const [hovered, setHovered] = useState<string | null>(null);
  const detail = positions?.find((p) => p.ticker === hovered);
  const cells = positions?.length ? layout(positions, width, height) : [];

  return (
    <Panel
      area="heat"
      title="Holdings"
      aside={
        detail ? (
          <span className="text-ink">
            {detail.ticker} {formatMoney(detail.market_value)}, {formatPrice(detail.weight * 100)}% of holdings,{" "}
            {formatSignedMoney(detail.unrealized_pnl)}
          </span>
        ) : (
          cells.length > 0 && "Size is weight, color is P&L"
        )
      }
    >
      <div data-testid="heatmap" className="flex min-h-0 flex-1 px-2.5 pb-2.5">
        <div ref={ref} className="relative flex min-w-0 flex-1 overflow-hidden" onMouseLeave={() => setHovered(null)}>
          {positions?.length === 0 && (
            <EmptyState>No positions yet. Buy a stock and it appears here, sized by its share of your holdings.</EmptyState>
          )}
          {cells.map((cell) => {
            const position = cell.data as LivePosition;
            const { ticker } = position;
            const [w, h] = [cell.x1 - cell.x0, cell.y1 - cell.y0];
            return (
              <button
                key={ticker}
                type="button"
                data-testid={`heatmap-cell-${ticker}`}
                data-pnl={pnlState(position.unrealized_pnl)}
                aria-label={`${ticker}, ${formatPrice(position.weight * 100)}% of holdings, ${formatSignedPercent(position.unrealized_pnl_percent)}`}
                onClick={() => onSelect(ticker)}
                onMouseEnter={() => setHovered(ticker)}
                onFocus={() => setHovered(ticker)}
                onBlur={() => setHovered(null)}
                style={{ left: cell.x0, top: cell.y0, width: w, height: h, backgroundColor: cellColor(position) }}
                className="absolute flex flex-col items-start justify-start overflow-hidden p-2 text-left text-white hover:brightness-125"
              >
                {w >= 48 && h >= 28 && <span className="text-[14px] leading-tight font-semibold">{ticker}</span>}
                {w >= 60 && h >= 48 && (
                  <span className="text-[12px]">{formatSignedPercent(position.unrealized_pnl_percent)}</span>
                )}
              </button>
            );
          })}
        </div>
      </div>
    </Panel>
  );
}
