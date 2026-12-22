"use client";

import { useState, type FormEvent } from "react";
import { api, errorMessage } from "@/lib/api";
import { directionClass, formatPrice, formatSignedPercent } from "@/lib/format";
import type { PricePoint, Prices, WatchlistEntry } from "@/lib/types";
import { EmptyState, Panel } from "./Panel";
import { PriceFlash } from "./PriceFlash";
import { Sparkline } from "./Sparkline";

interface WatchlistProps {
  entries: WatchlistEntry[] | null;
  prices: Prices;
  getHistory: (ticker: string) => readonly PricePoint[];
  selected: string | null;
  onSelect: (ticker: string) => void;
  onChanged: () => void;
}

export function Watchlist({ entries, prices, getHistory, selected, onSelect, onChanged }: WatchlistProps) {
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      onChanged();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  function add(event: FormEvent) {
    event.preventDefault();
    const ticker = input.trim().toUpperCase();
    if (!ticker) return setError("Enter a ticker to add.");
    void run(async () => {
      await api.addTicker(ticker);
      setInput("");
    });
  }

  return (
    <Panel area="watch" title="Watchlist" aside={entries && `${entries.length} tickers`}>
      <div data-testid="watchlist" className="flex min-h-0 flex-1 flex-col">
        <ul className="min-h-0 flex-1 overflow-y-auto">
          {entries?.map((entry) => (
            <WatchlistRow
              key={entry.ticker}
              entry={entry}
              prices={prices}
              points={getHistory(entry.ticker)}
              selected={entry.ticker === selected}
              onSelect={() => onSelect(entry.ticker)}
              onRemove={() => void run(() => api.removeTicker(entry.ticker))}
            />
          ))}
          {entries?.length === 0 && (
            <li className="flex h-32">
              <EmptyState>Your watchlist is empty. Add a ticker below to follow its price.</EmptyState>
            </li>
          )}
        </ul>
        <form onSubmit={add} className="shrink-0 border-t border-line p-2.5">
          <div className="flex gap-2">
            <input
              data-testid="watchlist-add-input"
              className="field"
              aria-label="Ticker to add"
              placeholder="Add a ticker, e.g. PYPL"
              autoComplete="off"
              spellCheck={false}
              value={input}
              onChange={(event) => setInput(event.target.value.toUpperCase())}
            />
            <button type="submit" data-testid="watchlist-add-button" className="btn-submit" disabled={busy}>
              Add
            </button>
          </div>
          {error && (
            <p data-testid="watchlist-error" role="alert" className="mt-2 text-down">
              {error}
            </p>
          )}
        </form>
      </div>
    </Panel>
  );
}

interface RowProps {
  entry: WatchlistEntry;
  prices: Prices;
  points: readonly PricePoint[];
  selected: boolean;
  onSelect: () => void;
  onRemove: () => void;
}

function WatchlistRow({ entry, prices, points, selected, onSelect, onRemove }: RowProps) {
  const { ticker } = entry;
  const update = prices[ticker];
  const change = update?.day_change_percent ?? entry.day_change_percent;

  return (
    <li
      data-testid={`watchlist-row-${ticker}`}
      onClick={onSelect}
      className={`group grid h-12 cursor-pointer grid-cols-[52px_84px_minmax(0,1fr)_20px] items-center gap-2 border-b border-line/60 pr-1.5 pl-3 ${
        selected ? "bg-raised shadow-[inset_3px_0_0_var(--color-brand)]" : "hover:bg-raised/60"
      }`}
    >
      <button type="button" aria-pressed={selected} className="h-full text-left text-[14px] font-semibold">
        {ticker}
      </button>
      <Sparkline ticker={ticker} points={points} rising={(change ?? 0) >= 0} />
      <div className="text-right leading-[1.3]">
        <div data-testid={`watchlist-price-${ticker}`} className="text-[14px] font-medium">
          {update ? <PriceFlash update={update} /> : entry.price === null ? "–" : formatPrice(entry.price)}
        </div>
        <div data-testid={`watchlist-change-${ticker}`} className={`text-[12px] ${directionClass(change ?? 0)}`}>
          {change === null ? "–" : formatSignedPercent(change)}
        </div>
      </div>
      <button
        type="button"
        data-testid={`watchlist-remove-${ticker}`}
        aria-label={`Remove ${ticker} from the watchlist`}
        title="Remove"
        onClick={(event) => {
          event.stopPropagation();
          onRemove();
        }}
        className="flex h-7 items-center justify-center rounded-sm text-mute opacity-60 group-hover:opacity-100 hover:text-ink"
      >
        <svg width="9" height="9" viewBox="0 0 9 9" aria-hidden>
          <path d="M1 1l7 7M8 1L1 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      </button>
    </li>
  );
}
