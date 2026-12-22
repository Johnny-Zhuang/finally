"use client";

import { AreaSeries, type IChartApi, type ISeriesApi } from "lightweight-charts";
import { useEffect, useMemo, useRef } from "react";
import { createTerminalChart, toChartPoint } from "@/lib/chart";
import { directionClass, formatMoney, formatSignedMoney } from "@/lib/format";
import type { PricePoint, Snapshot } from "@/lib/types";
import { Panel } from "./Panel";

/** Chart points need unique times, so the last snapshot in each second wins. */
export function snapshotPoints(snapshots: Snapshot[]): PricePoint[] {
  const bySecond = new Map(
    snapshots.map((s) => [Math.floor(Date.parse(s.recorded_at) / 1000), s.total_value] as const),
  );
  return Array.from(bySecond, ([time, value]) => ({ time, value }));
}

interface PnlChartProps {
  snapshots: Snapshot[] | null;
  liveTotal: number | null;
}

export function PnlChart({ snapshots, liveTotal }: PnlChartProps) {
  const container = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi>(null);
  const series = useRef<ISeriesApi<"Area">>(null);
  const recorded = useMemo(() => snapshotPoints(snapshots ?? []), [snapshots]);

  useEffect(() => {
    const instance = createTerminalChart(container.current!);
    instance.applyOptions({ handleScroll: false, handleScale: false, layout: { attributionLogo: false } });
    chart.current = instance;
    series.current = instance.addSeries(AreaSeries, {
      lineColor: "#209dd7",
      topColor: "rgba(32, 157, 215, 0.3)",
      bottomColor: "rgba(32, 157, 215, 0.02)",
      lineWidth: 2,
      priceLineVisible: false,
      priceFormat: { type: "custom", formatter: formatMoney, minMove: 0.01 },
    });
    return () => instance.remove();
  }, []);

  // The line ends at the live value, so even a single snapshot draws a line.
  useEffect(() => {
    const points = recorded.map(toChartPoint);
    const last = recorded.at(-1);
    if (last && liveTotal !== null) {
      const now = Math.max(Math.floor(Date.now() / 1000), last.time + 1);
      points.push(toChartPoint({ time: now, value: liveTotal }));
    }
    series.current!.setData(points);
    chart.current!.timeScale().fitContent();
  }, [recorded, liveTotal]);

  const change = liveTotal !== null && recorded.length > 0 ? liveTotal - recorded[0].value : null;

  return (
    <Panel
      area="pnl"
      title="Portfolio value"
      aside={
        change !== null && (
          <>
            <span className={directionClass(change)}>{formatSignedMoney(change)}</span> in the last 24 hours
          </>
        )
      }
    >
      <div data-testid="pnl-chart" data-points={snapshots?.length ?? 0} className="relative min-h-0 flex-1">
        <div ref={container} className="absolute inset-0" />
      </div>
    </Panel>
  );
}
