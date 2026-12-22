import type { ChatReply, Portfolio, Side, Snapshot, Trade, WatchlistEntry } from "./types";

async function request<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Error("Can't reach the server. Check that it is running, then try again.");
  }
  const payload = await response.json().catch(() => null);
  if (!response.ok || payload === null) {
    throw new Error(payload?.error ?? `The server returned an error (${response.status}).`);
  }
  return payload as T;
}

export const api = {
  portfolio: () => request<Portfolio>("/api/portfolio"),
  history: () => request<{ snapshots: Snapshot[] }>("/api/portfolio/history"),
  trades: () => request<{ trades: Trade[] }>("/api/portfolio/trades"),
  watchlist: () => request<{ tickers: WatchlistEntry[] }>("/api/watchlist"),
  trade: (ticker: string, side: Side, quantity: number) =>
    request<{ trade: Trade; cash_balance: number }>("/api/portfolio/trade", "POST", { ticker, side, quantity }),
  reset: () => request<Portfolio>("/api/portfolio/reset", "POST"),
  addTicker: (ticker: string) => request<WatchlistEntry>("/api/watchlist", "POST", { ticker }),
  removeTicker: (ticker: string) =>
    request<{ ticker: string }>(`/api/watchlist/${encodeURIComponent(ticker)}`, "DELETE"),
  chat: (message: string) => request<ChatReply>("/api/chat", "POST", { message }),
};

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong. Try again.";
}
