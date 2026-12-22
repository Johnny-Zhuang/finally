import type { Portfolio, Position, Prices } from "./types";

export type PnlState = "profit" | "loss" | "flat";

export interface LivePosition extends Position {
  weight: number; // share of all holdings, 0..1
}

export interface LivePortfolio {
  cash: number;
  total: number;
  unrealizedPnl: number;
  positions: LivePosition[];
}

/** Revalues the stored positions with the latest streamed prices. */
export function livePortfolio(portfolio: Portfolio, prices: Prices): LivePortfolio {
  const valued = portfolio.positions.map((position) => {
    const current = prices[position.ticker]?.price ?? position.current_price;
    const cost = position.quantity * position.avg_cost;
    const value = position.quantity * current;
    return {
      ...position,
      current_price: current,
      market_value: value,
      unrealized_pnl: value - cost,
      unrealized_pnl_percent: cost > 0 ? ((value - cost) / cost) * 100 : 0,
    };
  });
  const holdings = valued.reduce((sum, p) => sum + p.market_value, 0);
  return {
    cash: portfolio.cash_balance,
    total: portfolio.cash_balance + holdings,
    unrealizedPnl: valued.reduce((sum, p) => sum + p.unrealized_pnl, 0),
    positions: valued.map((p) => ({ ...p, weight: holdings > 0 ? p.market_value / holdings : 0 })),
  };
}

/** Anything under half a cent counts as flat. */
export function pnlState(pnl: number): PnlState {
  if (Math.abs(pnl) < 0.005) return "flat";
  return pnl > 0 ? "profit" : "loss";
}
