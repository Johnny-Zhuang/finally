import { act } from "@testing-library/react";
import { vi } from "vitest";
import type { ChatReply, Portfolio, Position, PriceUpdate, Trade, WatchlistEntry } from "@/lib/types";

export const series = {
  setData: vi.fn(),
  update: vi.fn(),
  applyOptions: vi.fn(),
  createPriceLine: () => ({ applyOptions: vi.fn() }),
};

export const chartModule = {
  createChart: () => ({
    addSeries: () => series,
    applyOptions() {},
    timeScale: () => ({ fitContent() {} }),
    remove() {},
  }),
  AreaSeries: "Area",
  BaselineSeries: "Baseline",
  ColorType: {},
  CrosshairMode: {},
  LineStyle: {},
};

export class FakeEventSource {
  static CLOSED = 2;
  static instances: FakeEventSource[] = [];
  static get latest() {
    return FakeEventSource.instances.at(-1)!;
  }

  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(public url: string) {
    FakeEventSource.instances.push(this);
  }

  open() {
    this.readyState = 1;
    act(() => this.onopen?.());
  }

  send(...updates: PriceUpdate[]) {
    const data = JSON.stringify(Object.fromEntries(updates.map((u) => [u.ticker, u])));
    act(() => this.onmessage?.({ data }));
  }

  fail(readyState: number) {
    this.readyState = readyState;
    act(() => this.onerror?.());
  }

  close() {
    this.readyState = 2;
  }
}

export function tick(ticker: string, price: number, extra: Partial<PriceUpdate> = {}): PriceUpdate {
  return {
    ticker,
    price,
    previous_price: price - 0.1,
    open_price: 190,
    timestamp: 1765280000,
    change: 0.1,
    change_percent: 0.05,
    day_change: price - 190,
    day_change_percent: ((price - 190) / 190) * 100,
    direction: "up",
    ...extra,
  };
}

export function position(ticker: string, quantity: number, avgCost: number, price = avgCost): Position {
  const pnl = (price - avgCost) * quantity;
  return {
    ticker,
    quantity,
    avg_cost: avgCost,
    current_price: price,
    market_value: price * quantity,
    unrealized_pnl: pnl,
    unrealized_pnl_percent: (pnl / (avgCost * quantity)) * 100,
  };
}

export const entry = (ticker: string): WatchlistEntry => ({
  ticker,
  price: 190,
  open_price: 190,
  day_change_percent: 0,
  added_at: "2026-12-09T09:00:00Z",
});

/** An in-memory backend with just enough behaviour for the UI tests. */
export class FakeBackend {
  cash = 10000;
  positions: Position[] = [];
  tickers = ["AAPL", "MSFT"];
  trades: Trade[] = [];
  snapshots = [{ total_value: 10000, recorded_at: "2026-12-09T09:00:00Z" }];
  chatReply: ChatReply | Promise<ChatReply> = { message: "Hello", trades: [], watchlist_changes: [] };
  requests: string[] = [];

  portfolio(): Portfolio {
    const value = this.positions.reduce((sum, p) => sum + p.market_value, 0);
    return {
      cash_balance: this.cash,
      positions_value: value,
      total_value: this.cash + value,
      unrealized_pnl: 0,
      positions: this.positions,
    };
  }

  fetch = async (path: string, init: RequestInit = {}): Promise<Response> => {
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(init.body as string) : null;
    this.requests.push(`${method} ${path}`);
    const fail = (error: string, status = 400) => Response.json({ error }, { status });

    if (method === "DELETE") {
      const ticker = path.split("/").at(-1)!;
      this.tickers = this.tickers.filter((t) => t !== ticker);
      return Response.json({ ticker });
    }
    switch (`${method} ${path}`) {
      case "GET /api/portfolio":
        return Response.json(this.portfolio());
      case "GET /api/watchlist":
        return Response.json({ tickers: this.tickers.map(entry) });
      case "GET /api/portfolio/trades":
        return Response.json({ trades: this.trades });
      case "GET /api/portfolio/history":
        return Response.json({ snapshots: this.snapshots });
      case "POST /api/watchlist":
        if (body.ticker === "XYZQ") return fail("Unknown ticker: XYZQ");
        this.tickers = [...this.tickers, body.ticker];
        return Response.json(entry(body.ticker), { status: 201 });
      case "POST /api/portfolio/trade": {
        const { ticker, side, quantity } = body;
        if (quantity * 190 > this.cash) return fail("Insufficient cash");
        this.cash -= quantity * 190;
        this.positions = [position(ticker, quantity, 190)];
        const trade = { id: "t1", ticker, side, quantity, price: 190, executed_at: "2026-12-09T10:00:00Z" };
        this.trades = [trade, ...this.trades];
        return Response.json({ trade, cash_balance: this.cash });
      }
      case "POST /api/portfolio/reset":
        this.cash = 10000;
        this.positions = [];
        this.trades = [];
        return Response.json(this.portfolio());
      case "POST /api/chat":
        return Response.json(await this.chatReply);
      default:
        return fail("Not found", 404);
    }
  };
}
