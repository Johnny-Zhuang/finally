"use client";

import { BaselineSeries, LineStyle, type IChartApi, type IPriceLine, type ISeriesApi } from "lightweight-charts";
import { useEffect, useRef, useState } from "react";
import { createTerminalChart, toChartPoint } from "@/lib/chart";
import { directionClass, formatPrice, formatSignedPercent } from "@/lib/format";
import type { PricePoint, PriceUpdate } from "@/lib/types";
import { PriceFlash } from "./PriceFlash";

interface MainChartProps {
  ticker: string | null;
  update: PriceUpdate | undefined;
  getHistory: (ticker: string) => readonly PricePoint[];
}

/** Price since page load, green above the day's baseline price and red below it. */
export function MainChart({ ticker, update, getHistory }: MainChartProps) {
  const container = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi>(null);
  const series = useRef<ISeriesApi<"Baseline">>(null);
  const baseline = useRef<IPriceLine>(null);
  const drawnTicker = useRef<string>(null);
  // The chart keeps the whole session in view until the user zooms or pans.
  const [following, setFollowing] = useState(true);

  useEffect(() => {
    const instance = createTerminalChart(container.current!);
    chart.current = instance;
    series.current = instance.addSeries(BaselineSeries, {
      topLineColor: "#34c795",
      topFillColor1: "rgba(52, 199, 149, 0.28)",
      topFillColor2: "rgba(52, 199, 149, 0.02)",
      bottomLineColor: "#ff6f73",
      bottomFillColor1: "rgba(255, 111, 115, 0.02)",
      bottomFillColor2: "rgba(255, 111, 115, 0.28)",
      lineWidth: 2,
      priceLineStyle: LineStyle.Dotted,
    });
    baseline.current = series.current.createPriceLine({
      price: 0,
      color: "#8190a0",
      lineWidth: 1,
      lineStyle: LineStyle.Solid,
      title: "Day baseline",
    });
    return () => {
      drawnTicker.current = null;
      instance.remove();
    };
  }, []);

  const open = update?.open_price ?? null;
  useEffect(() => {
    if (open === null) return;
    series.current!.applyOptions({ baseValue: { type: "price", price: open } });
    baseline.current!.applyOptions({ price: open });
  }, [open]);

  useEffect(() => {
    const points = ticker ? getHistory(ticker) : [];
    const last = points.at(-1);
    if (ticker !== drawnTicker.current || !last) {
      series.current!.setData(points.map(toChartPoint));
      drawnTicker.current = last ? ticker : null;
    } else {
      series.current!.update(toChartPoint(last));
    }
    if (following) chart.current!.timeScale().fitContent();
  }, [ticker, update?.timestamp, following, getHistory]);

  const stopFollowing = () => setFollowing(false);

  return (
    <section
      data-testid="main-chart"
      aria-label="Price chart"
      className="area-chart flex min-h-0 min-w-0 flex-col bg-panel"
    >
      <header className="flex flex-wrap items-baseline gap-x-4 gap-y-1 px-3.5 pt-3 pb-1">
        <h2 data-testid="main-chart-ticker" className="text-[24px] leading-7 figure-wide">
          {ticker ?? "–"}
        </h2>
        {update && (
          <>
            <span className="text-[24px] leading-7 figure-wide">
              <PriceFlash update={update} />
            </span>
            <span className={`text-[14px] font-medium ${directionClass(update.day_change_percent)}`}>
              {update.day_change > 0 ? "+" : ""}
              {formatPrice(update.day_change)} ({formatSignedPercent(update.day_change_percent)}) today
            </span>
          </>
        )}
        {!following && (
          <button
            type="button"
            className="ml-auto text-action hover:underline"
            onClick={() => setFollowing(true)}
          >
            Show whole session
          </button>
        )}
      </header>
      <div className="relative min-h-0 flex-1">
        <div ref={container} className="absolute inset-0" onWheel={stopFollowing} onPointerDown={stopFollowing} />
      </div>
    </section>
  );
}
