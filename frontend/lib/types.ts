export interface PriceUpdate {
  ticker: string;
  price: number;
  previous_price: number;
  open_price: number | null;
  timestamp: number; // Unix seconds
  change: number;
  change_percent: number;
  day_change: number;
  day_change_percent: number;
  direction: "up" | "down" | "flat";
}

export type Prices = Record<string, PriceUpdate>;

export type ConnectionStatus = "connected" | "reconnecting" | "disconnected";

export interface PricePoint {
  time: number; // Unix seconds, whole
  value: number;
}

export interface Position {
  ticker: string;
  quantity: number;
  avg_cost: number;
  current_price: number;
  market_value: number;
  unrealized_pnl: number;
  unrealized_pnl_percent: number;
}

export interface Portfolio {
  cash_balance: number;
  positions_value: number;
  total_value: number;
  unrealized_pnl: number;
  positions: Position[];
}

export type Side = "buy" | "sell";

export interface Trade {
  id: string;
  ticker: string;
  side: Side;
  quantity: number;
  price: number;
  executed_at: string;
}

export interface Snapshot {
  total_value: number;
  recorded_at: string;
}

export interface WatchlistEntry {
  ticker: string;
  price: number | null;
  open_price: number | null;
  day_change_percent: number | null;
  added_at: string;
}

interface ActionResult {
  ticker: string;
  status: "executed" | "failed";
  error: string | null;
}

export interface TradeAction extends ActionResult {
  side: Side;
  quantity: number;
  price: number | null;
}

export interface WatchlistAction extends ActionResult {
  action: "add" | "remove";
}

export interface ChatReply {
  message: string;
  trades: TradeAction[];
  watchlist_changes: WatchlistAction[];
}
