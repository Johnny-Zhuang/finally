import { ColorType, CrosshairMode, createChart, type IChartApi, type Time, type UTCTimestamp } from "lightweight-charts";
import { formatClock } from "./format";
import type { PricePoint } from "./types";

const FONT = '"Archivo Variable", "Helvetica Neue", Arial, sans-serif';

const toDate = (time: Time) => new Date((time as number) * 1000);

/** A Lightweight Chart in the terminal's colors, with times in the local zone. */
export function createTerminalChart(container: HTMLElement): IChartApi {
  return createChart(container, {
    autoSize: true,
    layout: {
      background: { type: ColorType.Solid, color: "transparent" },
      textColor: "#8190a0",
      fontFamily: FONT,
      fontSize: 11,
    },
    grid: { vertLines: { visible: false }, horzLines: { color: "#1c2631" } },
    rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.12, bottom: 0.1 } },
    timeScale: {
      borderColor: "#26313d",
      timeVisible: true,
      secondsVisible: true,
      minBarSpacing: 0.01,
      lockVisibleTimeRangeOnResize: true,
      tickMarkFormatter: (time: Time) => formatClock(toDate(time)),
    },
    crosshair: {
      mode: CrosshairMode.Magnet,
      vertLine: { color: "#3a4858", labelBackgroundColor: "#26313d" },
      horzLine: { color: "#3a4858", labelBackgroundColor: "#26313d" },
    },
    localization: { timeFormatter: (time: Time) => formatClock(toDate(time)) },
  });
}

export const toChartPoint = ({ time, value }: PricePoint) => ({ time: time as UTCTimestamp, value });
