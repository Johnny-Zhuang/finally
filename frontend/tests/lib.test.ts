import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { snapshotPoints } from "@/components/PnlChart";
import { directionClass, formatSignedMoney, formatSignedPercent, formatTimestamp } from "@/lib/format";
import { livePortfolio, pnlState } from "@/lib/portfolio";
import { PriceFeed } from "@/lib/priceFeed";
import { FakeEventSource, position, tick } from "./fakes";

describe("livePortfolio", () => {
  const portfolio = {
    cash_balance: 1000,
    positions_value: 0,
    total_value: 0,
    unrealized_pnl: 0,
    positions: [position("AAPL", 10, 190), position("KO", 5, 60, 62)],
  };

  it("values holdings at the streamed price, or the API price without one", () => {
    const live = livePortfolio(portfolio, { AAPL: tick("AAPL", 200) });
    expect(live.total).toBeCloseTo(1000 + 2000 + 310);
    expect(live.unrealizedPnl).toBeCloseTo(100 + 10);
    expect(live.positions[0].unrealized_pnl_percent).toBeCloseTo(5.263, 3);
    expect(live.positions[0].weight).toBeCloseTo(2000 / 2310);
  });

  it("is just cash without positions", () => {
    expect(livePortfolio({ ...portfolio, positions: [] }, {}).total).toBe(1000);
  });

  it("classifies P&L", () => {
    expect([0.01, -0.01, 0.001].map(pnlState)).toEqual(["profit", "loss", "flat"]);
  });
});

describe("formatting", () => {
  it("signs values and never shows a negative zero", () => {
    expect(formatSignedMoney(12.3)).toBe("+$12.30");
    expect(formatSignedMoney(-1234.5)).toBe("-$1,234.50");
    expect(formatSignedMoney(-0.001)).toBe("$0.00");
    expect(formatSignedPercent(0.6474)).toBe("+0.65%");
    expect(directionClass(-0.001)).toBe("text-soft");
  });

  it("adds the date only to timestamps from another day", () => {
    const now = new Date(2026, 11, 9, 12);
    expect(formatTimestamp(new Date(2026, 11, 9, 10, 5, 7).toISOString(), now)).toBe("10:05:07");
    expect(formatTimestamp(new Date(2026, 11, 8, 10, 5, 7).toISOString(), now)).toBe("Dec 8 10:05:07");
  });
});

it("keeps the last snapshot of each second for the P&L chart", () => {
  const points = snapshotPoints([
    { total_value: 1, recorded_at: "2026-12-09T09:00:00.100000Z" },
    { total_value: 2, recorded_at: "2026-12-09T09:00:00.900000Z" },
    { total_value: 3, recorded_at: "2026-12-09T09:00:30Z" },
  ]);
  expect(points.map((p) => p.value)).toEqual([2, 3]);
});

describe("PriceFeed", () => {
  let feed: PriceFeed;
  let unsubscribe: () => void;
  const status = () => feed.getSnapshot().status;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("EventSource", FakeEventSource);
    FakeEventSource.instances = [];
    feed = new PriceFeed();
    unsubscribe = feed.subscribe(() => {});
  });
  afterEach(() => {
    unsubscribe();
    vi.useRealTimers();
  });

  it("stores one history point per second and drops untracked tickers", () => {
    const source = FakeEventSource.latest;
    source.send(tick("AAPL", 190, { timestamp: 100.1 }), tick("KO", 60, { timestamp: 100.1 }));
    source.send(tick("AAPL", 191, { timestamp: 100.6 }), tick("KO", 60, { timestamp: 100.6 }));
    source.send(tick("AAPL", 192, { timestamp: 101.1 }));
    expect(feed.getHistory("AAPL")).toEqual([
      { time: 100, value: 191 },
      { time: 101, value: 192 },
    ]);
    expect(feed.getHistory("KO")).toEqual([]);
  });

  it("goes yellow on an error, red when the outage lasts, green when it is back", () => {
    const source = FakeEventSource.latest;
    source.open();
    expect(status()).toBe("connected");
    source.fail(0);
    expect(status()).toBe("reconnecting");
    vi.advanceTimersByTime(10_000);
    source.fail(0);
    expect(status()).toBe("disconnected");
    source.open();
    expect(status()).toBe("connected");
    vi.advanceTimersByTime(20_000);
    expect(status()).toBe("connected");
  });

  it("opens a new EventSource when the browser has given up", () => {
    FakeEventSource.latest.open();
    FakeEventSource.latest.fail(FakeEventSource.CLOSED);
    expect(FakeEventSource.instances).toHaveLength(1);
    vi.advanceTimersByTime(2000);
    expect(FakeEventSource.instances).toHaveLength(2);
    FakeEventSource.latest.open();
    expect(status()).toBe("connected");
  });

  it("stops retrying without subscribers", () => {
    FakeEventSource.latest.fail(FakeEventSource.CLOSED);
    unsubscribe();
    vi.advanceTimersByTime(20_000);
    expect(FakeEventSource.instances).toHaveLength(1);
  });
});
